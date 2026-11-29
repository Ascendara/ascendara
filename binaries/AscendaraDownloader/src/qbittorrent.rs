//! Hands torrents to a qBittorrent the person already runs (WebUI API v2),
//! for private trackers that only allow known clients or setups where
//! qBittorrent is already bound to a VPN. qBittorrent keeps the torrent and
//! seeds it; Ascendara copies the finished files out and installs the copy.

use crate::http::Counter;
use crate::state::{Cancelled, StopFlag};
use crate::torrent::TorrentSource;
use anyhow::{anyhow, bail, Context, Result};
use reqwest::{Client, StatusCode};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Category Ascendara files its torrents under, so they're easy to find.
const CATEGORY: &str = "Ascendara";
/// How long a just-added torrent may take to show up in the torrent list.
const APPEAR_TIMEOUT: Duration = Duration::from_secs(60);
/// No progress for this long means no peers are sending data.
const STALL_TIMEOUT: Duration = Duration::from_secs(30 * 60);

#[derive(Debug, Clone, Default)]
pub struct QbitConfig {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    /// qBittorrent's view of its download folder ("/downloads")...
    pub remote_path: String,
    /// ...and where this computer sees the same folder ("Z:\\downloads").
    pub local_path: String,
}

impl QbitConfig {
    /// `http://host:port`. A host that already names a scheme keeps it, so
    /// `https://seedbox.example` works too.
    pub fn origin(&self) -> String {
        let host = self.host.trim().trim_end_matches('/');
        let host = if host.is_empty() { "localhost" } else { host };
        let (scheme, rest) = match host.split_once("://") {
            Some((scheme, rest)) => (scheme.to_lowercase(), rest),
            None => ("http".to_string(), host),
        };
        // A port written into the host wins over the separate port field.
        let has_port = rest.rsplit_once(':').is_some_and(|(_, p)| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
            && !rest.ends_with(']');
        // A reverse-proxy path ("https://host/qbittorrent") carries its own port.
        if has_port || self.port == 0 || rest.contains('/') {
            format!("{scheme}://{rest}")
        } else {
            format!("{scheme}://{rest}:{}", self.port)
        }
    }

    /// Translate a path qBittorrent reports into one this computer can open.
    pub fn map_path(&self, remote: &str) -> PathBuf {
        let from = normalize(&self.remote_path);
        let to = self.local_path.trim();
        let path = normalize(remote);
        if !from.is_empty() && !to.is_empty() {
            let matches = path.len() >= from.len()
                && path[..from.len()].eq_ignore_ascii_case(&from)
                && (path.len() == from.len() || path[from.len()..].starts_with('/'));
            if matches {
                let mut local = PathBuf::from(to);
                for part in path[from.len()..].split('/').filter(|p| !p.is_empty()) {
                    local.push(part);
                }
                return local;
            }
        }
        PathBuf::from(remote)
    }
}

/// Forward slashes, no trailing slash, so Windows and Linux paths compare.
fn normalize(path: &str) -> String {
    let mut path = path.trim().replace('\\', "/");
    while path.len() > 1 && path.ends_with('/') {
        path.pop();
    }
    path
}

/// A finished file in qBittorrent's download folder, ready to copy.
#[derive(Debug, Clone)]
pub struct FinishedFile {
    /// Path inside the torrent, with `/` separators.
    pub name: String,
    pub source: PathBuf,
    pub size: u64,
}

#[derive(Deserialize, Debug)]
struct TorrentInfo {
    #[serde(default)]
    name: String,
    #[serde(default)]
    state: String,
    #[serde(default)]
    progress: f64,
    #[serde(default)]
    size: i64,
    #[serde(default)]
    completed: i64,
    #[serde(default)]
    amount_left: i64,
    #[serde(default)]
    save_path: String,
}

#[derive(Deserialize, Debug)]
struct TorrentFile {
    name: String,
    size: u64,
    #[serde(default)]
    progress: f64,
    #[serde(default = "default_priority")]
    priority: i64,
}

fn default_priority() -> i64 {
    1
}

pub struct Qbit {
    client: Client,
    origin: String,
}

impl Qbit {
    /// Sign in to the WebUI. With "bypass authentication for localhost"
    /// turned on, the sign-in is skipped and the session still works.
    pub async fn connect(config: &QbitConfig) -> Result<Self> {
        let origin = config.origin();
        let client = Client::builder()
            .cookie_store(true)
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            .build()?;
        let qbit = Qbit { client, origin };
        let login = qbit
            .client
            .post(qbit.url("auth/login"))
            .header("Referer", &qbit.origin)
            .header("Origin", &qbit.origin)
            .form(&[("username", config.username.as_str()), ("password", config.password.as_str())])
            .send()
            .await
            .map_err(|e| unreachable(&qbit.origin, e))?;
        let status = login.status();
        let body = login.text().await.unwrap_or_default();
        if status == StatusCode::FORBIDDEN {
            bail!("qBittorrent has temporarily banned this computer after too many failed sign-ins. Wait a while, then check the username and password in Settings.");
        }
        let version = qbit.version().await;
        match version {
            Ok(version) => {
                log::info!("Connected to qBittorrent {version} at {}", qbit.origin);
                Ok(qbit)
            }
            Err(_) if body.trim().eq_ignore_ascii_case("fails.") => {
                bail!("qBittorrent rejected the username or password. Check them in Settings.")
            }
            Err(error) => Err(error),
        }
    }

