//! Built-in BitTorrent client for magnet links and .torrent files, so torrents
//! no longer depend on a separately installed and configured qBittorrent.

use crate::http::Counter;
use crate::state::{Cancelled, StopFlag};
use anyhow::{anyhow, bail, Context, Result};
use librqbit::{AddTorrent, AddTorrentOptions, AddTorrentResponse, DhtSessionConfig, Session, SessionOptions};
use librqbit_dualstack_sockets::BindDevice;
use std::num::NonZeroU32;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

pub fn is_torrent_link(link: &str) -> bool {
    let lower = link.trim().to_lowercase();
    lower.starts_with("magnet:") || lower.split(['?', '#']).next().unwrap_or("").ends_with(".torrent")
}

/// Where the torrent comes from: a magnet or .torrent URL, or the contents of
/// a .torrent file that a regular download turned out to be.
pub enum TorrentInput {
    Link(String),
    File(Vec<u8>),
}

/// Whether a downloaded file is a .torrent rather than game data, so it can be
/// handed to the torrent client instead of being unpacked.
pub fn is_torrent_file(path: &Path) -> bool {
    use std::io::Read;
    let Ok(meta) = std::fs::metadata(path) else { return false };
    if meta.len() == 0 || meta.len() > MAX_TORRENT_FILE_BYTES as u64 {
        return false;
    }
    let mut head = [0u8; 32];
    let Ok(read) = std::fs::File::open(path).and_then(|mut f| f.read(&mut head)) else { return false };
    let head = &head[..read];
    let named = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("torrent"));
    head.starts_with(b"d8:announce")
        || head.starts_with(b"d13:announce-list")
        || head.starts_with(b"d4:info")
        || head.starts_with(b"d10:created by")
        || head.starts_with(b"d7:comment")
        || (named && head.first() == Some(&b'd'))
}

/// Largest .torrent file accepted; real ones are rarely more than a few MB.
const MAX_TORRENT_FILE_BYTES: usize = 32 * 1024 * 1024;

/// Reject responses that are not a bencoded torrent (login pages, browser
/// checks, error pages) with a message the user can act on.
fn check_torrent_file(bytes: &[u8], content_type: &str) -> Result<()> {
    let start = bytes.iter().position(|b| !b.is_ascii_whitespace()).map(|i| &bytes[i..]).unwrap_or(&[]);
    if start.is_empty() {
        bail!("The .torrent link returned an empty file. Choose another download source.");
    }
    let preview = String::from_utf8_lossy(&start[..start.len().min(200)]).replace(['\r', '\n'], " ");
    let looks_like_page = start[0] == b'<'
        || content_type.contains("text/html")
        || content_type.contains("application/json")
        || content_type.contains("text/plain");
    if looks_like_page && start[0] != b'd' {
        log::warn!("Torrent link returned a web page ({content_type}): {preview}");
        bail!(
            "The .torrent link returned a web page instead of a torrent file. The site may require a login or a browser check. Choose another download source."
        );
    }
    if start[0] != b'd' {
        log::warn!("Torrent link returned data that is not a torrent ({content_type}): {preview}");
        bail!("The .torrent link did not return a valid torrent file. Choose another download source.");
    }
    if bytes.len() > MAX_TORRENT_FILE_BYTES {
        bail!("The .torrent link returned a file too large to be a torrent. Choose another download source.");
    }
    Ok(())
}

/// A torrent ready to hand to a client: a magnet link, or the bytes of a
/// .torrent file (downloaded first when it was given as a URL).
pub enum TorrentSource {
    Magnet(String),
    File(Vec<u8>),
}

pub async fn fetch_source(client: &reqwest::Client, input: TorrentInput) -> Result<TorrentSource> {
    Ok(match input {
        TorrentInput::File(bytes) => {
            check_torrent_file(&bytes, "")?;
            TorrentSource::File(bytes)
        }
        TorrentInput::Link(link) if link.trim().to_lowercase().starts_with("magnet:") => {
            TorrentSource::Magnet(link.trim().to_string())
        }
        TorrentInput::Link(link) => {
            crate::providers::validate_url(&link)?;
            let response = client
                .get(link.trim())
                .timeout(Duration::from_secs(60))
                .send()
                .await
                .context("Could not download the .torrent file")?
                .error_for_status()
                .context("Could not download the .torrent file")?;
            let content_type = response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_lowercase();
            let bytes = response.bytes().await.context("Could not download the .torrent file")?;
            check_torrent_file(&bytes, &content_type)?;
            TorrentSource::File(bytes.to_vec())
        }
    })
}

