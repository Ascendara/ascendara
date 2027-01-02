/**
 * Proton Module
 * Handles Proton/Wine runner detection, download, prefix management for Linux.
 */

const fs = require("fs-extra");
const path = require("path");
const os = require("os");
const { execFile } = require("child_process");
const { Readable, Transform } = require("stream");
const { pipeline } = require("stream/promises");
const { ipcMain, BrowserWindow } = require("electron");
const {
  isLinux,
  linuxConfigDir,
  linuxCompatDataDir,
  linuxRunnersDir,
  STEAM_COMMON_PATHS,
  STEAM_INSTALL_PATHS,
} = require("../core/config");
const { getSettingsManager } = require("../core/settings");
const { mergeDllOverrides } = require("./onlinefix-parser");

// Helpers

const DOWNLOAD_PROGRESS_THROTTLE_MS = 150;

/**
 * Stream a fetch Response body directly to disk without buffering the entire
 * archive in memory, throttling progress updates and removing partial files
 * if the transfer fails or is aborted.
 */
async function streamResponseToFile(
  response,
  destPath,
  {
    fallbackTotalSize = 0,
    throttleMs = DOWNLOAD_PROGRESS_THROTTLE_MS,
    onProgress = null,
    now = Date.now,
    signal = null,
  } = {}
) {
  if (!response?.body) {
    throw new Error("Download response has no readable body");
  }

  const headerSize = Number(response.headers?.get?.("content-length"));
  const fallbackSize = Number(fallbackTotalSize);
  const totalSize =
    Number.isFinite(headerSize) && headerSize > 0
      ? headerSize
      : Number.isFinite(fallbackSize) && fallbackSize > 0
        ? fallbackSize
        : 0;

  let downloaded = 0;
  let lastEmitAt = -Infinity;
  let lastEmittedDownloaded = -1;
  let lastEmittedRatio = -1;

  const emitProgress = (force, completed = false) => {
    if (!onProgress) return;
    const current = now();
    if (!force && current - lastEmitAt < throttleMs) return;
    const ratio = completed ? 1 : totalSize > 0 ? Math.min(1, downloaded / totalSize) : 0;
    if (force && downloaded === lastEmittedDownloaded && ratio === lastEmittedRatio) {
      return;
    }
    lastEmitAt = current;
    lastEmittedDownloaded = downloaded;
    lastEmittedRatio = ratio;
    onProgress({ downloaded, totalSize, ratio });
  };

  // Always emit initial 0% progress
  emitProgress(true, false);

  const source =
    typeof ReadableStream !== "undefined" && response.body instanceof ReadableStream
      ? Readable.fromWeb(response.body)
      : typeof response.body.getReader === "function"
        ? Readable.from(
            (async function* () {
              const reader = response.body.getReader();
              try {
                while (true) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  yield value;
                }
              } finally {
                reader.releaseLock?.();
              }
            })()
          )
        : response.body;

  const progressCounter = new Transform({
    transform(chunk, _encoding, callback) {
      downloaded += chunk.length;
      emitProgress(false, false);
      callback(null, chunk);
    },
  });

  const writeStream = fs.createWriteStream(destPath);

  try {
    if (signal) {
      await pipeline(source, progressCounter, writeStream, { signal });
    } else {
      await pipeline(source, progressCounter, writeStream);
    }
    // Always emit final 100% progress
    emitProgress(true, true);
    return { downloaded, totalSize };
  } catch (err) {
    await fs.remove(destPath).catch(() => {});
    throw err;
  }
}

