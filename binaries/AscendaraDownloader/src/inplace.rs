//! In-place extraction with HatchZip: the archive is truncated (or its spent
//! volumes deleted) as files come out, so an install needs room for the game
//! instead of the game plus the archive.
//!
//! Only used when the extracted files would not fit beside the archive: a
//! kept archive stays the source for retries and repairs. Output goes to a
//! folder beside the archive that outlives the stage, because once part of
//! the archive is gone that folder is the only copy. Its files are hard-linked
//! into the stage, so installing them costs no extra space, and the folder is
//! removed once the game is installed.

use crate::archive::{self, Manifest, ProgressHandle, WrongPassword, PASSWORD};
use crate::state::{Cancelled, StopFlag};
use crate::util::{self, clean_member_name, member_path, wanted_member};
use anyhow::{anyhow, bail, Context, Result};
use hatchzip_core::archive::Kind as ItemKind;
use hatchzip_core::archive::storage::Reads;
use hatchzip_core::engine::{self, Job, Outcome, Progress, Run};
use hatchzip_core::session::{self, Output, State};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// Never let an in-place extraction fill the drive completely.
pub const KEEP_FREE: u64 = 1_000_000_000;

const PREFIX: &str = ".ascendara-inplace-";

/// What an in-place extraction will produce, saved before the archive is touched.
#[derive(Serialize, Deserialize, Default)]
struct Record {
    /// Wanted files by clean member name: the path HatchZip writes, relative
    /// to the output folder, and the size.
    files: BTreeMap<String, (String, u64)>,
    /// File names of the archive's volumes, which disappear as it extracts.
    volumes: Vec<String>,
    /// Every file is out and the archive is gone.
    complete: bool,
}

fn output_dir(primary: &Path) -> PathBuf {
    primary.with_file_name(format!("{PREFIX}{}.out", archive::display_name(primary)))
}

fn record_path(primary: &Path) -> PathBuf {
    primary.with_file_name(format!("{PREFIX}{}.json", archive::display_name(primary)))
}

fn load(primary: &Path) -> Option<Record> {
    serde_json::from_slice(&fs::read(record_path(primary)).ok()?).ok()
}

fn save(primary: &Path, record: &Record) -> Result<()> {
    util::write_atomic(&record_path(primary), &serde_json::to_vec(record)?)
}

/// The first volume of the in-place extraction `path` belongs to, if one has
/// begun. Its volumes may already be gone, so this is looked up from the
/// saved records instead of the files on disk.
pub fn primary_for(path: &Path) -> Option<PathBuf> {
    let folder = path.parent()?;
    let name = archive::display_name(path);
    if load(path).is_some() {
        return Some(path.to_path_buf());
    }
    for entry in fs::read_dir(folder).ok()?.flatten() {
        let file = entry.file_name().to_string_lossy().into_owned();
        let Some(stem) = file.strip_prefix(PREFIX).and_then(|f| f.strip_suffix(".json")) else { continue };
        let primary = folder.join(stem);
        if load(&primary).is_some_and(|r| r.volumes.iter().any(|v| v.eq_ignore_ascii_case(&name))) {
            return Some(primary);
        }
    }
    None
}

/// Files and bytes an in-place extraction of `primary` produces, for overall
/// progress once its archive can no longer be listed.
pub fn listing(primary: &Path) -> Option<archive::Listing> {
    let record = load(primary)?;
    Some(archive::Listing { files: record.files.len() as u64, bytes: record.files.values().map(|(_, size)| size).sum() })
}

/// Part of the archive may already be gone, so downloading it again would
/// throw away what was extracted and leave the journal describing other bytes.
pub fn started(primary: &Path) -> bool {
    load(primary).is_some() || session::locate(primary).map(|(_, paths)| paths.journal.exists()).unwrap_or(false)
}

/// Remove what an in-place extraction left once the game is installed.
pub fn discard(primary: &Path) {
    util::remove_path(&output_dir(primary));
    util::remove_path(&record_path(primary));
}