    fn url(&self, endpoint: &str) -> String {
        format!("{}/api/v2/{endpoint}", self.origin)
    }

    async fn get(&self, endpoint: &str, query: &[(&str, &str)]) -> Result<reqwest::Response> {
        let response = self
            .client
            .get(self.url(endpoint))
            .header("Referer", &self.origin)
            .query(query)
            .send()
            .await
            .map_err(|e| unreachable(&self.origin, e))?;
        check_status(response, endpoint)
    }

    async fn post_form(&self, endpoint: &str, form: &[(&str, &str)]) -> Result<reqwest::Response> {
        let response = self
            .client
            .post(self.url(endpoint))
            .header("Referer", &self.origin)
            .header("Origin", &self.origin)
            .form(form)
            .send()
            .await
            .map_err(|e| unreachable(&self.origin, e))?;
        Ok(response)
    }

    pub async fn version(&self) -> Result<String> {
        let text = self.get("app/version", &[]).await?.text().await?;
        Ok(text.trim().trim_matches('"').to_string())
    }

    async fn info(&self, hash: &str) -> Result<Option<TorrentInfo>> {
        let list: Vec<TorrentInfo> = self
            .get("torrents/info", &[("hashes", hash)])
            .await?
            .json()
            .await
            .context("qBittorrent sent an unexpected torrent list")?;
        Ok(list.into_iter().next())
    }

    async fn files(&self, hash: &str) -> Result<Vec<TorrentFile>> {
        self.get("torrents/files", &[("hash", hash)])
            .await?
            .json()
            .await
            .context("qBittorrent sent an unexpected file list")
    }

    async fn add(&self, source: TorrentSource, limit_bps: u64) -> Result<()> {
        // Adding to a missing category fails on older versions; 409 means it exists.
        let _ = self.post_form("torrents/createCategory", &[("category", CATEGORY), ("savePath", "")]).await;
        let mut form = reqwest::multipart::Form::new()
            .text("category", CATEGORY)
            // 5.x calls it "stopped", 4.x "paused".
            .text("stopped", "false")
            .text("paused", "false");
        if limit_bps > 0 {
            form = form.text("dlLimit", limit_bps.to_string());
        }
        form = match source {
            TorrentSource::Magnet(link) => form.text("urls", link),
            TorrentSource::File(bytes) => form.part(
                "torrents",
                reqwest::multipart::Part::bytes(bytes)
                    .file_name("ascendara.torrent")
                    .mime_str("application/x-bittorrent")?,
            ),
        };
        let response = self
            .client
            .post(self.url("torrents/add"))
            .header("Referer", &self.origin)
            .header("Origin", &self.origin)
            .multipart(form)
            .send()
            .await
            .map_err(|e| unreachable(&self.origin, e))?;
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        if status == StatusCode::UNSUPPORTED_MEDIA_TYPE {
            bail!("qBittorrent could not read the torrent file. Choose another download source.");
        }
        if !status.is_success() {
            bail!("qBittorrent refused the torrent (HTTP {status}): {}", body.trim());
        }
        // Before 5.1 "Fails." also means the torrent is already in the list,
        // which is fine: it's found by its hash next.
        log::info!("qBittorrent add response: {}", body.trim());
        Ok(())
    }