/// Look up the network interface torrents are bound to, failing with a
/// message the user can act on when it is missing (usually a VPN that is off).
fn bind_device(name: &str) -> Result<BindDevice> {
    let device = BindDevice::new_from_name(name).map_err(|e| {
        log::warn!("Could not use network interface {name}: {e:#}");
        anyhow!(
            "The network interface \"{name}\" chosen for torrents is not available. Connect your VPN, or change the interface in Settings."
        )
    })?;
    #[cfg(windows)]
    if device.local_ipv4().is_none() {
        bail!("The network interface \"{name}\" chosen for torrents has no IPv4 address. Connect your VPN, or change the interface in Settings.");
    }
    Ok(device)
}

/// HTTP client for fetching .torrent files, bound to `device`
/// so the tracker site sees the same address as the swarm.
fn bound_client(device: &BindDevice) -> Result<reqwest::Client> {
    #[allow(unused_mut)]
    let mut builder = reqwest::Client::builder().user_agent(crate::http::USER_AGENT);
    #[cfg(windows)]
    if let Some(ip) = device.local_ipv4() {
        builder = builder.local_address(std::net::IpAddr::V4(ip));
    }
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        builder = builder.interface(device.name());
    }
    Ok(builder.build()?)
}

/// Download the torrent's files into `folder`. Progress goes to `counter`.
/// With `interface`, all torrent traffic is bound to that network interface
/// and stops instead of leaking when it goes away.
pub async fn download(
    client: &reqwest::Client,
    input: TorrentInput,
    folder: &Path,
    stop: &StopFlag,
    counter: Arc<Counter>,
    limit_bps: u64,
    interface: Option<&str>,
) -> Result<()> {
    std::fs::create_dir_all(folder)?;
    let device = interface.map(bind_device).transpose()?;
    if let (Some(name), Some(device)) = (interface, device.as_ref()) {
        log::info!("Binding torrent traffic to network interface {name} (index {})", device.index());
    }
    let bound;
    let client = match device.as_ref() {
        Some(device) => {
            bound = bound_client(device)?;
            &bound
        }
        None => client,
    };
    let add = match fetch_source(client, input).await? {
        TorrentSource::Magnet(link) => AddTorrent::from_url(link),
        TorrentSource::File(bytes) => AddTorrent::from_bytes(bytes),
    };
    let options = SessionOptions {
        dht: Some(DhtSessionConfig { persistence: None, ..Default::default() }),
        persistence: None,
        fastresume: false,
        bind_device_name: interface.map(str::to_string),
        ratelimits: librqbit::limits::LimitsConfig {
            download_bps: NonZeroU32::new(limit_bps.min(u32::MAX as u64) as u32),
            upload_bps: None,
        },
        ..Default::default()
    };
    let session = Session::new_with_opts(folder.to_path_buf(), options)
        .await
        .map_err(|e| anyhow!("Could not start the torrent engine: {e:#}"))?;
    let outcome = run(&session, add, folder, stop, counter, device.as_ref()).await;
    session.stop().await;
    outcome
}

