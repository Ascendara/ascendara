/**
 * VODKA Module
 * Runs Xbox Series titles (Grand Theft Auto VI) through VODKA
 * (https://github.com/skuza-oss/vodka, GPL-3.0-or-later), a Direct3D 12 Xbox
 * Series compatibility layer. On first launch the portable release is
 * downloaded into Ascendara's own folder, checked against the release's
 * SHA256SUMS.txt, and its runtimes (Direct3D 12 Agility SDK, DLSS, FSR, ...)
 * are fetched with VODKA's own script, which verifies every file it installs.
 * Newer releases are picked up before a launch, keeping the runtimes, mods
 * and settings beside vodka.exe. Shader caches live in %LOCALAPPDATA%\larp.
 */

const fs = require("fs-extra");
const path = require("path");
const crypto = require("crypto");
const { pipeline } = require("stream/promises");
const { execFile, spawn } = require("child_process");
const axios = require("axios");
const unzipper = require("unzipper");
const { app, ipcMain, shell } = require("electron");
const { isWindows } = require("../core/config");
const curatedGames = require("../library/curated-games.json");

const REPO = "skuza-oss/vodka";
const LATEST_RELEASE_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
// Used when GitHub's API can't be reached (rate limit, outage)
const FALLBACK_TAG = "v0.7.5";
const ZIP_ASSET = "vodka-win64.zip";
const SUMS_ASSET = "SHA256SUMS.txt";
const MARKER_FILE = "ascendara-vodka.json";
const UPDATE_CHECK_MS = 3 * 60 * 60 * 1000;
const RELEASE_TIMEOUT_MS = 8000;
const DOWNLOAD_TIMEOUT_MS = 60 * 1000;
const RUNTIME_TIMEOUT_MS = 10 * 60 * 1000;
// Direct3D 12 Agility SDK is required; the rest are optional features
const REQUIRED_RUNTIMES = ["D3D12"];
const OPTIONAL_RUNTIMES = ["DLSS", "Streamline", "FSR", "XeSS", "SDL3", "MFG"];
const CONSOLES = ["series-s", "series-x"];
const DEFAULT_CONSOLE = "series-s";

const VODKA_GAMES = curatedGames.filter(game => game.runtime === "vodka");
const VODKA_EXECUTABLES = new Set(
  VODKA_GAMES.flatMap(game => game.executables || []).map(name => name.toLowerCase())
);
const GAME_SEARCH_DEPTH = 4;

let setupPromise = null;

function installDir() {
  return path.join(app.getPath("userData"), "tools", "vodka");
}

const vodkaExe = () => path.join(installDir(), "vodka.exe");
const launcherExe = () => path.join(installDir(), "vodka-launcher.exe");
const markerPath = () => path.join(installDir(), MARKER_FILE);

function readMarker() {
  try {
    return fs.readJsonSync(markerPath());
  } catch {
    return {};
  }
}

async function writeMarker(changes) {
  const marker = { ...readMarker(), ...changes };
  await fs.outputJson(markerPath(), marker, { spaces: 2 });
  return marker;
}

/** True when this executable is a game VODKA runs. */
function isVodkaExecutable(executable) {
  return (
    typeof executable === "string" &&
    VODKA_EXECUTABLES.has(path.basename(executable).toLowerCase())
  );
}

/** True when a catalog game's info (its gameID) says it runs through VODKA. */
const isVodkaGame = gameInfo =>
  !!gameInfo?.gameID &&
  VODKA_GAMES.some(game => game.gameIDs.includes(String(gameInfo.gameID)));

/**
 * The game binary VODKA runs, inside an installed game's folder. Releases can
 * ship VODKA or other tools next to it, which the install may have picked.
 */
function findGameBinary(gameDirectory) {
  const walk = (dir, depth) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      if (entry.isFile() && VODKA_EXECUTABLES.has(entry.name.toLowerCase())) {
        return path.join(dir, entry.name);
      }
    }
    if (depth >= GAME_SEARCH_DEPTH) return null;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const found = walk(path.join(dir, entry.name), depth + 1);
      if (found) return found;
    }
    return null;
  };
  return gameDirectory ? walk(gameDirectory, 0) : null;
}