/// Extract `primary` in place into a folder beside it and link the files
/// into `destination`. `None` when it fits beside the archive or cannot be
/// extracted in place, for the ordinary extractor to handle.
pub fn extract(primary: &Path, destination: &Path, stop: &StopFlag, progress: &ProgressHandle) -> Result<Option<Manifest>> {
    run(primary, destination, stop, progress, false)
}

/// `always` extracts in place even when the files would fit beside the archive.
fn run(primary: &Path, destination: &Path, stop: &StopFlag, progress: &ProgressHandle, always: bool) -> Result<Option<Manifest>> {
    let output = output_dir(primary);
    if let Some(record) = load(primary).filter(|r| r.complete) {
        if output.is_dir() {
            return link_output(&output, destination, &record, progress).map(Some);
        }
        discard(primary);
        bail!("The extracted files of {} are no longer on disk; download the game again", archive::display_name(primary));
    }
    let (first, paths) = session::locate(primary)?;
    let resuming = paths.journal.exists();
    if !resuming && load(primary).is_some() {
        // Begun but never journaled: nothing was released, so start over.
        discard(primary);
    }
    let reads = Arc::new(Reads::default());
    let opened = session::open_encrypted(
        &first,
        &paths,
        Output::Named(output.clone()),
        None,
        true,
        Some(PASSWORD.to_string()),
        &reads,
        |_| None,
    );
    let state = match opened {
        Ok((state, _)) => state,
        Err(error) if error.chain().any(|c| c.is::<hatchzip_core::archive::WrongPassword>()) => {
            return Err(WrongPassword(archive::display_name(primary)).into());
        }
        // A fresh archive HatchZip cannot open goes to the ordinary extractor,
        // which reports problems in its own words.
        Err(error) if !resuming => {
            log::info!("{} extracts without releasing space: {error:#}", archive::display_name(primary));
            return Ok(None);
        }
        Err(error) => return Err(error.context("Could not resume the in-place extraction")),
    };
    let (job, journal) = match state {
        State::Orphan(mut journal) => {
            // Everything is out; only the final clean-up was interrupted.
            if let Some(warning) = engine::finish_orphaned(&mut journal, &paths)? {
                log::warn!("{warning}");
            }
            return finish(primary, &output, destination, progress).map(Some);
        }
        State::Resume(job, journal) => {
            let plan = session::plan(&job, &journal.output, true, KEEP_FREE, journal.keep)?;
            if !plan.fits {
                bail!(
                    "Insufficient disk space for extraction: {} needed to finish releasing the archive, {} free. Free up space on this drive, then retry.",
                    util::read_size((plan.needed + plan.keep_free) as f64),
                    util::read_size(plan.free as f64)
                );
            }
            log::info!("Resuming in-place extraction of {}", archive::display_name(primary));
            session::clear_uncommitted(&job, &journal.output)?;
            (job, journal)
        }
        State::Fresh(job, out) => {
            if let Some(reason) = refusal(&job) {
                log::info!("{} extracts without releasing space: {reason}", archive::display_name(primary));
                return Ok(None);
            }
            let plan = session::plan(&job, &out, false, KEEP_FREE, false)?;
            if (plan.normal_fits() && !always) || !plan.reclaims {
                return Ok(None);
            }
            if !plan.fits {
                bail!(
                    "Insufficient disk space for extraction: {} needed even while releasing the archive, {} free. Free up space on this drive, then retry.",
                    util::read_size((plan.needed + plan.keep_free) as f64),
                    util::read_size(plan.free as f64)
                );
            }
            log::info!(
                "Extracting {} in place: {} free, {} needed beside the archive, {} while releasing it",
                archive::display_name(primary),
                util::read_size(plan.free as f64),
                util::read_size(plan.normal_needs as f64),
                util::read_size(plan.needed as f64)
            );
            // Nothing is released from a damaged archive, so downloading it again still helps.
            progress.update(|p| p.current = "Verifying archive...".into());
            job.verify(&|_| {}).map_err(|e| archive::Damaged(format!("{}: {e:#}", archive::display_name(primary))))?;
            stop.check()?;
            let record = Record { files: wanted_files(&job)?, volumes: volume_names(&job), complete: false };
            save(primary, &record)?;
            let journal = session::begin(&job, &paths, out, false, None)?;
            (job, journal)
        }
    };
    let done = journal.total_size.saturating_sub(job.remaining_size());
    let base = progress.snapshot().bytes_done;
    progress.update(|p| {
        p.current = archive::display_name(primary);
        p.bytes_done = base + done;
    });
    let counter = progress.clone();
    let run = Run {
        job,
        journal,
        paths,
        stop: stop.atomic(),
        progress: Progress {
            on_bytes: Box::new(move |n| counter.update(|p| p.bytes_done += n)),
            on_commit: Box::new(|_| {}),
        },
        keep_free: KEEP_FREE,
    };
    match run.execute() {
        Ok(Outcome::Finished(warning)) => {
            if let Some(warning) = warning {
                log::warn!("{warning}");
            }
        }
        Ok(Outcome::Paused) => return Err(Cancelled.into()),
        Err(error) if stop.is_set() => {
            log::info!("In-place extraction stopped: {error:#}");
            return Err(Cancelled.into());
        }
        Err(error) if error.chain().any(|c| c.is::<hatchzip_core::archive::WrongPassword>()) => {
            return Err(WrongPassword(archive::display_name(primary)).into());
        }
        // Never `Damaged`: part of the archive is gone, so it is resumed, not downloaded again.
        Err(error) => {
            return Err(anyhow!(
                "In-place extraction of {} stopped: {error:#}. Progress was saved and resumes when extraction is retried",
                archive::display_name(primary)
            ))
        }
    }
    finish(primary, &output, destination, progress).map(Some)
}