async fn run(
    session: &Arc<Session>,
    add: AddTorrent<'_>,
    folder: &Path,
    stop: &StopFlag,
    counter: Arc<Counter>,
    device: Option<&BindDevice>,
) -> Result<()> {
    let adding = session.add_torrent(
        add,
        Some(AddTorrentOptions {
            // Resuming rechecks what is already on disk and keeps the good pieces.
            overwrite: true,
            output_folder: Some(folder.to_string_lossy().into_owned()),
            ..Default::default()
        }),
    );
    // Finding peers for a magnet's metadata can take a while; stay stoppable.
    let response = tokio::select! {
        response = adding => response.map_err(|e| {
            let detail = format!("{e:#}");
            if detail.contains("error decoding torrent") {
                log::warn!("Torrent decode failed: {detail}");
                anyhow!("The torrent file is damaged or not supported. Choose another download source. ({detail})")
            } else {
                anyhow!("Could not add the torrent: {detail}")
            }
        })?,
        _ = wait_for_stop(stop) => return Err(Cancelled.into()),
    };
    let handle = match response {
        AddTorrentResponse::Added(_, handle) | AddTorrentResponse::AlreadyManaged(_, handle) => handle,
        AddTorrentResponse::ListOnly(_) => bail!("The torrent could not be started"),
    };
    log::info!("Torrent added: {}", handle.name().unwrap_or_else(|| "unnamed".into()));
    let mut stall = StallTimer::new();
    let mut last_interface_check = Instant::now();
    loop {
        if stop.is_set() {
            let _ = session.pause(&handle).await;
            return Err(Cancelled.into());
        }
        // Bound sockets already refuse to fall back to another route; this
        // turns a VPN that dropped or came back as a new adapter into an error
        // instead of a download that silently stalls.
        if let Some(device) = device {
            if last_interface_check.elapsed() >= INTERFACE_CHECK_INTERVAL {
                last_interface_check = Instant::now();
                if !interface_unchanged(device) {
                    let _ = session.pause(&handle).await;
                    bail!(
                        "The network interface \"{}\" chosen for torrents went away, so the download was stopped. Reconnect your VPN and resume the download.",
                        device.name()
                    );
                }
            }
        }
        let stats = handle.stats();
        if let Some(error) = &stats.error {
            bail!("Torrent error: {error}");
        }
        counter.total.store(stats.total_bytes, Ordering::Relaxed);
        counter.done.store(stats.progress_bytes, Ordering::Relaxed);
        if stats.finished && stats.total_bytes > 0 {
            return Ok(());
        }
        if stall.stalled(stats.progress_bytes, Instant::now()) && stats.total_bytes > 0 {
            bail!("The torrent has had no peers sending data for 30 minutes. Try again later or choose another download source.");
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

/// How long a torrent may go without any progress before it is given up on.
const STALL_TIMEOUT: Duration = Duration::from_secs(30 * 60);

/// Notices a torrent that stopped moving. Any change counts, not only a new
/// highest value: while files are checked the engine reports the bytes checked,
/// up to the full size, and then starts over from what is really downloaded.
pub struct StallTimer {
    done: u64,
    since: Instant,
}

impl StallTimer {
    pub fn new() -> Self {
        Self { done: 0, since: Instant::now() }
    }

    pub fn stalled(&mut self, done: u64, now: Instant) -> bool {
        if done != self.done {
            self.done = done;
            self.since = now;
        }
        now.duration_since(self.since) > STALL_TIMEOUT
    }
}

const INTERFACE_CHECK_INTERVAL: Duration = Duration::from_secs(5);

fn interface_unchanged(device: &BindDevice) -> bool {
    match BindDevice::new_from_name(device.name()) {
        Ok(current) => current.index() == device.index() && current.local_ipv4() == device.local_ipv4(),
        Err(_) => false,
    }
}

async fn wait_for_stop(stop: &StopFlag) {
    while !stop.is_set() {
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stall_timer_survives_the_initial_check() {
        let start = Instant::now();
        let minutes = |m: u64| start + Duration::from_secs(m * 60);
        let mut stall = StallTimer::new();
        // The check reports the full size, then the download starts from zero
        assert!(!stall.stalled(1000, minutes(1)));
        assert!(!stall.stalled(0, minutes(2)));
        assert!(!stall.stalled(200, minutes(25)));
        assert!(!stall.stalled(400, minutes(50)));
        assert!(!stall.stalled(400, minutes(79)));
        assert!(stall.stalled(400, minutes(81)));
    }

    #[test]
    fn accepts_bencoded_torrent() {
        assert!(check_torrent_file(b"d8:announce3:urle", "application/x-bittorrent").is_ok());
        assert!(check_torrent_file(b"\r\nd4:infode", "text/plain").is_ok());
    }

    #[test]
    fn rejects_web_pages() {
        let err = check_torrent_file(b"<!DOCTYPE html><html>", "text/html").unwrap_err();
        assert!(err.to_string().contains("web page"));
        let err = check_torrent_file(b"{\"error\":\"login\"}", "application/json").unwrap_err();
        assert!(err.to_string().contains("web page"));
    }

    #[test]
    fn detects_downloaded_torrent_files() {
        let dir = std::env::temp_dir().join(format!("ascendara-torrent-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let unnamed = dir.join("game.download");
        std::fs::write(&unnamed, b"d8:announce30:udp://tracker.example:1337e").unwrap();
        assert!(is_torrent_file(&unnamed));
        let archive = dir.join("game.rar");
        std::fs::write(&archive, b"Rar! ").unwrap();
        assert!(!is_torrent_file(&archive));
        let named = dir.join("game.torrent");
        std::fs::write(&named, b"d4:infod4:name4:teste").unwrap();
        assert!(is_torrent_file(&named));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn missing_bind_interface_explains_what_to_do() {
        let error = super::bind_device("Ascendara Test Adapter That Does Not Exist").unwrap_err().to_string();
        assert!(error.contains("not available"), "{error}");
        assert!(error.contains("Connect your VPN"), "{error}");
    }

    #[test]
    fn rejects_empty_and_garbage() {
        assert!(check_torrent_file(b"  ", "").unwrap_err().to_string().contains("empty"));
        assert!(check_torrent_file(b"PK\x03\x04", "application/octet-stream").unwrap_err().to_string().contains("valid torrent"));
    }
}