const isInstalled = () => fs.existsSync(vodkaExe()) && !!readMarker().version;

function getStatus() {
  const marker = readMarker();
  return {
    supported: isWindows,
    installed: isInstalled(),
    version: marker.version || null,
    runtimesReady: !!marker.runtimesFor && marker.runtimesFor === marker.version,
    console: CONSOLES.includes(marker.console) ? marker.console : DEFAULT_CONSOLE,
    autoUpdate: marker.autoUpdate !== false,
    checkedAt: marker.checkedAt || null,
    missingRuntimes: marker.missingRuntimes || [],
    launcherAvailable: fs.existsSync(launcherExe()),
    installDir: installDir(),
  };
}

// Release lookup

const versionParts = tag =>
  String(tag || "")
    .replace(/^v/i, "")
    .split(/[.-]/)
    .map(part => parseInt(part, 10) || 0);

function isNewer(tag, than) {
  const a = versionParts(tag);
  const b = versionParts(than);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return false;
}

const assetUrl = (tag, name) =>
  `https://github.com/${REPO}/releases/download/${tag}/${name}`;

/** The latest release's tag and asset URLs, or the pinned release when offline. */
async function latestRelease() {
  try {
    const { data } = await axios.get(LATEST_RELEASE_URL, {
      timeout: RELEASE_TIMEOUT_MS,
      headers: { Accept: "application/vnd.github+json", "User-Agent": "Ascendara" },
    });
    const find = name => data.assets?.find(asset => asset.name === name);
    const zip = find(ZIP_ASSET);
    const sums = find(SUMS_ASSET);
    if (data.tag_name && zip && sums) {
      return {
        tag: data.tag_name,
        zipUrl: zip.browser_download_url,
        sumsUrl: sums.browser_download_url,
        size: zip.size || 0,
      };
    }
  } catch (error) {
    console.warn("[VODKA] Release lookup failed:", error.message);
  }
  return null;
}

const fallbackRelease = () => ({
  tag: FALLBACK_TAG,
  zipUrl: assetUrl(FALLBACK_TAG, ZIP_ASSET),
  sumsUrl: assetUrl(FALLBACK_TAG, SUMS_ASSET),
  size: 0,
});

// Download and install

async function download(url, target, onProgress) {
  const response = await axios.get(url, {
    responseType: "stream",
    timeout: DOWNLOAD_TIMEOUT_MS,
    headers: { "User-Agent": "Ascendara" },
    maxRedirects: 10,
  });
  const totalBytes = Number(response.headers["content-length"]) || 0;
  const hash = crypto.createHash("sha256");
  let receivedBytes = 0;
  let lastReport = 0;
  response.data.on("data", chunk => {
    hash.update(chunk);
    receivedBytes += chunk.length;
    if (onProgress && Date.now() - lastReport > 250) {
      lastReport = Date.now();
      onProgress({ receivedBytes, totalBytes });
    }
  });
  await pipeline(response.data, fs.createWriteStream(target));
  return hash.digest("hex");
}

function expectedHash(sumsText, fileName) {
  for (const line of String(sumsText).split(/\r?\n/)) {
    const match = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
    if (match && match[2].trim() === fileName) return match[1].toLowerCase();
  }
  return null;
}

function resolveInside(root, entryPath) {
  const target = path.resolve(root, entryPath);
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return target;
}

async function extractZip(archive, destination) {
  const directory = await unzipper.Open.file(archive);
  for (const entry of directory.files) {
    const target = resolveInside(destination, entry.path);
    if (!target) throw new Error(`Archive entry points outside the folder: ${entry.path}`);
    if (entry.type === "Directory") {
      await fs.ensureDir(target);
      continue;
    }
    await fs.ensureDir(path.dirname(target));
    await pipeline(entry.stream(), fs.createWriteStream(target));
  }
}

/**
 * Download, verify and unpack a release over the install folder. Files the
 * release doesn't ship (runtimes, mods, settings, data) are left in place.
 */