/// Why `job` must keep its archive, if it must.
fn refusal(job: &Job) -> Option<String> {
    if let Some(reason) = job.in_place_refusal() {
        return Some(reason);
    }
    // Links are skipped by the ordinary extractor; HatchZip would create them.
    job.units
        .iter()
        .flat_map(|u| &u.items)
        .find(|i| matches!(i.kind, ItemKind::Symlink | ItemKind::HardLink(_)))
        .map(|i| format!("the archive holds a link ({})", i.path.display()))
}

fn wanted_files(job: &Job) -> Result<BTreeMap<String, (String, u64)>> {
    let mut files = BTreeMap::new();
    for item in job.units.iter().flat_map(|u| &u.items).filter(|i| i.kind == ItemKind::File) {
        let raw = item.path.to_string_lossy().replace('\\', "/");
        if !wanted_member(&raw) {
            continue;
        }
        let clean = clean_member_name(&raw)?;
        files.insert(clean, (raw, item.size));
    }
    Ok(files)
}

fn volume_names(job: &Job) -> Vec<String> {
    job.storage.parts().iter().map(|p| archive::display_name(&p.path)).collect()
}

fn finish(primary: &Path, output: &Path, destination: &Path, progress: &ProgressHandle) -> Result<Manifest> {
    let mut record = load(primary).context("The in-place extraction record is missing; download the game again")?;
    record.complete = true;
    save(primary, &record)?;
    link_output(output, destination, &record, progress)
}