function formatDownloadStatus(downloaded, totalSize) {
  const downloadedMb = (downloaded / (1024 * 1024)).toFixed(1);
  if (totalSize > 0) {
    return `Downloading... ${downloadedMb} / ${(totalSize / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `Downloading... ${downloadedMb} MB`;
}

/**
 * Sanitize a game name for use as a folder name
 */
function sanitizeGameSlug(name) {
  return name
    .replace(/[^\w\s\-().]/g, "")
    .replace(/\s+/g, "_")
    .substring(0, 100);
}

/**
 * Check if a file is a Windows executable
 */
function isWindowsExecutable(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return [".exe", ".msi", ".bat"].includes(ext);
}

/**
 * Find Steam client install path (needed by some Proton versions)
 */
function findSteamInstallPath() {
  for (const steamPath of STEAM_INSTALL_PATHS) {
    if (fs.existsSync(steamPath)) {
      return steamPath;
    }
  }
  return path.join(os.homedir(), ".steam/steam"); // fallback
}

function isExecutableFile(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolve the umu-run binary: Ascendara's own copy first, then a system install
 * (PATH plus common locations, since desktop launchers often get a minimal PATH)
 */
function getUmuBin() {
  const { linuxUmuBin } = require("../core/config");
  if (!isLinux) return null;
  if (isExecutableFile(linuxUmuBin)) return linuxUmuBin;

  const dirs = [
    ...(process.env.PATH || "").split(path.delimiter).filter(Boolean),
    path.join(os.homedir(), ".local/bin"),
    "/usr/local/bin",
    "/usr/bin",
  ];
  for (const dir of dirs) {
    const candidate = path.join(dir, "umu-run");
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

/**
 * Detects if umu-run is installed
 */
function isUmuInstalled() {
  return !!getUmuBin();
}

// Directory Setup

/**
 * Ensure all Linux-specific directories exist.
 * Called at app startup.
 */
function ensureLinuxDirectories() {
  if (!isLinux) return;

  const { linuxUmuDir } = require("../core/config");
  const dirs = [linuxConfigDir, linuxCompatDataDir, linuxRunnersDir, linuxUmuDir];

  for (const dir of dirs) {
    if (dir) {
      fs.ensureDirSync(dir);
    }
  }

  console.log("[Proton] Linux directories ensured:", linuxConfigDir);
}

// Proton Detection

/**
 * Scan for installed Proton versions in Steam directories and custom runners.
 * Returns array of { name, path, version, source }
 */
/**
 * The version numbers in a Proton folder name, or null for unnumbered builds:
 * "Proton 10.0" -> [10, 0], "GE-Proton10-25" -> [10, 25],
 * "Proton - Experimental" -> null
 */
function protonVersionNumbers(name) {
  const match = String(name).match(/proton[^0-9]*(\d+)(?:[.-](\d+))?(?:[.-](\d+))?/i);
  return match ? match.slice(1).filter(Boolean).map(Number) : null;
}

async function detectInstalledProtons() {
  if (!isLinux) return [];

  let protons = [];
  const seen = new Set();

  // 1. Scan Steam common directories
  for (const commonPath of STEAM_COMMON_PATHS) {
    if (!fs.existsSync(commonPath)) continue;

    try {
      const dirs = await fs.readdir(commonPath, { withFileTypes: true });
      for (const d of dirs) {
        if (!d.isDirectory()) continue;
        if (!d.name.toLowerCase().includes("proton")) continue;

        const protonScript = path.join(commonPath, d.name, "proton");
        if (fs.existsSync(protonScript)) {
          const fullPath = path.join(commonPath, d.name);
          if (!seen.has(fullPath)) {
            seen.add(fullPath);
            protons.push({
              name: d.name,
              path: fullPath,
              version: d.name.replace(/Proton\s*/i, "").trim() || "Unknown",
              source: "steam",
            });
          }
        }
      }
    } catch (err) {
      console.warn(`[Proton] Error scanning ${commonPath}:`, err.message);
    }
  }

  // 2. Scan custom runners directory (~/.ascendara/runners/)
  if (fs.existsSync(linuxRunnersDir)) {
    try {
      const dirs = await fs.readdir(linuxRunnersDir, { withFileTypes: true });
      for (const d of dirs) {
        if (!d.isDirectory()) continue;

        const protonScript = path.join(linuxRunnersDir, d.name, "proton");
        if (fs.existsSync(protonScript)) {
          const fullPath = path.join(linuxRunnersDir, d.name);
          if (!seen.has(fullPath)) {
            seen.add(fullPath);
            protons.push({
              name: d.name,
              path: fullPath,
              version: d.name.replace(/.*Proton\s*/i, "").trim() || d.name,
              source: "custom",
            });
          }
        }
      }
    } catch (err) {
      console.warn(`[Proton] Error scanning runners dir:`, err.message);
    }
  }

  const seenRealPaths = new Set();
  const dedupedProtons = [];

  for (const p of protons) {
    let realPath;
    try {
      realPath = await fs.realpath(p.path);
    } catch (e) {
      realPath = p.path; // fallback if realpath fails
    }

    if (!seenRealPaths.has(realPath)) {
      seenRealPaths.add(realPath);
      dedupedProtons.push(p);
    }
  }

  protons = dedupedProtons;

  // Sort: Cachy Proton first, then numbered releases newest first, then
  // unnumbered builds (Experimental, Hotfix), which auto should only fall back to
  protons.sort((a, b) => {
    const aIsCachy = a.name.toLowerCase().includes("cachyos");
    const bIsCachy = b.name.toLowerCase().includes("cachyos");
    if (aIsCachy && !bIsCachy) return -1;
    if (!aIsCachy && bIsCachy) return 1;
    const aVersion = protonVersionNumbers(a.name);
    const bVersion = protonVersionNumbers(b.name);
    if (aVersion && !bVersion) return -1;
    if (!aVersion && bVersion) return 1;
    if (aVersion && bVersion) {
      for (let i = 0; i < Math.max(aVersion.length, bVersion.length); i++) {
        const diff = (bVersion[i] || 0) - (aVersion[i] || 0);
        if (diff) return diff;
      }
    }
    return a.name.localeCompare(b.name);
  });

  return protons;
}

/**
 * Detect if system Wine is available as fallback
 */
async function detectSystemWine() {
  const { findWine } = require("./wine-setup");
  return findWine();
}

/**
 * Get all available runners (Proton + Wine)
 */
async function getAllRunners() {
  const protons = await detectInstalledProtons();
  const wine = await detectSystemWine();

  const runners = [...protons];
  if (wine) {
    runners.push(wine);
  }

  return runners;
}

// UMU Proton Download
/**
 * Fetch info about the latest UMU-Proton release (Open-Wine-Components)
 */
async function getUmuProtonInfo() {
  try {
    const releaseRes = await fetch(
      "https://api.github.com/repos/Open-Wine-Components/umu-proton/releases/latest",
      { headers: { "User-Agent": "Ascendara-Launcher" } }
    );
    if (!releaseRes.ok) throw new Error(`GitHub API error ${releaseRes.status}`);

    const release = await releaseRes.json();
    const tagName = release.tag_name;

    const tarAsset = release.assets.find(
      a => a.name.endsWith(".tar.gz") && !a.name.includes("sha512sum")
    );

    if (!tarAsset) {
      throw new Error("No tar.gz asset found in the latest UMU-Proton release");
    }

    const extractedDirName = tarAsset.name.replace(/\.tar\.gz$/, "");
    const targetDir = path.join(linuxRunnersDir, extractedDirName);
    const alreadyInstalled = fs.existsSync(path.join(targetDir, "proton"));

    // Check if ANY UMU-Proton is installed (for update detection)
    let installedUmuVersions = [];
    if (fs.existsSync(linuxRunnersDir)) {
      try {
        const dirs = await fs.readdir(linuxRunnersDir, { withFileTypes: true });
        for (const d of dirs) {
          if (d.isDirectory() && d.name.toLowerCase().includes("umu-proton")) {
            if (fs.existsSync(path.join(linuxRunnersDir, d.name, "proton"))) {
              installedUmuVersions.push(d.name);
            }
          }
        }
      } catch (e) {}
    }

    const hasOlderVersion = installedUmuVersions.length > 0 && !alreadyInstalled;

    return {
      success: true,
      name: tagName,
      fileName: tarAsset.name,
      size: tarAsset.size,
      sizeFormatted: `${(tarAsset.size / (1024 * 1024)).toFixed(0)} MB`,
      downloadUrl: tarAsset.browser_download_url,
      alreadyInstalled,
      installPath: targetDir,
      // Update info
      updateAvailable: hasOlderVersion,
      installedVersions: installedUmuVersions,
      latestVersion: tagName,
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * Remove old UMU-Proton versions after a successful update.
 * Keeps only the specified version.
 */
async function removeOldUmuProton(keepVersion) {
  if (!fs.existsSync(linuxRunnersDir)) return [];

  const removed = [];
  try {
    const dirs = await fs.readdir(linuxRunnersDir, { withFileTypes: true });
    for (const d of dirs) {
      if (
        d.isDirectory() &&
        d.name.toLowerCase().includes("umu-proton") &&
        d.name !== keepVersion
      ) {
        const fullPath = path.join(linuxRunnersDir, d.name);
        await fs.remove(fullPath);
        removed.push(d.name);
        console.log(`[Proton] Removed old UMU-Proton version: ${d.name}`);
      }
    }
  } catch (err) {
    console.error("[Proton] Error removing old UMU-Proton versions:", err);
  }
  return removed;
}

/**
 * Download and install UMU-Proton
 */
async function downloadUmuProton(parentWindow) {
  if (!isLinux) {
    return { success: false, message: "Only available on Linux" };
  }

  const progressWindow = new BrowserWindow({
    width: 520,
    height: 280,
    parent: parentWindow || undefined,
    modal: !!parentWindow,
    frame: false,
    transparent: true,
    resizable: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });

  await progressWindow.loadURL(
    "data:text/html;charset=utf-8," +
      encodeURIComponent(`<!DOCTYPE html><html><head><style>
        * { margin: 0; box-sizing: border-box; }
        body {
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
          background: rgba(24, 24, 27, 0.97);
          color: #e4e4e7;
          padding: 32px;
          height: 100vh;
          display: flex; flex-direction: column;
          align-items: center; justify-content: center;
          gap: 16px; border-radius: 12px;
          border: 1px solid rgba(255,255,255,0.1);
        }
        .spinner { width: 36px; height: 36px; border: 3px solid rgba(255,255,255,0.1); border-top: 3px solid #8b5cf6; border-radius: 50%; animation: spin 0.8s linear infinite; }
        @keyframes spin { to { transform: rotate(360deg); } }
        h3 { font-size: 16px; font-weight: 600; }
        .status { font-size: 13px; color: #a1a1aa; text-align: center; min-height: 20px; }
        .progress-wrap { width: 100%; max-width: 400px; }
        .progress-bar { height: 6px; background: rgba(255,255,255,0.08); border-radius: 3px; overflow: hidden; }
        .progress { height: 100%; background: linear-gradient(90deg, #8b5cf6, #6d28d9); border-radius: 3px; transition: width 0.3s ease; width: 0%; }
        .percent { font-size: 12px; color: #71717a; text-align: right; margin-top: 4px; }
      </style></head><body>
        <div class="spinner"></div>
        <h3>Downloading UMU-Proton</h3>
        <div class="status">Fetching latest release...</div>
        <div class="progress-wrap">
          <div class="progress-bar"><div class="progress" id="prog"></div></div>
          <div class="percent" id="pct"></div>
        </div>
      </body></html>`)
  );

  const updateStatus = msg =>
    !progressWindow.isDestroyed() &&
    progressWindow.webContents
      .executeJavaScript(
        `document.querySelector('.status').textContent=${JSON.stringify(msg)};`
      )
      .catch(() => {});
  const updateProgress = pct =>
    !progressWindow.isDestroyed() &&
    progressWindow.webContents
      .executeJavaScript(
        `document.getElementById('prog').style.width='${pct}%';document.getElementById('pct').textContent='${Math.round(pct)}%';`
      )
      .catch(() => {});
  const updateDownloadUI = (pct, msg) =>
    !progressWindow.isDestroyed() &&
    progressWindow.webContents
      .executeJavaScript(
        `document.getElementById('prog').style.width='${pct}%';document.getElementById('pct').textContent='${Math.round(pct)}%';document.querySelector('.status').textContent=${JSON.stringify(msg)};`
      )
      .catch(() => {});

  let tempPath = null;
  try {
    // 1. Get release info
    updateStatus("Fetching latest UMU-Proton release...");
    updateProgress(5);

    const info = await getUmuProtonInfo();
    if (!info.success) throw new Error(info.error);

    // Check if already installed
    if (info.alreadyInstalled) {
      updateStatus(`${info.name} is already installed!`);
      updateProgress(100);
      await new Promise(r => setTimeout(r, 2000));
      if (!progressWindow.isDestroyed()) progressWindow.close();
      return {
        success: true,
        message: "Already installed",
        path: info.installPath,
        name: info.name,
      };
    }

    // 2. Download (streamed directly to disk with throttled IPC updates)
    updateStatus(`Downloading ${info.fileName} (${info.sizeFormatted})...`);
    updateProgress(10);

    tempPath = path.join(
      os.tmpdir(),
      `${info.fileName}.${process.pid}.${Date.now()}.tmp`
    );

    const downloadRes = await fetch(info.downloadUrl);
    if (!downloadRes.ok) throw new Error(`Download failed: ${downloadRes.status}`);

    await streamResponseToFile(downloadRes, tempPath, {
      fallbackTotalSize: info.size,
      onProgress: ({ downloaded, totalSize, ratio }) => {
        const pct = 10 + ratio * 60;
        updateDownloadUI(pct, formatDownloadStatus(downloaded, totalSize));
      },
    });

    // 3. Extract
    updateStatus("Extracting (this may take a moment)...");
    updateProgress(75);

    fs.ensureDirSync(linuxRunnersDir);

    await new Promise((resolve, reject) => {
      const proc = execFile(
        "tar",
        ["-xzf", tempPath, "-C", linuxRunnersDir],
        { maxBuffer: 10 * 1024 * 1024 },
        err => {
          if (err) reject(err);
          else resolve();
        }
      );
      proc.stderr.on("data", data => {
        updateStatus(`Extracting: ${data.toString().trim().substring(0, 60)}`);
      });
    });

    updateProgress(90);

    // 4. Cleanup temp file
    await fs.remove(tempPath);

    // 5. Verify installation
    let installedPath = info.installPath;
    let installedName = info.name;

    if (!fs.existsSync(path.join(installedPath, "proton"))) {
      const extractedDirs = await fs.readdir(linuxRunnersDir, { withFileTypes: true });
      const found = extractedDirs.find(
        d => d.isDirectory() && d.name.toLowerCase().includes("umu-proton")
      );
      if (found && fs.existsSync(path.join(linuxRunnersDir, found.name, "proton"))) {
        installedPath = path.join(linuxRunnersDir, found.name);
        installedName = found.name;
      } else {
        throw new Error("Extraction succeeded but proton script not found");
      }
    }

    // 6. Auto-select this runner if current setting is "auto"
    const settingsManager = getSettingsManager();
    const currentSettings = settingsManager.getSettings();
    if (!currentSettings.linuxRunner || currentSettings.linuxRunner === "auto") {
      settingsManager.updateSetting("linuxRunner", installedPath);
      console.log(`[Proton] Auto-selected ${installedName} as default runner`);
    }

    // 7. If the current runner was an old UMU-Proton version, update it
    if (currentSettings.linuxRunner && currentSettings.linuxRunner !== "auto") {
      const currentRunnerName = path.basename(currentSettings.linuxRunner);
      if (
        currentRunnerName.toLowerCase().includes("umu-proton") &&
        currentRunnerName !== installedName
      ) {
        settingsManager.updateSetting("linuxRunner", installedPath);
        console.log(
          `[Proton] Updated runner from ${currentRunnerName} to ${installedName}`
        );
      }
    }

    // 8. Remove old UMU-Proton versions
    const removedVersions = await removeOldUmuProton(installedName);
    if (removedVersions.length > 0) {
      console.log(
        `[Proton] Cleaned up old UMU-Proton versions: ${removedVersions.join(", ")}`
      );
    }

    updateStatus(`${installedName} installed successfully!`);
    updateProgress(100);
    await new Promise(r => setTimeout(r, 2000));
    if (!progressWindow.isDestroyed()) progressWindow.close();

    return {
      success: true,
      message: `${installedName} installed`,
      path: installedPath,
      name: installedName,
    };
  } catch (err) {
    console.error("[Proton] UMU-Proton download failed:", err);
    if (!progressWindow.isDestroyed()) {
      updateStatus(`Error: ${err.message}`);
      await new Promise(r => setTimeout(r, 3000));
      if (!progressWindow.isDestroyed()) progressWindow.close();
    }
    return { success: false, message: err.message };
  } finally {
    if (tempPath) await fs.remove(tempPath).catch(() => {});
  }
}

/**
 * Download and install umu-run binary (UMU Launcher)
 */
async function downloadUmuLauncher(parentWindow) {
  if (!isLinux) return { success: false, message: "Linux only" };

  const { linuxUmuDir, linuxUmuBin } = require("../core/config");
  const fs = require("fs-extra");
  const path = require("path");
  const os = require("os");
  const { execFile } = require("child_process");

  // Create progress window
  const progressWindow = new BrowserWindow({
    width: 520,
    height: 280,
    parent: parentWindow || undefined,
    modal: !!parentWindow,
    frame: false,
    transparent: true,
    resizable: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false },
  });

  await progressWindow.loadURL(
    "data:text/html;charset=utf-8," +
      encodeURIComponent(`<!DOCTYPE html><html><head><style>
        * { margin: 0; box-sizing: border-box; }
        body {
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
          background: rgba(24, 24, 27, 0.97);
          color: #e4e4e7;
          padding: 32px;
          height: 100vh;
          display: flex; flex-direction: column;
          align-items: center; justify-content: center;
          gap: 16px; border-radius: 12px;
          border: 1px solid rgba(255,255,255,0.1);
        }
        .spinner { width: 36px; height: 36px; border: 3px solid rgba(255,255,255,0.1); border-top: 3px solid #8b5cf6; border-radius: 50%; animation: spin 0.8s linear infinite; }
        @keyframes spin { to { transform: rotate(360deg); } }
        h3 { font-size: 16px; font-weight: 600; }
        .status { font-size: 13px; color: #a1a1aa; text-align: center; min-height: 20px; }
        .progress-wrap { width: 100%; max-width: 400px; }
        .progress-bar { height: 6px; background: rgba(255,255,255,0.08); border-radius: 3px; overflow: hidden; }
        .progress { height: 100%; background: linear-gradient(90deg, #8b5cf6, #6d28d9); border-radius: 3px; transition: width 0.3s ease; width: 0%; }
        .percent { font-size: 12px; color: #71717a; text-align: right; margin-top: 4px; }
      </style></head><body>
        <div class="spinner"></div>
        <h3>Downloading UMU Launcher</h3>
        <div class="status">Fetching latest release...</div>
        <div class="progress-wrap">
          <div class="progress-bar"><div class="progress" id="prog"></div></div>
          <div class="percent" id="pct"></div>
        </div>
      </body></html>`)
  );

  const updateStatus = m =>
    !progressWindow.isDestroyed() &&
    progressWindow.webContents
      .executeJavaScript(
        `document.querySelector('.status').textContent=${JSON.stringify(m)}`
      )
      .catch(() => {});
  const updateProgress = p =>
    !progressWindow.isDestroyed() &&
    progressWindow.webContents
      .executeJavaScript(`document.getElementById('prog').style.width='${p}%'`)
      .catch(() => {});

  let tempDir;
  try {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "ascendara-umu-"));
    updateStatus("Fetching latest UMU release...");

    // 1. Get release info
    const res = await fetch(
      "https://api.github.com/repos/Open-Wine-Components/umu-launcher/releases/latest",
      {
        headers: { "User-Agent": "Ascendara-Launcher" },
      }
    );
    if (!res.ok) throw new Error(`GitHub API error ${res.status}`);
    const release = await res.json();
    const version = release.tag_name;
    const asset = release.assets.find(a => a.name.endsWith("-zipapp.tar"));

    if (!asset) throw new Error("UMU Launcher zipapp asset not found");

    // Verify version
    const versionFile = path.join(linuxUmuDir, "version");
    if (fs.existsSync(linuxUmuBin) && fs.existsSync(versionFile)) {
      if (fs.readFileSync(versionFile, "utf8").trim() === version) {
        if (!progressWindow.isDestroyed()) progressWindow.close();
        return { success: true, alreadyInstalled: true };
      }
    }

    // 2. Download
    updateStatus(`Downloading UMU v${version}...`);
    const downloadRes = await fetch(asset.browser_download_url);
    if (!downloadRes.ok) throw new Error(`Download failed: ${downloadRes.status}`);

    const tmpTar = path.join(tempDir, "umu-launcher.tar");
    await streamResponseToFile(downloadRes, tmpTar, {
      fallbackTotalSize: asset.size,
      onProgress: ({ ratio }) => {
        updateProgress(Math.min(80, ratio * 80));
      },
    });

    // 3. Extract and cleanup
    updateStatus("Extracting UMU...");
    updateProgress(90);
    fs.ensureDirSync(linuxUmuDir);

    const stagingDir = path.join(tempDir, "unpacked");
    await fs.ensureDir(stagingDir);

    await new Promise((resolve, reject) => {
      // Structure: tar -> dossier umu/ -> fichier umu-run
      // --strip-components=1 enlève le dossier "umu/"
      execFile("tar", ["-xf", tmpTar, "-C", stagingDir, "--strip-components=1"], err => {
        if (err) reject(err);
        else resolve();
      });
    });

    // 4. Finalization
    const stagedBin = path.join(stagingDir, "umu-run");
    await fs.chmod(stagedBin, 0o755);
    await new Promise((resolve, reject) => {
      execFile(stagedBin, ["--version"], { timeout: 30000 }, error => {
        if (error)
          reject(
            new Error(
              "UMU could not run. Check Python and runtime dependencies: " + error.message
            )
          );
        else resolve();
      });
    });
    await fs.copy(stagingDir, linuxUmuDir, { overwrite: true });
    fs.writeFileSync(versionFile, version, "utf8");
    fs.removeSync(tmpTar);

    updateStatus("Installation complete!");
    updateProgress(100);
    await new Promise(r => setTimeout(r, 1000));
    if (!progressWindow.isDestroyed()) progressWindow.close();
    return { success: true };
  } catch (err) {
    if (!progressWindow.isDestroyed()) {
      updateStatus("Error: " + err.message);
      await new Promise(r => setTimeout(r, 3000));
      if (!progressWindow.isDestroyed()) progressWindow.close();
    }
    return { success: false, error: err.message };
  } finally {
    if (tempDir) await fs.remove(tempDir);
  }
}

// Proton CachyOS

async function getProtonCachyOSInfo() {
  try {
    const releaseRes = await fetch(
      "https://api.github.com/repos/CachyOS/proton-cachyos/releases/latest",
      { headers: { "User-Agent": "Ascendara-Launcher" } }
    );
    if (!releaseRes.ok) throw new Error(`GitHub API returned ${releaseRes.status}`);

    const release = await releaseRes.json();
    const tagName = release.tag_name;

    const tarAsset = release.assets.find(a => {
      const n = a.name;
      return (
        (n.endsWith(".tar.xz") || n.endsWith(".tar.gz")) &&
        n.includes("x86_64") &&
        !n.includes("x86_64_v3") &&
        !n.includes("arm64") &&
        !n.includes("sha512sum")
      );
    });
    if (!tarAsset) throw new Error("No tarball found in latest proton-cachyos release");

    const extractedDirName = tarAsset.name.replace(/\.tar\.(xz|gz)$/, "");
    const targetDir = path.join(linuxRunnersDir, extractedDirName);

    // Normalize: strip "proton-" prefix and "-x86_64"/"-x86_64_v3"/"-arm64" suffix
    // to compare "cachyos-11.0-20260601-slr" and  "proton-cachyos-11.0-20260601-slr-x86_64" for examplz
    const normalizeCachyName = name =>
      name
        .toLowerCase()
        .replace(/^proton-/, "")
        .replace(/-x86_64(_v3)?$/, "")
        .replace(/-arm64$/, "");

    const normalizedLatest = normalizeCachyName(tagName);

    let installedCachyVersions = [];
    let alreadyUpToDate = false;
    if (fs.existsSync(linuxRunnersDir)) {
      try {
        const dirs = await fs.readdir(linuxRunnersDir, { withFileTypes: true });
        for (const d of dirs) {
          if (d.isDirectory() && d.name.toLowerCase().includes("cachyos")) {
            if (fs.existsSync(path.join(linuxRunnersDir, d.name, "proton"))) {
              installedCachyVersions.push(d.name);
              if (normalizeCachyName(d.name) === normalizedLatest) {
                alreadyUpToDate = true;
              }
            }
          }
        }
      } catch (e) {}
    }

    const alreadyInstalled = alreadyUpToDate;
    const hasOlderVersion = installedCachyVersions.length > 0 && !alreadyUpToDate;

    return {
      success: true,
      name: tagName,
      fileName: tarAsset.name,
      size: tarAsset.size,
      sizeFormatted: `${(tarAsset.size / (1024 * 1024)).toFixed(0)} MB`,
      downloadUrl: tarAsset.browser_download_url,
      alreadyInstalled,
      installPath: targetDir,
      updateAvailable: hasOlderVersion,
      installedVersions: installedCachyVersions,
      latestVersion: tagName,
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

async function removeOldProtonCachyOS(keepVersion) {
  if (!fs.existsSync(linuxRunnersDir)) return [];
  const removed = [];
  try {
    const dirs = await fs.readdir(linuxRunnersDir, { withFileTypes: true });
    for (const d of dirs) {
      if (
        d.isDirectory() &&
        d.name.toLowerCase().includes("cachyos") &&
        d.name !== keepVersion
      ) {
        await fs.remove(path.join(linuxRunnersDir, d.name));
        removed.push(d.name);
      }
    }
  } catch (err) {
    console.error("[Proton] Error removing old CachyOS versions:", err);
  }
  return removed;
}

async function downloadProtonCachyOS(parentWindow) {
  if (!isLinux) return { success: false, message: "Only available on Linux" };

  const progressWindow = new BrowserWindow({
    width: 520,
    height: 280,
    parent: parentWindow || undefined,
    modal: !!parentWindow,
    frame: false,
    transparent: true,
    resizable: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false },
  });

  await progressWindow.loadURL(
    "data:text/html;charset=utf-8," +
      encodeURIComponent(`<!DOCTYPE html><html><head><style>
        * { margin: 0; box-sizing: border-box; }
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
          background: rgba(24,24,27,0.97); color: #e4e4e7; padding: 32px; height: 100vh;
          display: flex; flex-direction: column; align-items: center; justify-content: center;
          gap: 16px; border-radius: 12px; border: 1px solid rgba(255,255,255,0.1); }
        .spinner { width: 36px; height: 36px; border: 3px solid rgba(255,255,255,0.1);
          border-top: 3px solid #8b5cf6; border-radius: 50%; animation: spin 0.8s linear infinite; }
        @keyframes spin { to { transform: rotate(360deg); } }
        h3 { font-size: 16px; font-weight: 600; }
        .status { font-size: 13px; color: #a1a1aa; text-align: center; min-height: 20px; }
        .progress-wrap { width: 100%; max-width: 400px; }
        .progress-bar { height: 6px; background: rgba(255,255,255,0.08); border-radius: 3px; overflow: hidden; }
        .progress { height: 100%; background: linear-gradient(90deg, #8b5cf6, #6d28d9); border-radius: 3px; transition: width 0.3s ease; width: 0%; }
        .percent { font-size: 12px; color: #71717a; text-align: right; margin-top: 4px; }
      </style></head><body>
        <div class="spinner"></div>
        <h3>Downloading Proton CachyOS</h3>
        <div class="status">Fetching latest release...</div>
        <div class="progress-wrap"><div class="progress-bar"><div class="progress" id="prog"></div></div>
        <div class="percent" id="pct"></div></div>
      </body></html>`)
  );

  const updateStatus = msg =>
    !progressWindow.isDestroyed() &&
    progressWindow.webContents
      .executeJavaScript(
        `document.querySelector('.status').textContent=${JSON.stringify(msg)};`
      )
      .catch(() => {});
  const updateProgress = pct =>
    !progressWindow.isDestroyed() &&
    progressWindow.webContents
      .executeJavaScript(
        `document.getElementById('prog').style.width='${pct}%';document.getElementById('pct').textContent='${Math.round(pct)}%';`
      )
      .catch(() => {});
  const updateDownloadUI = (pct, msg) =>
    !progressWindow.isDestroyed() &&
    progressWindow.webContents
      .executeJavaScript(
        `document.getElementById('prog').style.width='${pct}%';document.getElementById('pct').textContent='${Math.round(pct)}%';document.querySelector('.status').textContent=${JSON.stringify(msg)};`
      )
      .catch(() => {});

  let tempPath = null;
  try {
    updateStatus("Fetching latest Proton CachyOS release...");
    updateProgress(5);

    const info = await getProtonCachyOSInfo();
    if (!info.success) throw new Error(info.error);

    if (info.alreadyInstalled) {
      updateStatus(`${info.name} is already installed!`);
      updateProgress(100);
      await new Promise(r => setTimeout(r, 2000));
      if (!progressWindow.isDestroyed()) progressWindow.close();
      return {
        success: true,
        message: "Already installed",
        path: info.installPath,
        name: info.name,
      };
    }

    updateStatus(`Downloading ${info.fileName} (${info.sizeFormatted})...`);
    updateProgress(10);

    tempPath = path.join(
      os.tmpdir(),
      `${info.fileName}.${process.pid}.${Date.now()}.tmp`
    );
    const downloadRes = await fetch(info.downloadUrl);
    if (!downloadRes.ok) throw new Error(`Download failed: ${downloadRes.status}`);

    await streamResponseToFile(downloadRes, tempPath, {
      fallbackTotalSize: info.size,
      onProgress: ({ downloaded, totalSize, ratio }) => {
        const pct = 10 + ratio * 60;
        updateDownloadUI(pct, formatDownloadStatus(downloaded, totalSize));
      },
    });

    updateStatus("Extracting (this may take a moment)...");
    updateProgress(75);
    fs.ensureDirSync(linuxRunnersDir);

    // .tar.xz -> il faut -J au lieu de -z
    const tarFlag = info.fileName.endsWith(".tar.xz") ? "-xJf" : "-xzf";

    await new Promise((resolve, reject) => {
      const proc = execFile(
        "tar",
        [tarFlag, tempPath, "-C", linuxRunnersDir],
        { maxBuffer: 10 * 1024 * 1024 },
        err => (err ? reject(err) : resolve())
      );
      proc.stderr.on("data", data => {
        updateStatus(`Extracting: ${data.toString().trim().substring(0, 60)}`);
      });
    });

    updateProgress(95);
    await fs.remove(tempPath);

    let installedPath = info.installPath;
    let installedName = path.basename(info.installPath);

    if (!fs.existsSync(path.join(installedPath, "proton"))) {
      throw new Error(
        `Extraction succeeded but proton script not found at expected path: ${installedPath}`
      );
    }

    const settingsManager = getSettingsManager();
    const currentSettings = settingsManager.getSettings();
    if (!currentSettings.linuxRunner || currentSettings.linuxRunner === "auto") {
      settingsManager.updateSetting("linuxRunner", installedPath);
      console.log(`[Proton] Auto-selected ${installedName} as default runner`);
    }

    if (currentSettings.linuxRunner && currentSettings.linuxRunner !== "auto") {
      const currentRunnerName = path.basename(currentSettings.linuxRunner);
      if (
        currentRunnerName.toLowerCase().includes("cachyos") &&
        currentRunnerName !== installedName
      ) {
        settingsManager.updateSetting("linuxRunner", installedPath);
      }
    }

    const removedVersions = await removeOldProtonCachyOS(installedName);
    if (removedVersions.length > 0) {
      console.log(
        `[Proton] Cleaned up old CachyOS versions: ${removedVersions.join(", ")}`
      );
    }

    updateStatus(`${installedName} installed successfully!`);
    updateProgress(100);
    await new Promise(r => setTimeout(r, 2000));
    if (!progressWindow.isDestroyed()) progressWindow.close();

    return {
      success: true,
      message: `${installedName} installed`,
      path: installedPath,
      name: installedName,
    };
  } catch (err) {
    console.error("[Proton] CachyOS download failed:", err);
    if (!progressWindow.isDestroyed()) {
      updateStatus(`Error: ${err.message}`);
      await new Promise(r => setTimeout(r, 3000));
      if (!progressWindow.isDestroyed()) progressWindow.close();
    }
    return { success: false, message: err.message };
  } finally {
    if (tempPath) await fs.remove(tempPath).catch(() => {});
  }
}

// Proton GE Download
/**
 * Fetch info about the latest Proton-GE release.
 * Checks if an update is available by comparing with installed versions.
 * Returns: { name, size, downloadUrl, asset } or error
 */

async function getProtonGEInfo() {
  try {
    const releaseRes = await fetch(
      "https://api.github.com/repos/GloriousEggroll/proton-ge-custom/releases/latest",
      { headers: { "User-Agent": "Ascendara-Launcher" } }
    );

    if (!releaseRes.ok) {
      throw new Error(`GitHub API returned ${releaseRes.status}`);
    }

    const release = await releaseRes.json();
    const tagName = release.tag_name;

    // GE-Proton releases from 11-4 onward ship both -aarch64.tar.gz and
    // -x86_64.tar.gz. Older releases shipped a single tar.gz with no arch
    // suffix (x86_64 only). Picks the asset that matches the host arch.
    const archSuffix = process.arch === "arm64" ? "aarch64" : "x86_64";

    let tarAsset = release.assets.find(
      a =>
        a.name.endsWith(".tar.gz") &&
        !a.name.includes("sha512sum") &&
        a.name.includes(archSuffix)
    );

    // Fallback: older releases without an arch suffix (x86_64 only).
    if (!tarAsset && process.arch !== "arm64") {
      tarAsset = release.assets.find(
        a =>
          a.name.endsWith(".tar.gz") &&
          !a.name.includes("sha512sum") &&
          !a.name.includes("aarch64")
      );
    }

    if (!tarAsset) {
      throw new Error(`No ${archSuffix} tar.gz asset found in the latest release`);
    }

    const extractedDirName = tarAsset.name.replace(/\.tar\.gz$/, "");
    const targetDir = path.join(linuxRunnersDir, extractedDirName);
    const alreadyInstalled = fs.existsSync(path.join(targetDir, "proton"));

    // Check if ANY Proton-GE is installed (for update detection)
    let installedGEVersions = [];
    if (fs.existsSync(linuxRunnersDir)) {
      try {
        const dirs = await fs.readdir(linuxRunnersDir, { withFileTypes: true });
        for (const d of dirs) {
          if (d.isDirectory() && d.name.toLowerCase().includes("ge-proton")) {
            if (fs.existsSync(path.join(linuxRunnersDir, d.name, "proton"))) {
              installedGEVersions.push(d.name);
            }
          }
        }
      } catch (e) {}
    }

    const hasOlderVersion = installedGEVersions.length > 0 && !alreadyInstalled;

    return {
      success: true,
      name: tagName,
      fileName: tarAsset.name,
      size: tarAsset.size,
      sizeFormatted: `${(tarAsset.size / (1024 * 1024)).toFixed(0)} MB`,
      downloadUrl: tarAsset.browser_download_url,
      alreadyInstalled,
      installPath: targetDir,
      // Update info
      updateAvailable: hasOlderVersion,
      installedVersions: installedGEVersions,
      latestVersion: tagName,
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * Remove old Proton-GE versions after a successful update.
 * Keeps only the specified version.
 */
async function removeOldProtonGE(keepVersion) {
  if (!fs.existsSync(linuxRunnersDir)) return [];

  const removed = [];
  try {
    const dirs = await fs.readdir(linuxRunnersDir, { withFileTypes: true });
    for (const d of dirs) {
      if (
        d.isDirectory() &&
        d.name.toLowerCase().includes("ge-proton") &&
        d.name !== keepVersion
      ) {
        const fullPath = path.join(linuxRunnersDir, d.name);
        await fs.remove(fullPath);
        removed.push(d.name);
        console.log(`[Proton] Removed old version: ${d.name}`);
      }
    }
  } catch (err) {
    console.error("[Proton] Error removing old versions:", err);
  }
  return removed;
}

/**
 * Download and install Proton-GE from GitHub releases.
 * Shows progress in a dedicated window.
 * Call getProtonGEInfo() first to show confirmation to user.
 */
async function downloadProtonGE(parentWindow) {
  if (!isLinux) {
    return { success: false, message: "Only available on Linux" };
  }

  // Create progress window
  const progressWindow = new BrowserWindow({
    width: 520,
    height: 280,
    parent: parentWindow || undefined,
    modal: !!parentWindow,
    frame: false,
    transparent: true,
    resizable: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });

  await progressWindow.loadURL(
    "data:text/html;charset=utf-8," +
      encodeURIComponent(`<!DOCTYPE html><html><head><style>
        * { margin: 0; box-sizing: border-box; }
        body {
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
          background: rgba(24, 24, 27, 0.97);
          color: #e4e4e7;
          padding: 32px;
          height: 100vh;
          display: flex; flex-direction: column;
          align-items: center; justify-content: center;
          gap: 16px; border-radius: 12px;
          border: 1px solid rgba(255,255,255,0.1);
        }
        .spinner { width: 36px; height: 36px; border: 3px solid rgba(255,255,255,0.1); border-top: 3px solid #8b5cf6; border-radius: 50%; animation: spin 0.8s linear infinite; }
        @keyframes spin { to { transform: rotate(360deg); } }
        h3 { font-size: 16px; font-weight: 600; }
        .status { font-size: 13px; color: #a1a1aa; text-align: center; min-height: 20px; }
        .progress-wrap { width: 100%; max-width: 400px; }
        .progress-bar { height: 6px; background: rgba(255,255,255,0.08); border-radius: 3px; overflow: hidden; }
        .progress { height: 100%; background: linear-gradient(90deg, #8b5cf6, #6d28d9); border-radius: 3px; transition: width 0.3s ease; width: 0%; }
        .percent { font-size: 12px; color: #71717a; text-align: right; margin-top: 4px; }
      </style></head><body>
        <div class="spinner"></div>
        <h3>Downloading Proton-GE</h3>
        <div class="status">Fetching latest release...</div>
        <div class="progress-wrap">
          <div class="progress-bar"><div class="progress" id="prog"></div></div>
          <div class="percent" id="pct"></div>
        </div>
      </body></html>`)
  );

  const updateStatus = msg =>
    !progressWindow.isDestroyed() &&
    progressWindow.webContents
      .executeJavaScript(
        `document.querySelector('.status').textContent=${JSON.stringify(msg)};`
      )
      .catch(() => {});
  const updateProgress = pct =>
    !progressWindow.isDestroyed() &&
    progressWindow.webContents
      .executeJavaScript(
        `document.getElementById('prog').style.width='${pct}%';document.getElementById('pct').textContent='${Math.round(pct)}%';`
      )
      .catch(() => {});
  const updateDownloadUI = (pct, msg) =>
    !progressWindow.isDestroyed() &&
    progressWindow.webContents
      .executeJavaScript(
        `document.getElementById('prog').style.width='${pct}%';document.getElementById('pct').textContent='${Math.round(pct)}%';document.querySelector('.status').textContent=${JSON.stringify(msg)};`
      )
      .catch(() => {});

  let tempPath = null;
  try {
    // 1. Get release info
    updateStatus("Fetching latest Proton-GE release...");
    updateProgress(5);

    const info = await getProtonGEInfo();
    if (!info.success) throw new Error(info.error);

    if (info.alreadyInstalled) {
      updateStatus(`${info.name} is already installed!`);
      updateProgress(100);
      await new Promise(r => setTimeout(r, 2000));
      if (!progressWindow.isDestroyed()) progressWindow.close();
      return {
        success: true,
        message: "Already installed",
        path: info.installPath,
        name: info.name,
      };
    }

    // 2. Download (streamed directly to disk with throttled IPC updates)
    updateStatus(`Downloading ${info.fileName} (${info.sizeFormatted})...`);
    updateProgress(10);

    tempPath = path.join(
      os.tmpdir(),
      `${info.fileName}.${process.pid}.${Date.now()}.tmp`
    );

    const downloadRes = await fetch(info.downloadUrl);
    if (!downloadRes.ok) throw new Error(`Download failed: ${downloadRes.status}`);

    await streamResponseToFile(downloadRes, tempPath, {
      fallbackTotalSize: info.size,
      onProgress: ({ downloaded, totalSize, ratio }) => {
        const pct = 10 + ratio * 60;
        updateDownloadUI(pct, formatDownloadStatus(downloaded, totalSize));
      },
    });

    // 3. Extract
    updateStatus("Extracting (this may take a moment)...");
    updateProgress(75);

    fs.ensureDirSync(linuxRunnersDir);

    await new Promise((resolve, reject) => {
      const proc = execFile(
        "tar",
        ["-xzf", tempPath, "-C", linuxRunnersDir],
        { maxBuffer: 10 * 1024 * 1024 },
        err => {
          if (err) reject(err);
          else resolve();
        }
      );
      proc.stderr.on("data", data => {
        updateStatus(`Extracting: ${data.toString().trim().substring(0, 60)}`);
      });
    });

    updateProgress(95);

    // 4. Cleanup
    await fs.remove(tempPath);

    // 5. Verify
    let installedPath = info.installPath;
    let installedName = path.basename(info.installPath);

    if (!fs.existsSync(path.join(installedPath, "proton"))) {
      const extractedDirs = await fs.readdir(linuxRunnersDir, { withFileTypes: true });
      const found = extractedDirs.find(
        d => d.isDirectory() && d.name.toLowerCase().includes("ge-proton")
      );
      if (found && fs.existsSync(path.join(linuxRunnersDir, found.name, "proton"))) {
        installedPath = path.join(linuxRunnersDir, found.name);
        installedName = found.name;
      } else {
        throw new Error("Extraction succeeded but proton script not found");
      }
    }

    // 6. Auto-select this runner if current setting is "auto"
    const settingsManager = getSettingsManager();
    const currentSettings = settingsManager.getSettings();
    if (!currentSettings.linuxRunner || currentSettings.linuxRunner === "auto") {
      settingsManager.updateSetting("linuxRunner", installedPath);
      console.log(`[Proton] Auto-selected ${installedName} as default runner`);
    }

    // 7. If the current runner was an old GE version, update it
    if (currentSettings.linuxRunner && currentSettings.linuxRunner !== "auto") {
      const currentRunnerName = path.basename(currentSettings.linuxRunner);
      if (
        currentRunnerName.toLowerCase().includes("ge-proton") &&
        currentRunnerName !== installedName
      ) {
        settingsManager.updateSetting("linuxRunner", installedPath);
        console.log(
          `[Proton] Updated runner from ${currentRunnerName} to ${installedName}`
        );
      }
    }

    // 8. Remove old Proton-GE versions
    const removedVersions = await removeOldProtonGE(installedName);
    if (removedVersions.length > 0) {
      console.log(`[Proton] Cleaned up old versions: ${removedVersions.join(", ")}`);
    }
    updateStatus(`${installedName} installed successfully!`);
    updateProgress(100);
    await new Promise(r => setTimeout(r, 2000));
    if (!progressWindow.isDestroyed()) progressWindow.close();

    return {
      success: true,
      message: `${installedName} installed`,
      path: installedPath,
      name: installedName,
    };
  } catch (err) {
    console.error("[Proton] Download failed:", err);
    if (!progressWindow.isDestroyed()) {
      updateStatus(`Error: ${err.message}`);
      await new Promise(r => setTimeout(r, 3000));
      if (!progressWindow.isDestroyed()) progressWindow.close();
    }
    return { success: false, message: err.message };
  } finally {
    if (tempPath) await fs.remove(tempPath).catch(() => {});
  }
}

// Prefix Management

/**
 * Get the compat data path for a game (creates dir if needed)
 */
function getCompatDataPath(gameName) {
  const slug = sanitizeGameSlug(gameName);
  const compatPath = path.join(linuxCompatDataDir, slug);
  fs.ensureDirSync(compatPath);
  return compatPath;
}

/**
 * Delete a game's prefix (the pfx directory inside compat data)
 */
async function deleteGamePrefix(gameName) {
  const slug = sanitizeGameSlug(gameName);
  const compatPath = path.join(linuxCompatDataDir, slug);

  if (!fs.existsSync(compatPath)) {
    return { success: true, message: "No prefix to delete" };
  }

  try {
    await fs.remove(compatPath);
    // Recreate the empty compat dir (Proton will recreate pfx on next launch)
    fs.ensureDirSync(compatPath);
    return { success: true, message: "Prefix deleted successfully" };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

/**
 * Carry a game's prefix over to a new name so saves inside it survive a rename
 */
async function renameGamePrefix(oldName, newName) {
  const from = path.join(linuxCompatDataDir, sanitizeGameSlug(oldName));
  const to = path.join(linuxCompatDataDir, sanitizeGameSlug(newName));
  if (from === to || !fs.existsSync(from) || fs.existsSync(to)) return;
  await fs.move(from, to);
}

/**
 * Get the size of a game's prefix directory
 */
async function getPrefixSize(gameName) {
  const slug = sanitizeGameSlug(gameName);
  const compatPath = path.join(linuxCompatDataDir, slug);

  if (!fs.existsSync(compatPath)) return 0;

  const { getDirectorySize } = require("../system/system");
  return await getDirectorySize(compatPath);
}

// Runner Resolution

/**
 * Resolve which runner to use for a game.
 * Priority:
 *   1. Per-game override (from game JSON)
 *   2. Global setting
 *   3. Auto-detect (first available Proton, then Wine)
 *
 * Returns: { type: 'proton'|'wine', path: string, name: string } or null
 */
async function resolveRunner(gameOverride) {
  const settingsManager = getSettingsManager();
  const settings = settingsManager.getSettings();

  // 1. Per-game override
  if (gameOverride && gameOverride !== "auto") {
    if (fs.existsSync(path.join(gameOverride, "proton"))) {
      return { type: "proton", path: gameOverride, name: path.basename(gameOverride) };
    }
    // Could be a Wine binary path
    if (fs.existsSync(gameOverride)) {
      return { type: "wine", path: gameOverride, name: "Custom Wine" };
    }
  }

  // 2. Global setting
  const globalRunner = settings.linuxRunner || "auto";

  if (globalRunner !== "auto") {
    if (fs.existsSync(path.join(globalRunner, "proton"))) {
      return { type: "proton", path: globalRunner, name: path.basename(globalRunner) };
    }
    if (fs.existsSync(globalRunner)) {
      return { type: "wine", path: globalRunner, name: "Custom Wine" };
    }
  }

  // 3. Auto-detect
  const protons = await detectInstalledProtons();
  if (protons.length > 0) {
    return { type: "proton", path: protons[0].path, name: protons[0].name };
  }

  const wine = await detectSystemWine();
  if (wine) {
    return { type: "wine", path: wine.path, name: wine.name };
  }

  return null;
}

/**
 * Build the launch command and environment for a Windows game on Linux.
 *
 * Returns: { cmd: string[], env: object, runner: object } or null
 */
async function buildLaunchConfig(
  gameName,
  exePath,
  gameRunnerOverride,
  umuId,
  store,
  onlineFix = null,
  modOverrides = ""
) {
  const compatDataPath = getCompatDataPath(gameName);
  const winePrefix = path.join(compatDataPath, "pfx");
  fs.ensureDirSync(winePrefix);

  // UMU Mode (prioritized if umu-run is installed, unless OnlineFix forces Proton direct)
  // Proton Direct is triggered whenever the user (or the parser) has set
  // useProtonDirect to true. This works even when detection failed, so the
  // user can manually force Proton Direct for a game the parser missed.
  const forceProtonDirect = !!onlineFix?.useProtonDirect;
  const umuBin = getUmuBin();
  if (umuBin && !forceProtonDirect) {
    const runner = await resolveRunner(gameRunnerOverride);

    const env = {
      WINEPREFIX: winePrefix,
      GAMEID: umuId || "umu-default",
      STEAM_COMPAT_DATA_PATH: compatDataPath,
    };

    // PROTONPATH only if we have an explicit runner
    // otherwise, umu-run will automatically use UMU-Proton.
    if (runner && runner.type === "proton") {
      env.PROTONPATH = runner.path;
    }

    // STORE (optional) (egs, gog, steam, humble, itchio, none...)
    if (store && store !== "none") {
      env.STORE = store;
    }

    // Online-Fix with Proton Direct turned off: still apply the fix through UMU
    const overrides = mergeDllOverrides(
      onlineFix?.detected ? onlineFix.overrides : "",
      modOverrides
    );
    if (overrides) env.WINEDLLOVERRIDES = overrides;
    if (onlineFix?.detected) {
      if (onlineFix.fakeAppId) {
        env.SteamAppId = String(onlineFix.fakeAppId);
        env.SteamGameId = String(onlineFix.fakeAppId);
        env.UMU_USE_STEAM = "1";
      }
    }

    return {
      cmd: [umuBin, exePath],
      env,
      runner: runner || { name: "UMU-Proton (auto)", type: "proton" },
      compatDataPath,
      mode: "umu",
    };
  }

  // Fallback : umu-run not installed
  const runner = await resolveRunner(gameRunnerOverride);
  if (!runner) {
    return {
      error: "No compatible runner found. Please install UMU-Launcher or Proton-GE.",
    };
  }

  if (runner.type === "proton") {
    const protonEnv = {
      STEAM_COMPAT_DATA_PATH: compatDataPath,
      STEAM_COMPAT_CLIENT_INSTALL_PATH: findSteamInstallPath(),
    };
    // Overrides apply to manually forced profiles too; the fake AppID only
    // comes from a detected fix
    const overrides = mergeDllOverrides(onlineFix?.overrides, modOverrides);
    if (overrides) protonEnv.WINEDLLOVERRIDES = overrides;
    if (onlineFix?.detected && onlineFix.fakeAppId) {
      protonEnv.SteamAppId = String(onlineFix.fakeAppId);
      protonEnv.SteamGameId = String(onlineFix.fakeAppId);
    }
    return {
      cmd: [path.join(runner.path, "proton"), "run", exePath],
      env: protonEnv,
      runner,
      compatDataPath,
      mode: "proton-direct",
    };
  }

  if (runner.type === "wine") {
    return {
      cmd: [runner.path, exePath],
      env: {
        WINEPREFIX: winePrefix,
        WINEDLLOVERRIDES: mergeDllOverrides(
          "winemenubuilder.exe=d",
          onlineFix?.overrides,
          modOverrides
        ),
      },
      runner,
      compatDataPath,
      mode: "wine",
    };
  }

  return { error: "Unknown runner type" };
}

// IPC Handlers

function registerProtonHandlers() {
  if (!isLinux) return;

  ipcMain.handle("is-umu-installed", () => isUmuInstalled());

  ipcMain.handle("get-umu-proton-info", async () => {
    return await getUmuProtonInfo();
  });

  ipcMain.handle("download-umu-launcher", async event => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return await downloadUmuLauncher(win);
  });

  ipcMain.handle("download-umu-proton", async event => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return await downloadUmuProton(win);
  });

  // Ensure directories exist at startup
  ensureLinuxDirectories();

  // Get Proton-GE release info (for confirmation dialog)
  ipcMain.handle("get-proton-ge-info", async () => {
    return await getProtonGEInfo();
  });

  // Check for Proton-GE updates
  ipcMain.handle("check-proton-ge-update", async () => {
    return await getProtonGEInfo();
  });

  // Remove old Proton-GE versions manually
  ipcMain.handle("cleanup-old-proton-ge", async (_, keepVersion) => {
    const removed = await removeOldProtonGE(keepVersion);
    return { success: true, removed };
  });

  // Check for UMU-Proton updates
  ipcMain.handle("check-umu-proton-update", async () => {
    return await getUmuProtonInfo();
  });

  // Remove old UMU-Proton versions manually
  ipcMain.handle("cleanup-old-umu-proton", async (_, keepVersion) => {
    const removed = await removeOldUmuProton(keepVersion);
    return { success: true, removed };
  });

  // Set custom runner path (from file dialog)
  ipcMain.handle("select-custom-runner", async event => {
    const { dialog } = require("electron");
    const win = BrowserWindow.fromWebContents(event.sender);

    const result = await dialog.showOpenDialog(win, {
      title: "Select Proton or Wine executable",
      properties: ["openDirectory"],
      message: "Select the folder containing a Proton installation or a Wine binary",
    });

    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, canceled: true };
    }

    const selectedPath = result.filePaths[0];

    // Check if it's a Proton directory
    if (fs.existsSync(path.join(selectedPath, "proton"))) {
      return {
        success: true,
        type: "proton",
        path: selectedPath,
        name: path.basename(selectedPath),
      };
    }

    // Check if it's a directory containing a wine binary
    const wineBin = path.join(selectedPath, "bin", "wine");
    if (fs.existsSync(wineBin)) {
      return {
        success: true,
        type: "wine",
        path: wineBin,
        name: `Wine (${path.basename(selectedPath)})`,
      };
    }

    // Check if wine binary is directly in the folder
    const wineDirectBin = path.join(selectedPath, "wine");
    if (fs.existsSync(wineDirectBin)) {
      return {
        success: true,
        type: "wine",
        path: wineDirectBin,
        name: `Wine (${path.basename(selectedPath)})`,
      };
    }

    return {
      success: false,
      error:
        "No Proton or Wine installation found in the selected folder. Look for a folder containing a 'proton' script or a 'bin/wine' binary.",
    };
  });

  // Get all available runners

  // Detect Proton installations (replaces the one in system.js)
  ipcMain.handle("detect-proton", async () => {
    return await detectInstalledProtons();
  });

  // Download Proton-GE
  ipcMain.handle("download-proton-ge", async event => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return await downloadProtonGE(win);
  });

  // Delete game prefix
  ipcMain.handle("delete-game-prefix", async (_, gameName) => {
    return await deleteGamePrefix(gameName);
  });

  // Get prefix size
  ipcMain.handle("get-prefix-size", async (_, gameName) => {
    return await getPrefixSize(gameName);
  });

  // Get compat data path for a game
  ipcMain.handle("get-compat-data-path", async (_, gameName) => {
    return getCompatDataPath(gameName);
  });

  // Resolve which runner would be used
  ipcMain.handle("resolve-runner", async (_, gameOverride) => {
    return await resolveRunner(gameOverride);
  });

  // Set per-game runner override
  ipcMain.handle("set-game-runner", async (_, gameName, runnerPath) => {
    // This will be stored in the game's .ascendara.json
    // The actual modification is done in games.js when reading the game config
    return { success: true, runnerPath };
  });

  // Open prefix folder in file manager
  ipcMain.handle("open-prefix-folder", async (_, gameName) => {
    const compatPath = getCompatDataPath(gameName);
    const { shell } = require("electron");
    shell.openPath(compatPath);
  });

  ipcMain.handle("get-proton-cachyos-info", async () => getProtonCachyOSInfo());

  ipcMain.handle("check-proton-cachyos-update", async () => getProtonCachyOSInfo());

  ipcMain.handle("download-proton-cachyos", async event => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return await downloadProtonCachyOS(win);
  });

  ipcMain.handle("cleanup-old-proton-cachyos", async (_, keepVersion) => {
    const removed = await removeOldProtonCachyOS(keepVersion);
    return { success: true, removed };
  });
}

function registerRunnerHandlers() {
  ipcMain.handle("get-runners", () => getAllRunners());
}

// Exports

module.exports = {
  registerProtonHandlers,
  registerRunnerHandlers,
  ensureLinuxDirectories,
  detectInstalledProtons,
  detectSystemWine,
  getAllRunners,
  downloadProtonGE,
  getProtonGEInfo,
  streamResponseToFile,
  resolveRunner,
  buildLaunchConfig,
  getCompatDataPath,
  deleteGamePrefix,
  renameGamePrefix,
  getPrefixSize,
  sanitizeGameSlug,
  isWindowsExecutable,
  findSteamInstallPath,
  removeOldProtonGE,
  removeOldUmuProton,
  getProtonCachyOSInfo,
  downloadProtonCachyOS,
  removeOldProtonCachyOS,
};