async function installRelease(release, onProgress) {
  const dir = installDir();
  const staging = path.join(path.dirname(dir), `vodka-${process.pid}-${Date.now()}`);
  await fs.ensureDir(staging);
  try {
    onProgress({ stage: "download", message: `Downloading VODKA ${release.tag}` });
    const sumsPath = path.join(staging, SUMS_ASSET);
    await download(release.sumsUrl, sumsPath);
    const expected = expectedHash(await fs.readFile(sumsPath, "utf8"), ZIP_ASSET);
    if (!expected) throw new Error(`${SUMS_ASSET} has no checksum for ${ZIP_ASSET}`);

    const zipPath = path.join(staging, ZIP_ASSET);
    const actual = await download(release.zipUrl, zipPath, progress =>
      onProgress({
        stage: "download",
        message: `Downloading VODKA ${release.tag}`,
        ...progress,
        totalBytes: progress.totalBytes || release.size,
      })
    );
    if (actual !== expected) {
      throw new Error(
        `VODKA download failed verification (SHA-256 ${actual}, expected ${expected})`
      );
    }

    onProgress({ stage: "extract", message: `Installing VODKA ${release.tag}` });
    const unpacked = path.join(staging, "vodka");
    await extractZip(zipPath, unpacked);
    if (!fs.existsSync(path.join(unpacked, "vodka.exe"))) {
      throw new Error("The VODKA release has no vodka.exe");
    }
    await fs.ensureDir(dir);
    await fs.copy(unpacked, dir, { overwrite: true });
    return writeMarker({ version: release.tag, installedAt: new Date().toISOString() });
  } finally {
    await fs.remove(staging).catch(() => {});
  }
}

// Runtimes

function runRuntimeScript(component) {
  const script = path.join(installDir(), "scripts", "get-runtimes.ps1");
  if (!fs.existsSync(script)) {
    return Promise.reject(new Error("VODKA's runtime downloader is missing"));
  }
  const powershell = path.join(
    process.env.SystemRoot || "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe"
  );
  return new Promise((resolve, reject) => {
    execFile(
      powershell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        script,
        "-Destination",
        installDir(),
        "-Components",
        component,
      ],
      { windowsHide: true, timeout: RUNTIME_TIMEOUT_MS, cwd: installDir() },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr || stdout || error.message)
            .trim()
            .split(/\r?\n/)
            .pop();
          reject(new Error(`${component}: ${detail}`));
        } else {
          resolve();
        }
      }
    );
  });
}

async function installRuntimes(onProgress) {
  const failed = [];
  const all = [...REQUIRED_RUNTIMES, ...OPTIONAL_RUNTIMES];
  for (const [index, component] of all.entries()) {
    onProgress({
      stage: "runtimes",
      message: `Getting runtimes (${index + 1}/${all.length}): ${component}`,
    });
    try {
      await runRuntimeScript(component);
    } catch (error) {
      if (REQUIRED_RUNTIMES.includes(component)) throw error;
      console.warn("[VODKA] Optional runtime failed:", error.message);
      failed.push(component);
    }
  }
  const marker = readMarker();
  await writeMarker({ runtimesFor: marker.version, missingRuntimes: failed });
  return failed;
}

/**
 * Install VODKA if needed, update it when a newer release is out (checked at
 * most every few hours unless forced), and make sure its runtimes are present.
 */
async function setup({ onProgress = () => {}, forceUpdateCheck = false } = {}) {
  if (!isWindows) throw new Error("VODKA runs on Windows only");
  if (setupPromise) return setupPromise;
  setupPromise = (async () => {
    const marker = readMarker();
    const installed = isInstalled();
    const dueForCheck =
      forceUpdateCheck ||
      !installed ||
      (marker.autoUpdate !== false &&
        (!marker.checkedAt ||
          Date.now() - new Date(marker.checkedAt).getTime() > UPDATE_CHECK_MS));

    if (dueForCheck) {
      onProgress({ stage: "check", message: "Checking for VODKA updates" });
      const release = (await latestRelease()) || (installed ? null : fallbackRelease());
      if (release && (!installed || isNewer(release.tag, marker.version))) {
        try {
          await installRelease(release, onProgress);
        } catch (error) {
          // An update that fails keeps the working install
          if (!installed) throw error;
          console.warn("[VODKA] Update failed, keeping", marker.version, error.message);
        }
      }
      await writeMarker({ checkedAt: new Date().toISOString() });
    }

    if (!getStatus().runtimesReady) await installRuntimes(onProgress);
    onProgress({ stage: "done", message: "VODKA is ready" });
    return getStatus();
  })().finally(() => {
    setupPromise = null;
  });
  return setupPromise;
}