    /// Start a torrent that was stopped, e.g. by an earlier cancel.
    async fn start(&self, hash: &str) {
        for endpoint in ["torrents/start", "torrents/resume"] {
            if let Ok(response) = self.post_form(endpoint, &[("hashes", hash)]).await {
                if response.status() != StatusCode::NOT_FOUND {
                    return;
                }
            }
        }
    }

    async fn stop(&self, hash: &str) {
        for endpoint in ["torrents/stop", "torrents/pause"] {
            if let Ok(response) = self.post_form(endpoint, &[("hashes", hash)]).await {
                if response.status() != StatusCode::NOT_FOUND {
                    return;
                }
            }
        }
    }
}

fn check_status(response: reqwest::Response, endpoint: &str) -> Result<reqwest::Response> {
    match response.status() {
        status if status.is_success() => Ok(response),
        StatusCode::FORBIDDEN => bail!("qBittorrent rejected the sign-in. Check the username and password in Settings."),
        status => bail!("qBittorrent returned HTTP {status} for {endpoint}"),
    }
}

fn unreachable(origin: &str, error: reqwest::Error) -> anyhow::Error {
    log::warn!("qBittorrent request to {origin} failed: {error:#}");
    anyhow!("Could not reach qBittorrent at {origin}. Make sure it's running with the Web UI turned on, and check the address in Settings.")
}

/// The v1 info hash qBittorrent lists the torrent under.
pub fn info_hash(source: &TorrentSource) -> Result<String> {
    match source {
        TorrentSource::Magnet(link) => {
            let magnet = librqbit::Magnet::parse(link).context("The magnet link is not valid")?;
            magnet
                .as_id20()
                .map(|id| id.as_string())
                .ok_or_else(|| anyhow!("qBittorrent support needs a magnet link with a BitTorrent v1 hash"))
        }
        TorrentSource::File(bytes) => {
            let meta = librqbit::torrent_from_bytes(bytes)
                .map_err(|e| anyhow!("The torrent file is damaged or not supported ({e})"))?;
            Ok(meta.info_hash.as_string())
        }
    }
}

/// Add the torrent to qBittorrent and wait until it has finished
/// downloading. Returns the finished files where this computer can read
/// them. The torrent stays in qBittorrent, seeding.
pub async fn download(
    config: &QbitConfig,
    source: TorrentSource,
    stop: &StopFlag,
    counter: Arc<Counter>,
    limit_bps: u64,
) -> Result<Vec<FinishedFile>> {
    let hash = info_hash(&source)?;
    let qbit = Qbit::connect(config).await?;
    if qbit.info(&hash).await?.is_none() {
        qbit.add(source, limit_bps).await?;
    } else {
        log::info!("Torrent {hash} is already in qBittorrent");
    }
    qbit.start(&hash).await;

    let added = Instant::now();
    let mut last_progress = (0i64, Instant::now());
    let info = loop {
        if stop.is_set() {
            qbit.stop(&hash).await;
            return Err(Cancelled.into());
        }
        let Some(info) = qbit.info(&hash).await? else {
            if added.elapsed() > APPEAR_TIMEOUT {
                bail!("qBittorrent did not add the torrent. Check qBittorrent for an error message.");
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
            continue;
        };
        match info.state.as_str() {
            "error" => bail!("qBittorrent reported an error for this torrent. Check qBittorrent for details."),
            "missingFiles" => bail!("qBittorrent can't find this torrent's files. Check qBittorrent for details."),
            _ => {}
        }
        let size = info.size.max(0);
        let done = info.completed.max(0).min(size);
        if size > 0 {
            counter.total.store(size as u64, Ordering::Relaxed);
            counter.done.store(done as u64, Ordering::Relaxed);
        }
        let busy = info.state.starts_with("checking") || info.state == "moving" || matches!(info.state.as_str(), "metaDL" | "forcedMetaDL");
        if size > 0 && info.amount_left == 0 && info.progress >= 1.0 && !busy {
            break info;
        }
        if done > last_progress.0 {
            last_progress = (done, Instant::now());
        } else if last_progress.1.elapsed() > STALL_TIMEOUT {
            bail!("The torrent has had no peers sending data for 30 minutes. Try again later or choose another download source.");
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    };
    log::info!("qBittorrent finished {} ({} bytes) in {}", info.name, info.size, info.save_path);

    let base = config.map_path(&info.save_path);
    let mut finished = Vec::new();
    for file in qbit.files(&hash).await? {
        if file.priority == 0 || file.progress < 1.0 {
            continue;
        }
        let name = file.name.replace('\\', "/");
        let mut source = base.clone();
        for part in name.split('/') {
            if part.is_empty() || part == "." || part == ".." {
                bail!("qBittorrent reported an unsafe file name: {name}");
            }
            source.push(part);
        }
        finished.push(FinishedFile { name, source, size: file.size });
    }
    if finished.is_empty() {
        bail!("qBittorrent finished the torrent but none of its files were selected for download.");
    }
    if let Some(missing) = finished.iter().find(|f| !f.source.is_file()) {
        log::warn!("qBittorrent file not reachable: {}", missing.source.display());
        bail!(
            "Ascendara can't open qBittorrent's download at {}. If qBittorrent runs on another computer or in Docker, set the folder mapping in Settings.",
            base.display()
        );
    }
    Ok(finished)
}

/// Copy the finished files into `folder` so installing never touches the
/// files qBittorrent is seeding.
pub fn copy_finished(files: &[FinishedFile], folder: &Path, stop: &StopFlag, counter: &Counter) -> Result<()> {
    use std::io::{Read, Write};
    counter.total.store(files.iter().map(|f| f.size).sum(), Ordering::Relaxed);
    counter.done.store(0, Ordering::Relaxed);
    let mut buffer = vec![0u8; 4 * 1024 * 1024];
    for file in files {
        let target = crate::util::member_path(folder, &file.name)?;
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut reader = std::fs::File::open(&file.source)
            .with_context(|| format!("Could not open {} in qBittorrent's download folder", file.name))?;
        let mut writer = std::fs::File::create(&target).with_context(|| format!("Could not create {}", target.display()))?;
        loop {
            stop.check()?;
            let read = reader.read(&mut buffer)?;
            if read == 0 {
                break;
            }
            writer.write_all(&buffer[..read])?;
            counter.done.fetch_add(read as u64, Ordering::Relaxed);
        }
        writer.flush()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(host: &str, port: u16) -> QbitConfig {
        QbitConfig { host: host.into(), port, ..Default::default() }
    }

    #[test]
    fn builds_origin_from_host_and_port() {
        assert_eq!(config("localhost", 8080).origin(), "http://localhost:8080");
        assert_eq!(config("", 8080).origin(), "http://localhost:8080");
        assert_eq!(config("https://seedbox.example/", 443).origin(), "https://seedbox.example:443");
        assert_eq!(config("192.168.1.5:9090", 8080).origin(), "http://192.168.1.5:9090");
        assert_eq!(config("[::1]", 8080).origin(), "http://[::1]:8080");
        assert_eq!(config("https://host.example/qbittorrent", 8080).origin(), "https://host.example/qbittorrent");
    }

    #[test]
    fn maps_remote_paths_to_local_ones() {
        let mut c = QbitConfig { remote_path: "/downloads/".into(), local_path: "Z:\\downloads".into(), ..Default::default() };
        assert_eq!(c.map_path("/downloads/Ascendara"), PathBuf::from("Z:\\downloads").join("Ascendara"));
        assert_eq!(c.map_path("/downloads"), PathBuf::from("Z:\\downloads"));
        // Only whole folder names match.
        assert_eq!(c.map_path("/downloads2/x"), PathBuf::from("/downloads2/x"));
        c.remote_path = "D:\\Torrents".into();
        c.local_path = "\\\\nas\\torrents".into();
        assert_eq!(c.map_path("d:/torrents/Game"), PathBuf::from("\\\\nas\\torrents").join("Game"));
        // No mapping: paths are used as they are.
        assert_eq!(QbitConfig::default().map_path("C:\\Torrents\\Game"), PathBuf::from("C:\\Torrents\\Game"));
    }

    #[test]
    fn reads_info_hash_from_magnet() {
        let source = TorrentSource::Magnet("magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel".into());
        assert_eq!(info_hash(&source).unwrap(), "08ada5a7a6183aae1e09d831df6748d566095a10");
    }
}