/// Hard-link the extracted files into the stage, keeping the output folder
/// as the retained source until the game is installed.
fn link_output(output: &Path, destination: &Path, record: &Record, progress: &ProgressHandle) -> Result<Manifest> {
    progress.update(|p| p.current = "Linking extracted files...".into());
    let mut manifest = Manifest::new();
    for (name, (raw, size)) in &record.files {
        let source = raw.split('/').fold(output.to_path_buf(), |path, part| path.join(part));
        let target = member_path(destination, name)?;
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).with_context(|| format!("Cannot create folder for {name}"))?;
        }
        // Another archive may have written the same name; never write through a link.
        if fs::symlink_metadata(&target).is_ok_and(|m| m.is_file()) {
            util::remove_path(&target);
        }
        if let Err(error) = fs::hard_link(&source, &target) {
            if !source.is_file() {
                bail!("Extracted file {name} is no longer available; download the game again");
            }
            // FAT32 and exFAT have no hard links. Moving gives up the retained copy.
            log::warn!("Hard link failed for {name} ({error}); moving it instead");
            fs::rename(&source, &target).with_context(|| format!("Could not move extracted file {name}"))?;
        }
        manifest.insert(name.clone(), *size);
    }
    progress.update(|p| {
        p.files_done += record.files.len() as u64;
        p.current_path = None;
    });
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn sample(dir: &Path) -> PathBuf {
        let _ = fs::remove_dir_all(dir);
        fs::create_dir_all(dir).unwrap();
        let archive = dir.join("game.zip");
        let mut writer = zip::ZipWriter::new(fs::File::create(&archive).unwrap());
        let options: zip::write::SimpleFileOptions = Default::default();
        writer.start_file("Game/game.exe", options).unwrap();
        writer.write_all(&vec![7u8; 300_000]).unwrap();
        writer.start_file("Game/data/level.pak", options).unwrap();
        writer.write_all(&(0..200_000u32).map(|i| (i % 251) as u8).collect::<Vec<_>>()).unwrap();
        writer.start_file("Game/site.url", options).unwrap();
        writer.write_all(b"[InternetShortcut]").unwrap();
        writer.finish().unwrap();
        archive
    }

    #[test]
    fn extracts_in_place_and_relinks_on_retry() {
        let dir = std::env::temp_dir().join(format!("ascendara-inplace-test-{}", std::process::id()));
        let archive = sample(&dir);
        let (stop, progress) = (StopFlag::default(), ProgressHandle::default());
        let stage = dir.join("stage");
        let manifest = run(&archive, &stage, &stop, &progress, true).unwrap().expect("extracted in place");
        assert_eq!(manifest.get("Game/game.exe"), Some(&300_000));
        assert_eq!(manifest.get("Game/data/level.pak"), Some(&200_000));
        assert!(!manifest.contains_key("Game/site.url"));
        assert!(!archive.exists(), "the archive is released");
        assert_eq!(fs::read(stage.join("Game/game.exe")).unwrap(), vec![7u8; 300_000]);
        assert_eq!(progress.snapshot().bytes_done, 500_018);
        // The output outlives the stage, so a failed install can be retried.
        assert_eq!(primary_for(&archive), Some(archive.clone()));
        assert!(started(&archive));
        fs::remove_dir_all(&stage).unwrap();
        let again = extract(&archive, &stage, &stop, &progress).unwrap().expect("relinked");
        assert_eq!(again, manifest);
        assert_eq!(fs::read(stage.join("Game/data/level.pak")).unwrap().len(), 200_000);
        discard(&archive);
        assert!(!output_dir(&archive).exists() && !record_path(&archive).exists());
        assert!(primary_for(&archive).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_the_archive_when_there_is_room() {
        let dir = std::env::temp_dir().join(format!("ascendara-inplace-room-{}", std::process::id()));
        let archive = sample(&dir);
        let (stop, progress) = (StopFlag::default(), ProgressHandle::default());
        assert!(extract(&archive, &dir.join("stage"), &stop, &progress).unwrap().is_none());
        assert!(archive.is_file() && !started(&archive));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn finds_the_record_of_a_released_volume() {
        let dir = std::env::temp_dir().join(format!("ascendara-inplace-volumes-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let primary = dir.join("Game.part1.rar");
        let record = Record { volumes: vec!["Game.part1.rar".into(), "Game.part2.rar".into()], ..Default::default() };
        save(&primary, &record).unwrap();
        assert_eq!(primary_for(&dir.join("Game.part2.rar")), Some(primary.clone()));
        assert_eq!(primary_for(&dir.join("game.PART2.rar")), Some(primary));
        assert!(primary_for(&dir.join("Other.part2.rar")).is_none());
        let _ = fs::remove_dir_all(&dir);
    }
}