/** Environment VODKA reads to find the runtimes installed beside it. */
function launchEnv() {
  const dir = installDir();
  const env = {};
  const set = (name, relative) => {
    const target = path.join(dir, relative);
    if (fs.existsSync(target)) env[name] = target;
  };
  set("LARP_DLSS_PATH", "dlss");
  set("LARP_STREAMLINE_DIR", "streamline");
  set("LARP_FSR_PATH", "fsr");
  return env;
}

/**
 * Get VODKA ready and return what the game handler needs to start a game
 * through it, or { error } when it can't be set up.
 */
async function buildLaunchConfig(onProgress) {
  try {
    const status = await setup({ onProgress });
    return {
      binary: vodkaExe(),
      args: ["--execute", "--console", status.console],
      env: launchEnv(),
      version: status.version,
    };
  } catch (error) {
    return { error: `VODKA setup failed: ${error.message}` };
  }
}

async function setConsole(value) {
  if (!CONSOLES.includes(value)) throw new Error(`Unknown console preset: ${value}`);
  await writeMarker({ console: value });
  return getStatus();
}

async function setAutoUpdate(enabled) {
  await writeMarker({ autoUpdate: !!enabled });
  return getStatus();
}

/**
 * Delete Ascendara's copy of VODKA and its runtimes. Shader caches and saves
 * in %LOCALAPPDATA%\larp are VODKA's own and stay. The next launch reinstalls.
 */
async function uninstall() {
  if (setupPromise) throw new Error("VODKA is being set up");
  await fs.remove(installDir());
  return getStatus();
}

/** Open VODKA's own launcher for graphics, controls and mods. */
function openLauncher() {
  if (!fs.existsSync(launcherExe())) throw new Error("VODKA is not installed");
  const child = spawn(launcherExe(), [], {
    cwd: installDir(),
    detached: true,
    stdio: "ignore",
    env: { ...process.env, ...launchEnv() },
  });
  child.on("error", error => console.error("[VODKA] Launcher failed:", error));
  child.unref();
}

// IPC Handlers

function registerVodkaHandlers() {
  ipcMain.handle("vodka-get-status", () => getStatus());

  ipcMain.handle("vodka-setup", async (event, options = {}) => {
    try {
      const status = await setup({
        forceUpdateCheck: !!options.forceUpdateCheck,
        onProgress: progress =>
          !event.sender.isDestroyed() && event.sender.send("vodka-setup-progress", progress),
      });
      return { success: true, status };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("vodka-repair-runtimes", async event => {
    try {
      await writeMarker({ runtimesFor: null });
      const status = await setup({
        onProgress: progress =>
          !event.sender.isDestroyed() && event.sender.send("vodka-setup-progress", progress),
      });
      return { success: true, status };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("vodka-set-console", async (_, value) => {
    try {
      return { success: true, status: await setConsole(value) };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("vodka-set-auto-update", async (_, enabled) => {
    try {
      return { success: true, status: await setAutoUpdate(enabled) };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("vodka-uninstall", async () => {
    try {
      return { success: true, status: await uninstall() };
    } catch (error) {
      // vodka.exe still running keeps its files locked
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("vodka-open-launcher", () => {
    try {
      openLauncher();
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("vodka-open-folder", async () => {
    await fs.ensureDir(installDir());
    return shell.openPath(installDir());
  });
}

module.exports = {
  isVodkaExecutable,
  isVodkaGame,
  findGameBinary,
  getStatus,
  setup,
  buildLaunchConfig,
  registerVodkaHandlers,
};
