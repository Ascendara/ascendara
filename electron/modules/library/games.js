/**
 * Games Module
 * Handles game management, launching, and related operations
 */

const fs = require("fs-extra");
// Electron's patched fs treats .asar archives inside games as directories,
// which makes async fs.promises.rm fail with EBUSY on Windows; original-fs
// sees them as regular files.
let rawFs = fs;
try {
  rawFs = require("original-fs");
} catch {
  // Outside Electron there is no asar patching
}
const path = require("path");
const os = require("os");
const axios = require("axios");
const { spawn, execFile } = require("child_process");
const { promisify } = require("util");
const { app, ipcMain, shell, dialog, BrowserWindow } = require("electron");

const execFileAsync = promisify(execFile);
const STEAM_PROCESS_CHECK_TIMEOUT_MS = 3000;

async function isSteamProcessRunning() {
  try {
    if (isWindows) {
      const { stdout } = await execFileAsync(
        "tasklist",
        ["/FI", "IMAGENAME eq steam.exe", "/NH", "/FO", "CSV"],
        {
          encoding: "utf8",
          windowsHide: true,
          timeout: STEAM_PROCESS_CHECK_TIMEOUT_MS,
        }
      );
      return /"steam\.exe"/i.test(stdout);
    }
    const { stdout } = await execFileAsync("pgrep", ["-x", "steam"], {
      encoding: "utf8",
      timeout: STEAM_PROCESS_CHECK_TIMEOUT_MS,
    });
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
}
const { isDev, isWindows, isLinux, appDirectory } = require("../core/config");
const {
  sanitizeGameName,
  sanitizeText,
  getExtensionFromMimeType,
  shouldLogError,
} = require("../core/utils");
const { getSettingsManager } = require("../core/settings");
const {
  getGameDirectories,
  getSelectedGameDirectories,
  getManagedGameDirectory,
} = require("./gameDirectories");
const { setPlayingActivity, updateDiscordRPCToLibrary } = require("../app/discord-rpc");
const { isMatureGame } = require("../core/mature-content");
const { hideWindow, showWindow } = require("../app/window");

const { createGameExitMonitor } = require("./gameExitMonitor");
const { ensureInstallSize } = require("./installSize");
const { mergeSessions } = require("./sessionHistory");
const { recommendedExecutable, reportLaunchOutcome } = require("./launchExecutable");
const dllGuard = require("./dllGuard");

const steamgrid = require("./steamgrid");
const { resetOnboarding } = require("../core/onboarding");
const {
  parseOnlineFix,
  scanModLoaderOverrides,
  SCAN_VERSION: ONLINEFIX_SCAN_VERSION,
} = require("../compat/onlinefix-parser");

// Load proton module only on linux
const proton = isLinux ? require("../compat/proton") : null;
const highball = require("../compat/highball");
const { createMacShortcut } = require("./macShortcuts");
const linuxShortcuts = require("./linuxShortcuts");

const runGameProcesses = new Map();
// Games whose compatibility layer is still being prepared before launch
const preparingGames = new Set();

// Quote an argument for the game handler, which splits launch commands like a shell
const shellQuote = arg =>
  /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${String(arg).replace(/'/g, "'\\''")}'`;

const customGamesIndexCache = new Map();
const customGamesIndexPending = new Map();
const gameImagePathCache = new Map();
const GAME_IMAGE_PATH_CACHE_MAX = 2000;
const localIndexImgIdCache = new Map();
const localIndexImgIdPending = new Map();

function buildCustomGamesIndex(data) {
  const byGame = new Map();
  for (const entry of data?.games || []) {
    if (!entry || entry._isDeleted) continue;
    const list = byGame.get(entry.game);
    if (list) list.push(entry);
    else byGame.set(entry.game, [entry]);
  }
  return byGame;
}

function invalidateGameImageCache(gameName = null) {
  if (!gameName) {
    gameImagePathCache.clear();
    return;
  }
  for (const [key, entry] of gameImagePathCache) {
    if (entry.game === gameName) {
      gameImagePathCache.delete(key);
    }
  }
}

function clearArtworkCaches() {
  customGamesIndexCache.clear();
  customGamesIndexPending.clear();
  gameImagePathCache.clear();
  localIndexImgIdCache.clear();
  localIndexImgIdPending.clear();
}

function isPrimaryAssetPattern(type, pattern) {
  if (type === "grid") {
    return pattern === "grid.ascendara.jpg" || pattern === "grid.ascendara.png";
  }
  if (type === "hero") {
    return pattern === "hero.ascendara.jpg" || pattern === "hero.ascendara.png";
  }
  if (type === "logo") {
    return pattern === "logo.ascendara.png" || pattern === "logo.ascendara.jpg";
  }
  return pattern === "header.ascendara.jpg" || pattern === "header.ascendara.png";
}

function cacheResolvedImagePath(cacheKey, filePath, game) {
  if (gameImagePathCache.has(cacheKey)) {
    gameImagePathCache.delete(cacheKey);
  } else if (gameImagePathCache.size >= GAME_IMAGE_PATH_CACHE_MAX) {
    const oldestKey = gameImagePathCache.keys().next().value;
    if (oldestKey !== undefined) gameImagePathCache.delete(oldestKey);
  }
  gameImagePathCache.set(cacheKey, { filePath, game });
}

function getCustomGamesIndexSync(directory) {
  const gamesJsonPath = path.join(directory, "games.json");
  try {
    const stat = fs.statSync(gamesJsonPath);
    const cached = customGamesIndexCache.get(gamesJsonPath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.byGame;
    }
    const data = JSON.parse(fs.readFileSync(gamesJsonPath, "utf8"));
    const byGame = buildCustomGamesIndex(data);
    if (cached) gameImagePathCache.clear();
    customGamesIndexCache.set(gamesJsonPath, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      byGame,
    });
    return byGame;
  } catch (error) {
    if (error.code === "ENOENT") {
      if (customGamesIndexCache.delete(gamesJsonPath)) {
        gameImagePathCache.clear();
      }
      return null;
    }
    console.warn("Could not read custom game metadata:", error.message);
    return null;
  }
}

async function getCustomGamesIndexAsync(directory) {
  const gamesJsonPath = path.join(directory, "games.json");
  try {
    const stat = await fs.promises.stat(gamesJsonPath);
    const cached = customGamesIndexCache.get(gamesJsonPath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.byGame;
    }
    const loadKey = `${gamesJsonPath}:${stat.mtimeMs}:${stat.size}`;
    let pending = customGamesIndexPending.get(loadKey);
    if (!pending) {
      pending = (async () => {
        const raw = await fs.promises.readFile(gamesJsonPath, "utf8");
        const data = JSON.parse(raw);
        const byGame = buildCustomGamesIndex(data);
        if (customGamesIndexCache.has(gamesJsonPath)) {
          gameImagePathCache.clear();
        }
        customGamesIndexCache.set(gamesJsonPath, {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          byGame,
        });
        return byGame;
      })().finally(() => {
        customGamesIndexPending.delete(loadKey);
      });
      customGamesIndexPending.set(loadKey, pending);
    }
    return await pending;
  } catch (error) {
    if (error.code === "ENOENT") {
      if (customGamesIndexCache.delete(gamesJsonPath)) {
        gameImagePathCache.clear();
      }
      return null;
    }
    console.warn("Could not read custom game metadata:", error.message);
    return null;
  }
}

async function pathExistsAsync(filePath) {
  try {
    await fs.promises.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function tryReadFile(filePath) {
  try {
    return await fs.promises.readFile(filePath);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR" || error.code === "EISDIR") {
      return null;
    }
    throw error;
  }
}

async function getLocalIndexImgIdLookupAsync(localIndexDir) {
  const gamesJsonPath = path.join(localIndexDir, "ascendara_games.json");
  let stat;
  try {
    stat = await fs.promises.stat(gamesJsonPath);
  } catch (error) {
    if (error.code === "ENOENT") {
      localIndexImgIdCache.delete(gamesJsonPath);
      return null;
    }
    throw error;
  }

  const cached = localIndexImgIdCache.get(gamesJsonPath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached;
  }

  const loadKey = `${gamesJsonPath}:${stat.mtimeMs}:${stat.size}`;
  let pending = localIndexImgIdPending.get(loadKey);
  if (!pending) {
    pending = (async () => {
      const raw = await fs.promises.readFile(gamesJsonPath, "utf8");
      const gamesData = JSON.parse(raw);
      const games = Array.isArray(gamesData) ? gamesData : gamesData.games || [];
      const byGameId = new Map();
      const byLowerName = new Map();
      for (const g of games) {
        if (!g?.imgID) continue;
        if (g.gameID && !byGameId.has(g.gameID)) {
          byGameId.set(g.gameID, g.imgID);
        }
        const lowerName = (g.game || g.name || "").toLowerCase();
        if (lowerName && !byLowerName.has(lowerName)) {
          byLowerName.set(lowerName, g.imgID);
        }
      }
      const entry = {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        byGameId,
        byLowerName,
      };
      localIndexImgIdCache.clear();
      localIndexImgIdCache.set(gamesJsonPath, entry);
      return entry;
    })().finally(() => {
      localIndexImgIdPending.delete(loadKey);
    });
    localIndexImgIdPending.set(loadKey, pending);
  }
  return await pending;
}

function findCustomGame(game, settings, selectedExecutable = null) {
  for (const directory of [
    settings.downloadDirectory,
    ...(settings.additionalDirectories || []),
  ].filter(Boolean)) {
    const byGame = getCustomGamesIndexSync(directory);
    const matches = byGame?.get(game);
    if (!matches) continue;
    const gameInfo = selectedExecutable
      ? matches.find(entry => entry.executable === selectedExecutable)
      : matches[0];
    if (gameInfo) return gameInfo;
  }
  return null;
}

async function findCustomGameAsync(game, settings, selectedExecutable = null) {
  for (const directory of [
    settings.downloadDirectory,
    ...(settings.additionalDirectories || []),
  ].filter(Boolean)) {
    const byGame = await getCustomGamesIndexAsync(directory);
    const matches = byGame?.get(game);
    if (!matches) continue;
    const gameInfo = selectedExecutable
      ? matches.find(entry => entry.executable === selectedExecutable)
      : matches[0];
    if (gameInfo) return gameInfo;
  }
  return null;
}

function getCustomGameDirectory(gameInfo, settings) {
  if (!gameInfo) return null;
  if (gameInfo.assetDirectory || gameInfo.launcher) {
    if (
      typeof gameInfo.assetDirectory !== "string" ||
      !path.isAbsolute(gameInfo.assetDirectory)
    )
      return null;
    const assetDirectory = path.resolve(gameInfo.assetDirectory);
    for (const directory of [
      settings.downloadDirectory,
      ...(settings.additionalDirectories || []),
    ].filter(Boolean)) {
      const root = path.resolve(directory);
      const importedRoot = path.join(root, "games", "imported");
      const relative = path.relative(importedRoot, assetDirectory);
      if (!/^[a-zA-Z0-9_-]+$/.test(relative)) continue;
      try {
        for (const candidate of [
          path.join(root, "games"),
          importedRoot,
          assetDirectory,
        ]) {
          if (fs.existsSync(candidate)) {
            const stats = fs.lstatSync(candidate);
            if (stats.isSymbolicLink() || !stats.isDirectory()) return null;
          }
        }
        return assetDirectory;
      } catch (error) {
        return null;
      }
    }
    return null;
  }
  return typeof gameInfo.executable === "string" && gameInfo.executable
    ? path.dirname(gameInfo.executable)
    : null;
}

async function getCustomGameDirectoryAsync(gameInfo, settings) {
  if (!gameInfo) return null;
  if (gameInfo.assetDirectory || gameInfo.launcher) {
    if (
      typeof gameInfo.assetDirectory !== "string" ||
      !path.isAbsolute(gameInfo.assetDirectory)
    )
      return null;
    const assetDirectory = path.resolve(gameInfo.assetDirectory);
    for (const directory of [
      settings.downloadDirectory,
      ...(settings.additionalDirectories || []),
    ].filter(Boolean)) {
      const root = path.resolve(directory);
      const importedRoot = path.join(root, "games", "imported");
      const relative = path.relative(importedRoot, assetDirectory);
      if (!/^[a-zA-Z0-9_-]+$/.test(relative)) continue;
      try {
        for (const candidate of [
          path.join(root, "games"),
          importedRoot,
          assetDirectory,
        ]) {
          try {
            const stats = await fs.promises.lstat(candidate);
            if (stats.isSymbolicLink() || !stats.isDirectory()) return null;
          } catch (error) {
            if (error.code !== "ENOENT") return null;
          }
        }
        return assetDirectory;
      } catch (error) {
        return null;
      }
    }
    return null;
  }
  return typeof gameInfo.executable === "string" && gameInfo.executable
    ? path.dirname(gameInfo.executable)
    : null;
}

// Where a game's artwork (grid, hero, logo) lives: the custom game's folder,
// otherwise its install folder in one of the library directories
function findGameAssetDirectory(gameName, settings) {
  const gameInfo = findCustomGame(gameName, settings);
  const customDir = getCustomGameDirectory(gameInfo, settings);
  if (customDir) return { dir: customDir };
  if (gameInfo?.launcher || gameInfo?.assetDirectory) {
    return { dir: null, error: "Invalid imported asset directory" };
  }
  for (const dir of [
    settings.downloadDirectory,
    ...(settings.additionalDirectories || []),
  ].filter(Boolean)) {
    const stdDir = path.join(dir, sanitizeGameName(gameName));
    if (fs.existsSync(stdDir)) return { dir: stdDir };
  }
  return { dir: null, error: "Game directory not found" };
}

/**
 * Validate game executable
 */
async function validateGameExecutable(gameData) {
  if (!gameData || !gameData.executable) {
    throw new Error("Game executable not found");
  }

  if (!fs.existsSync(gameData.executable)) {
    throw new Error("Game executable file does not exist");
  }

  const stats = await fs.promises.stat(gameData.executable);
  const isMacApp =
    process.platform === "darwin" &&
    stats.isDirectory() &&
    gameData.executable.toLowerCase().endsWith(".app") &&
    fs.existsSync(path.join(gameData.executable, "Contents", "Info.plist"));
  if (!stats.isFile() && !isMacApp) {
    throw new Error("Game executable path is not a file");
  }
}

/**
 * Create a .lnk shortcut for the game in the given directory
 */
async function createShortcutInDirectory(game, shortcutDir) {
  const shortcutPath = path.join(shortcutDir, `${game.game || game.name}.lnk`);

  const exePath = game.executable;
  const isCustom = !!game.custom;

  if (!exePath || !fs.existsSync(exePath)) {
    throw new Error(`Game executable not found: ${exePath}`);
  }

  const handlerPath = path.join(appDirectory, "/resources/AscendaraGameHandler.exe");

  if (!fs.existsSync(handlerPath)) {
    throw new Error(`Game handler not found at: ${handlerPath}`);
  }

  fs.ensureDirSync(shortcutDir);

  // Values are passed as -File arguments, which PowerShell binds as literal
  // strings, so nothing from the game name or path is ever parsed as code.
  const psScript = `
    param($ShortcutPath, $TargetPath, $ExePath, $IsCustom, $WorkingDirectory, $SetIcon)
    $WScriptShell = New-Object -ComObject WScript.Shell
    $Shortcut = $WScriptShell.CreateShortcut($ShortcutPath)
    $Shortcut.TargetPath = $TargetPath
    $Shortcut.Arguments = '"' + $ExePath + '" ' + $IsCustom + ' "--shortcut"'
    $Shortcut.WorkingDirectory = $WorkingDirectory
    if ($SetIcon -eq '1') { $Shortcut.IconLocation = $ExePath + ',0' }
    $Shortcut.Save()
  `;

  const psPath = path.join(os.tmpdir(), `createShortcut-${Date.now()}.ps1`);
  fs.writeFileSync(psPath, psScript);

  await new Promise((resolve, reject) => {
    const process = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        psPath,
        "-ShortcutPath",
        shortcutPath,
        "-TargetPath",
        handlerPath,
        "-ExePath",
        exePath,
        "-IsCustom",
        isCustom ? "1" : "0",
        "-WorkingDirectory",
        path.dirname(handlerPath),
        "-SetIcon",
        /\.(bat|cmd)$/i.test(exePath) ? "0" : "1",
      ],
      {
        windowsHide: true,
      }
    );

    process.on("error", reject);
    process.on("exit", code => {
      fs.unlinkSync(psPath);
      if (code === 0) resolve();
      else reject(new Error(`Process exited with code ${code}`));
    });
  });
}

/**
 * The folder of an installed (not custom) game in one of the download directories
 */
function findInstalledGameDirectory(game, settings) {
  return (
    getGameDirectories(settings)
      .map(directory => path.join(directory, game))
      .find(directory => fs.existsSync(path.join(directory, `${game}.ascendara.json`))) ||
    null
  );
}

/**
 * On macOS a shortcut is a small app that starts the game through Ascendara:
 * on the Desktop, or in ~/Applications/Ascendara for Launchpad
 */
async function createMacGameShortcut(game, targetDirectory) {
  try {
    const name = game.game || game.name;
    await createMacShortcut(
      {
        game: name,
        directory: game.custom
          ? null
          : findInstalledGameDirectory(name, getSettingsManager().getSettings()),
      },
      targetDirectory
    );
    return true;
  } catch (error) {
    console.error("Error creating macOS shortcut:", error);
    return false;
  }
}

/**
 * On Linux a shortcut is a .desktop entry that starts the game through
 * Ascendara: on the desktop, or in the applications menu
 */
async function createLinuxGameShortcut(game, targetDirectory) {
  try {
    const name = game.game || game.name;
    const { launchTarget } = require("./steamShortcuts");
    await linuxShortcuts.createLinuxShortcut(
      {
        game: name,
        directory: game.custom
          ? null
          : findInstalledGameDirectory(name, getSettingsManager().getSettings()),
      },
      targetDirectory,
      launchTarget()
    );
    return true;
  } catch (error) {
    console.error("Error creating Linux shortcut:", error);
    return false;
  }
}

/**
 * Create game shortcut on desktop
 */
async function createGameShortcut(game) {
  try {
    console.log("Creating desktop shortcut for game:", game);
    await createShortcutInDirectory(game, path.join(os.homedir(), "Desktop"));
    return true;
  } catch (error) {
    console.error("Error creating shortcut:", error);
    return false;
  }
}

/**
 * Create a shortcut for the game in the current user's Start Menu
 */
async function createStartMenuShortcut(game) {
  try {
    console.log("Creating start menu shortcut for game:", game);
    await createShortcutInDirectory(game, getStartMenuProgramsDirectory());
    return true;
  } catch (error) {
    console.error("Error creating start menu shortcut:", error);
    return false;
  }
}

/**
 * Resolve the current user's Start Menu Programs directory
 */
function getStartMenuProgramsDirectory() {
  return (
    (process.env.APPDATA &&
      path.join(process.env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs")) ||
    path.join(
      os.homedir(),
      "AppData",
      "Roaming",
      "Microsoft",
      "Windows",
      "Start Menu",
      "Programs"
    )
  );
}

/**
 * Delete the desktop shortcut created by Ascendara for a game, if it exists
 */
function deleteGameShortcut(gameName) {
  try {
    if (!gameName) return false;
    if (isLinux) {
      return linuxShortcuts.deleteLinuxShortcut(
        gameName,
        linuxShortcuts.desktopDirectory()
      );
    }
    const shortcutPath = path.join(os.homedir(), "Desktop", `${gameName}.lnk`);
    if (fs.existsSync(shortcutPath)) {
      fs.unlinkSync(shortcutPath);
      console.log(`Deleted shortcut for game: ${gameName}`);
      return true;
    }
    return false;
  } catch (error) {
    console.error("Error deleting shortcut:", error);
    return false;
  }
}

/**
 * Delete the start menu shortcut created by Ascendara for a game, if it exists
 */
function deleteStartMenuShortcut(gameName) {
  try {
    if (!gameName) return false;
    if (isLinux) {
      return linuxShortcuts.deleteLinuxShortcut(
        gameName,
        linuxShortcuts.applicationsDirectory()
      );
    }
    const shortcutPath = path.join(getStartMenuProgramsDirectory(), `${gameName}.lnk`);
    if (fs.existsSync(shortcutPath)) {
      fs.unlinkSync(shortcutPath);
      console.log(`Deleted start menu shortcut for game: ${gameName}`);
      return true;
    }
    return false;
  } catch (error) {
    console.error("Error deleting start menu shortcut:", error);
    return false;
  }
}

/**
 * Register game-related IPC handlers
 */
function registerGameHandlers() {
  const settingsManager = getSettingsManager();

  // Cache parsed <dir>.ascendara.json metadata and installedAt timestamps by
  // file mtimeMs + size so frequent 1s polls skip re-reading unchanged games.
  const gameMetadataCache = new Map();
  let gamesJsonStubsCache = {
    filePath: null,
    mtimeMs: -1,
    size: -1,
    stubsByName: null,
  };

  // Get all games
  // When a game finished installing: the file map is written once extraction
  // is done. Creation time, since updates rewrite it. Falls back to the game's
  // info file, which is created when its download starts.
  async function resolveInstalledAt(gameDirectory, infoStats) {
    try {
      const stats = await fs.promises.stat(
        path.join(gameDirectory, "filemap.ascendara.json")
      );
      return {
        value: Math.round(stats.birthtimeMs > 0 ? stats.birthtimeMs : stats.mtimeMs),
        fromFilemap: true,
      };
    } catch {
      return {
        value: Math.round(
          infoStats.birthtimeMs > 0 ? infoStats.birthtimeMs : infoStats.mtimeMs
        ),
        fromFilemap: false,
      };
    }
  }

  async function getDeletedStubsByName(downloadDirectory) {
    const gamesFilePath = path.join(downloadDirectory, "games.json");
    try {
      const stats = await fs.promises.stat(gamesFilePath);
      if (
        gamesJsonStubsCache.filePath === gamesFilePath &&
        gamesJsonStubsCache.mtimeMs === stats.mtimeMs &&
        gamesJsonStubsCache.size === stats.size
      ) {
        return gamesJsonStubsCache.stubsByName;
      }
      const raw = await fs.promises.readFile(gamesFilePath, "utf8");
      const gamesData = JSON.parse(raw);
      const stubsByName = new Map();
      for (const entry of gamesData.games || []) {
        if (entry && entry._isDeleted && !stubsByName.has(entry.game)) {
          stubsByName.set(entry.game, entry);
        }
      }
      gamesJsonStubsCache = {
        filePath: gamesFilePath,
        mtimeMs: stats.mtimeMs,
        size: stats.size,
        stubsByName,
      };
      return stubsByName;
    } catch (e) {
      gamesJsonStubsCache = {
        filePath: null,
        mtimeMs: -1,
        size: -1,
        stubsByName: null,
      };
      if (e.code !== "ENOENT") {
        console.warn("[get-games] Could not check deleted stubs:", e.message);
      }
      return null;
    }
  }

  ipcMain.handle("get-games", async () => {
    const settings = settingsManager.getSettings();
    try {
      if (!settings.downloadDirectory) {
        gameMetadataCache.clear();
        gamesJsonStubsCache = {
          filePath: null,
          mtimeMs: -1,
          size: -1,
          stubsByName: null,
        };
        return [];
      }

      const allDownloadDirectories = getGameDirectories(settings);
      const seenPaths = new Set();

      const allGamesPromises = allDownloadDirectories.map(async downloadDir => {
        try {
          const subdirectories = await fs.promises.readdir(downloadDir, {
            withFileTypes: true,
          });
          // .ascendara-updates holds pre-update backups and .ascendara-moving-*
          // a game still being copied in from another library, neither a game
          const gameDirectories = subdirectories
            .filter(
              dirent =>
                dirent.isDirectory() &&
                dirent.name !== ".ascendara-updates" &&
                !dirent.name.startsWith(".ascendara-moving-")
            )
            .map(dirent => dirent.name);

          const dirGames = await Promise.all(
            gameDirectories.map(async dir => {
              const gameDirectory = path.join(downloadDir, dir);
              const gameInfoPath = path.join(gameDirectory, `${dir}.ascendara.json`);
              seenPaths.add(gameInfoPath);
              try {
                const infoStats = await fs.promises.stat(gameInfoPath);
                let cached = gameMetadataCache.get(gameInfoPath);
                if (
                  !cached ||
                  cached.mtimeMs !== infoStats.mtimeMs ||
                  cached.size !== infoStats.size
                ) {
                  const gameInfoData = await fs.promises.readFile(gameInfoPath, "utf8");
                  const parsed = JSON.parse(gameInfoData);
                  ensureInstallSize(parsed, gameDirectory, gameInfoPath);
                  const installed = await resolveInstalledAt(gameDirectory, infoStats);
                  cached = {
                    mtimeMs: infoStats.mtimeMs,
                    size: infoStats.size,
                    parsed,
                    installedAt: installed.value,
                    installedAtFromFilemap: installed.fromFilemap,
                  };
                  gameMetadataCache.set(gameInfoPath, cached);
                } else if (
                  !cached.installedAtFromFilemap &&
                  cached.parsed.downloadingData
                ) {
                  // An active download writes filemap.ascendara.json upon extraction
                  const installed = await resolveInstalledAt(gameDirectory, infoStats);
                  if (installed.fromFilemap) {
                    cached.installedAt = installed.value;
                    cached.installedAtFromFilemap = true;
                  }
                }
                return {
                  ...cached.parsed,
                  installedAt: cached.installedAt,
                  isCustom: false,
                  custom: false,
                  _sourceDir: downloadDir,
                  _folderName: dir,
                };
              } catch (error) {
                gameMetadataCache.delete(gameInfoPath);
                const errorKey = `${dir}_${error.code}`;
                if (shouldLogError(errorKey)) {
                  console.error(`Error reading game info file for ${dir}:`, error);
                }
                return null;
              }
            })
          );
          return dirGames;
        } catch (error) {
          console.error(`Error reading directory ${downloadDir}:`, error);
          return [];
        }
      });

      let allGames = (await Promise.all(allGamesPromises))
        .flat()
        .filter(game => game !== null);

      for (const cachedPath of gameMetadataCache.keys()) {
        if (!seenPaths.has(cachedPath)) {
          gameMetadataCache.delete(cachedPath);
        }
      }

      // Flag reinstalled games that have a _isDeleted stub so the frontend can prompt to restore
      const stubsByName = await getDeletedStubsByName(settings.downloadDirectory);
      if (stubsByName && stubsByName.size > 0) {
        allGames = allGames.map(installedGame => {
          const gameName = installedGame.game || installedGame.name || "";
          const stub = stubsByName.get(gameName);
          if (!stub) return installedGame;
          // Attach stub data so the frontend can show a restore prompt
          return { ...installedGame, _deletedStub: stub };
        });
      }

      return allGames;
    } catch (error) {
      console.error("Error reading the settings file:", error);
      return [];
    }
  });

  // Get custom games
  ipcMain.handle("get-custom-games", async () => {
    const settings = settingsManager.getSettings();
    try {
      if (!settings.downloadDirectory) return [];

      const allDirectories = getGameDirectories(settings);

      const perDirectory = await Promise.all(
        allDirectories.map(async dir => {
          const gamesFilePath = path.join(dir, "games.json");
          const gamesDirectory = path.join(dir, "games");

          try {
            const gamesData = JSON.parse(
              await fs.promises.readFile(gamesFilePath, "utf8")
            );

            // One directory listing instead of up to three stat calls per game,
            // which blocked the main process on large libraries.
            const coverFiles = new Map();
            try {
              for (const name of await fs.promises.readdir(gamesDirectory)) {
                coverFiles.set(name.toLowerCase(), name);
              }
            } catch {
              /* no covers directory yet */
            }

            return (gamesData.games || []).map(game => {
              let imagePath = null;
              for (const ext of [".jpg", ".jpeg", ".png"]) {
                const match = coverFiles.get(
                  `${game.game}.ascendara${ext}`.toLowerCase()
                );
                if (match) {
                  imagePath = path.join(gamesDirectory, match);
                  break;
                }
              }
              return {
                ...game,
                isCustom: true,
                custom: true,
                imagePath,
                _sourceDir: dir,
              };
            });
          } catch (error) {
            if (error.code !== "ENOENT") {
              console.error(`Error reading custom games from ${dir}:`, error);
            }
            return [];
          }
        })
      );

      return perDirectory.flat();
    } catch (error) {
      console.error("Error reading the settings file:", error);
      return [];
    }
  });

  // Check and Download Assets (When opening game page)
  ipcMain.handle("ensure-game-assets", async (_, game) => {
    const settings = settingsManager.getSettings();
    if (!settings.downloadDirectory) return false;

    // Logic for finding the file (almost the same as get-game-image)
    let gameDirectory = null;
    const allDirectories = [
      settings.downloadDirectory,
      ...(settings.additionalDirectories || []),
    ];

    // 1. Custom
    const gameInfo = await findCustomGameAsync(game, settings);
    gameDirectory = await getCustomGameDirectoryAsync(gameInfo, settings);
    if ((gameInfo?.launcher || gameInfo?.assetDirectory) && !gameDirectory) return false;

    // 2. Standard
    if (!gameDirectory) {
      for (const dir of allDirectories.filter(Boolean)) {
        const stdDir = path.join(dir, sanitizeGameName(game));
        if (await pathExistsAsync(stdDir)) {
          gameDirectory = stdDir;
          break;
        }
      }
    }

    if (gameDirectory) {
      // Start downloading (which first checks if the files exist)
      try {
        await fs.ensureDir(gameDirectory);
        const result = gameInfo?.launcher
          ? ["complete", "partial"].includes(
              await require("./launcher-import").ensureImportedAssets(gameInfo)
            )
          : await steamgrid.fetchGameAssets(game, gameDirectory, null);
        if (result) {
          invalidateGameImageCache(game);
          // Notify all windows that assets were updated
          const { BrowserWindow } = require("electron");
          BrowserWindow.getAllWindows().forEach(win => {
            if (!win.isDestroyed()) {
              win.webContents.send("game-assets-updated", { game, success: true });
            }
          });
        }
        return result;
      } catch (error) {
        console.error("[ensure-game-assets] Error:", error);
        return false;
      }
    }
    return false;
  });

  // Play game
  ipcMain.handle(
    "play-game",
    async (
      event,
      game,
      isCustom = false,
      backupOnClose = false,
      launchWithAdmin = false,
      specificExecutable = null,
      launchWithTrainer = false,
      installation = null
    ) => {
      try {
        const settings = settingsManager.getSettings();
        if (!settings.downloadDirectory) {
          throw new Error("Download directories not properly configured");
        }

        let executable;
        let gameDirectory;
        // Folder the DLL override scans read: differs from gameDirectory for
        // launcher imports, whose gameDirectory only holds Ascendara's artwork
        let compatScanDirectory = null;
        let allDirectories = getGameDirectories(settings);
        if (installation?._sourceDir) {
          const requested = path.resolve(installation._sourceDir);
          allDirectories = allDirectories.filter(directory => {
            const configured = path.resolve(directory);
            return isWindows
              ? configured.toLowerCase() === requested.toLowerCase()
              : configured === requested;
          });
          if (!allDirectories.length)
            throw new Error("Selected game directory is no longer configured");
        }
        let launchCommands = null;
        // Where a catalog game's session outcome is recorded (see launchExecutable)
        let launchReport = null;
        // Per-game macOS compatibility overrides (runner and Highball renderer)
        let macCompat = {};
        // Mature games can stay off Discord (see discord-rpc)
        let mature = isMatureGame(installation);
        let loadedGameInfo = null;
        let loadedGameInfoPath = null;

        if (!isCustom) {
          const sanitizedGame = sanitizeGameName(game);
          let gameInfoPath;

          for (const directory of allDirectories) {
            const testGameDir = path.join(directory, sanitizedGame);
            const testGameInfoPath = path.join(
              testGameDir,
              `${sanitizedGame}.ascendara.json`
            );

            if (fs.existsSync(testGameInfoPath)) {
              gameDirectory = testGameDir;
              gameInfoPath = testGameInfoPath;
              break;
            }
          }

          if (!gameInfoPath) {
            throw new Error(`Game info file not found for ${game}`);
          }

          const gameInfo = JSON.parse(await fs.promises.readFile(gameInfoPath, "utf8"));
          loadedGameInfo = gameInfo;
          loadedGameInfoPath = gameInfoPath;

          // Use the executable other players got running, if there is one
          if (!specificExecutable) {
            const recommended = await recommendedExecutable(gameInfo, gameDirectory);
            if (recommended) {
              console.log(
                `[Games] Using ${recommended.source} executable for ${game}: ${recommended.executable}`
              );
              // Kept to fall back on if the recommendation fails on this PC
              if (!gameInfo.detectedExecutable && recommended.source !== "detected") {
                gameInfo.detectedExecutable = gameInfo.executable;
              }
              gameInfo.executable = recommended.executable;
              gameInfo.executableSource = recommended.source;
              try {
                fs.writeFileSync(gameInfoPath, JSON.stringify(gameInfo, null, 2));
              } catch (updateError) {
                console.warn(
                  `[Games] Could not save recommended executable:`,
                  updateError
                );
              }
            }
          }
          launchReport = { gameInfoPath, gameDirectory };

          if (!gameInfo.executable) {
            throw new Error("Executable path not found in game info");
          }

          if (gameInfo.backups === true) backupOnClose = true;

          if (gameInfo.launchCommands) {
            launchCommands = gameInfo.launchCommands;
          }
          macCompat = {
            runner: gameInfo.macRunner,
            renderer: gameInfo.highballRenderer,
            steamAppId: gameInfo.steamAppId,
          };
          mature = mature || isMatureGame(gameInfo);

          const executableToUse = specificExecutable || gameInfo.executable;

          // Try to resolve the executable path
          if (path.isAbsolute(executableToUse)) {
            executable = executableToUse;
          } else {
            // First try relative to gameDirectory
            executable = path.join(gameDirectory, executableToUse);

            // If not found, search in parent directory and subdirectories
            if (!fs.existsSync(executable)) {
              console.log(`[Games] Executable not found at expected path: ${executable}`);
              console.log(`[Games] Searching for executable in parent directory...`);

              const parentDir = path.dirname(gameDirectory);
              const executableBasename = path.basename(executableToUse);
              let foundPath = null;

              try {
                // Search in parent directory
                const parentContents = fs.readdirSync(parentDir, { withFileTypes: true });

                for (const dirent of parentContents) {
                  if (dirent.isDirectory()) {
                    const testPath = path.join(
                      parentDir,
                      dirent.name,
                      executableBasename
                    );
                    if (fs.existsSync(testPath)) {
                      foundPath = testPath;
                      console.log(`[Games] Found executable at: ${foundPath}`);
                      break;
                    }

                    // Also check if the relative path works from this directory
                    const testPathWithRelative = path.join(
                      parentDir,
                      dirent.name,
                      executableToUse
                    );
                    if (fs.existsSync(testPathWithRelative)) {
                      foundPath = testPathWithRelative;
                      console.log(`[Games] Found executable at: ${foundPath}`);
                      break;
                    }
                  }
                }
              } catch (searchError) {
                console.error(`[Games] Error searching for executable:`, searchError);
              }

              if (foundPath) {
                executable = foundPath;
                // Update the game info file with the correct absolute path
                try {
                  gameInfo.executable = foundPath;
                  fs.writeFileSync(gameInfoPath, JSON.stringify(gameInfo, null, 2));
                  console.log(`[Games] Updated game info with correct executable path`);
                } catch (updateError) {
                  console.warn(`[Games] Could not update game info file:`, updateError);
                }
              }
            }
          }
        } else {
          const gameInfo = findCustomGame(
            game,
            {
              ...settings,
              downloadDirectory: allDirectories[0],
              additionalDirectories: allDirectories.slice(1),
            },
            installation?.executable
          );

          if (!gameInfo) {
            throw new Error(`Game not found in games.json: ${game}`);
          }
          loadedGameInfo = gameInfo;

          if (gameInfo.backups === true) backupOnClose = true;

          if (gameInfo.launchCommands) {
            launchCommands = gameInfo.launchCommands;
          }
          macCompat = {
            runner: gameInfo.macRunner,
            renderer: gameInfo.highballRenderer,
            steamAppId: gameInfo.steamAppId,
          };

          executable = specificExecutable || gameInfo.executable;
          if (!executable) {
            throw new Error(
              "No game executable is set. Use the Executable Manager to choose the game's executable, or scan your launcher again."
            );
          }
          if (
            typeof executable !== "string" ||
            !executable ||
            /^[a-z][a-z0-9+.-]*:\/\//i.test(executable) ||
            ((gameInfo.launcher || gameInfo.assetDirectory) &&
              !path.isAbsolute(executable))
          ) {
            throw new Error("Game executable must be a valid file path");
          }
          gameDirectory =
            gameInfo.launcher || gameInfo.assetDirectory
              ? getCustomGameDirectory(gameInfo, settings)
              : path.dirname(executable);
          compatScanDirectory =
            gameInfo.launcher &&
            typeof gameInfo.installPath === "string" &&
            path.isAbsolute(gameInfo.installPath) &&
            !/^\.\.(?:[\\/]|$)|^[a-zA-Z]:|^[\\/]/.test(
              path.relative(gameInfo.installPath, executable)
            )
              ? gameInfo.installPath
              : path.dirname(executable);
        }

        if (!fs.existsSync(executable)) {
          const errorMsg = `Game executable not found at: ${executable}\n\nPlease use the Executable Manager to set the correct path.`;
          console.error(`[Games] ${errorMsg}`);
          throw new Error(errorMsg);
        }

        await validateGameExecutable({ executable });

        if (runGameProcesses.has(game) || preparingGames.has(game)) {
          throw new Error("Game is already running");
        }

        // Resolve Handler Path
        let executablePath;

        if (isDev) {
          // Developer mode runs the game handler built from source
          executablePath = path.resolve(
            "binaries/AscendaraGameHandler/target/release",
            isWindows ? "AscendaraGameHandler.exe" : "AscendaraGameHandler"
          );
          if (!fs.existsSync(executablePath)) {
            throw new Error(
              "Developer mode runs the game handler built from source. " +
                "Run: cargo build --release in binaries/AscendaraGameHandler"
            );
          }
        } else if (isWindows) {
          executablePath = path.join(appDirectory, "/resources/AscendaraGameHandler.exe");
        } else {
          executablePath = path.join(process.resourcesPath, "AscendaraGameHandler");
        }

        if (isWindows && !isDev && !fs.existsSync(executablePath)) {
          throw new Error("Game handler not found");
        }

        // Build Handler Arguments
        const gameHandlerArgs = [
          executable,
          isCustom.toString(),
          launchWithAdmin.toString(),
          ...(backupOnClose ? ["--ludusavi"] : []),
          ...(launchWithTrainer ? ["--trainer"] : []),
          ...(launchCommands ? ["--gameLaunchCmd", launchCommands] : []),
        ];

        // macOS Highball: inject runner args, setting it up on first use
        const isMacWindowsGame =
          process.platform === "darwin" && /\.(exe|msi|bat)$/i.test(executable);
        if (isMacWindowsGame && highball.shouldUseHighball(macCompat.runner)) {
          preparingGames.add(game);
          const launchConfig = await highball
            .buildLaunchConfig(
              game,
              macCompat.renderer,
              progress =>
                !event.sender.isDestroyed() &&
                event.sender.send("highball-setup-progress", { ...progress, game }),
              { steamAppId: macCompat.steamAppId, title: game }
            )
            .finally(() => preparingGames.delete(game));
          if (launchConfig.error) {
            console.error("[Games] Highball unavailable:", launchConfig.error);
            event.sender.send("game-launch-error", { game, error: launchConfig.error });
            return false;
          }
          gameHandlerArgs.push(
            "--linux-runner-type",
            "highball",
            "--linux-runner-path",
            launchConfig.binary,
            "--linux-compat-data",
            launchConfig.prefix,
            "--highball-bottle",
            launchConfig.bottle,
            "--highball-home",
            launchConfig.home,
            ...(launchConfig.renderer
              ? ["--highball-renderer", launchConfig.renderer]
              : [])
          );
          // Launch arguments highball-db lists for this game, unless the user set their own
          if (!launchCommands && launchConfig.launchArgs?.length) {
            gameHandlerArgs.push(
              "--gameLaunchCmd",
              launchConfig.launchArgs.map(shellQuote).join(" ")
            );
          }
          console.log(
            `[Games] macOS launch via Highball (bottle ${launchConfig.bottle}, renderer ${launchConfig.renderer || "default"} from ${launchConfig.rendererSource})`
          );
        }

        // Linux Proton/Wine: inject runner args
        if (isLinux && proton && proton.isWindowsExecutable(executable)) {
          // Reuse already-loaded game metadata instead of re-reading .ascendara.json
          // multiple times or re-scanning via getGameUmuId on every launch
          const gameRunnerOverride = !isCustom
            ? loadedGameInfo?.linuxRunner || null
            : null;
          const umuId = loadedGameInfo?.umuId || null;
          if (!umuId) {
            try {
              const { autoDetectAndSaveUmuId } = require("../compat/umu-database");
              autoDetectAndSaveUmuId(game).catch(() => {});
            } catch (e) {
              console.warn("[Games] Could not trigger UMU ID auto-detection:", e.message);
            }
          }

          let onlineFix = loadedGameInfo?.onlineFix || null;

          // Auto-scan if missing, stale (>7 days) or detected by older parser rules
          const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
          const isStale =
            !onlineFix ||
            !onlineFix._lastScan ||
            Date.now() - onlineFix._lastScan > SEVEN_DAYS_MS ||
            (onlineFix.detected && onlineFix._scanVersion !== ONLINEFIX_SCAN_VERSION);
          if (isStale) {
            const persistOnlineFix = async value => {
              try {
                if (!isCustom) {
                  const giPath =
                    loadedGameInfoPath ||
                    path.join(gameDirectory, `${sanitizeGameName(game)}.ascendara.json`);
                  if (await fs.pathExists(giPath)) {
                    const gi = JSON.parse(await fs.promises.readFile(giPath, "utf8"));
                    if (value) gi.onlineFix = value;
                    else delete gi.onlineFix;
                    await fs.promises.writeFile(giPath, JSON.stringify(gi, null, 2));
                  }
                } else {
                  const gamesPath = path.join(settings.downloadDirectory, "games.json");
                  const gd = JSON.parse(await fs.promises.readFile(gamesPath, "utf8"));
                  const idx = gd.games.findIndex(g => g.game === game && !g._isDeleted);
                  if (idx !== -1) {
                    if (value) gd.games[idx].onlineFix = value;
                    else delete gd.games[idx].onlineFix;
                    await fs.promises.writeFile(gamesPath, JSON.stringify(gd, null, 2));
                  }
                }
              } catch (persistErr) {
                console.warn("[Games] Could not persist auto-scan:", persistErr.message);
              }
            };

            try {
              const scanned = await parseOnlineFix(compatScanDirectory || gameDirectory, {
                executable,
              });
              if (scanned) {
                // Preserve user's useProtonDirect choice if any
                if (onlineFix && typeof onlineFix.useProtonDirect === "boolean") {
                  scanned.useProtonDirect = onlineFix.useProtonDirect;
                }
                onlineFix = scanned;
                console.log(
                  `[Games] OnlineFix: auto-scan detected ${scanned.fixType} fix`
                );
                // Persist so the UI (Game Profiles) sees the detection
                await persistOnlineFix(scanned);
              } else if (onlineFix?.detected) {
                // A previous scan detected a fix that is no longer there (or was a
                // false positive), so drop it instead of forcing Proton Direct
                console.log(
                  "[Games] OnlineFix: previous detection no longer valid, clearing"
                );
                onlineFix = null;
                await persistOnlineFix(null);
              } else if (onlineFix) {
                // Manually forced profile: keep it and bump the timestamp
                onlineFix = { ...onlineFix, _lastScan: Date.now() };
                await persistOnlineFix(onlineFix);
              }
            } catch (e) {
              console.warn("[Games] Auto-scan failed:", e.message);
            }
          }

          // Rescanned every launch so mods added since the last one are loaded
          let modOverrides = "";
          try {
            modOverrides = await scanModLoaderOverrides(
              compatScanDirectory || gameDirectory,
              {
                executable,
              }
            );
            if (modOverrides) {
              console.log(`[Games] Mod loader DLL overrides: ${modOverrides}`);
            }
          } catch (e) {
            console.warn("[Games] Mod loader scan failed:", e.message);
          }

          const launchConfig = await proton.buildLaunchConfig(
            game,
            executable,
            gameRunnerOverride,
            umuId,
            null,
            onlineFix,
            modOverrides
          );

          if (launchConfig.error) {
            console.error("[Games] No runner available:", launchConfig.error);
            event.sender.send("game-launch-error", {
              game,
              error: launchConfig.error,
            });
            return false;
          }

          // Append Linux-specific arguments for the GameHandler
          gameHandlerArgs.push(
            "--linux-runner-type",
            launchConfig.mode === "umu" ? "umu" : launchConfig.runner.type,
            "--linux-runner-path",
            launchConfig.mode === "umu" ? launchConfig.cmd[0] : launchConfig.runner.path,
            "--linux-compat-data",
            launchConfig.compatDataPath,
            "--linux-steam-path",
            proton.findSteamInstallPath()
          );

          // UMU-specific arguments
          if (launchConfig.mode === "umu") {
            gameHandlerArgs.push(
              "--linux-umu-id",
              launchConfig.env.GAMEID || "umu-default",
              "--linux-proton-path",
              launchConfig.env.PROTONPATH || ""
            );
            if (launchConfig.env.UMU_USE_STEAM === "1") {
              gameHandlerArgs.push("--linux-umu-use-steam", "1");
            }
          }

          // OnlineFix overrides (applies to both UMU and Proton-direct modes)
          if (launchConfig.env) {
            if (launchConfig.env.WINEDLLOVERRIDES) {
              gameHandlerArgs.push(
                "--linux-winedlloverrides",
                launchConfig.env.WINEDLLOVERRIDES
              );
            }
            if (launchConfig.env.SteamAppId) {
              gameHandlerArgs.push("--linux-steamappid", launchConfig.env.SteamAppId);
            }
          }

          if (launchConfig.mode === "proton-direct" && onlineFix?.detected) {
            const steamRunning = await isSteamProcessRunning();
            if (steamRunning) {
              console.log("[Games] OnlineFix: Steam is running");
            } else {
              console.log("[Games] OnlineFix: Steam not running, showing dialog");
              event.sender.send("steam-not-running-warning", { game });
              return false;
            }
          }

          console.log(
            `[Games] Linux launch mode: ${launchConfig.mode} via ${launchConfig.runner?.name || "UMU-Proton auto"}`
          );
        }

        // Online-fix / crack DLLs are frequently quarantined by antivirus
        // after install, which stops the game starting with a confusing crash.
        // Detect that specific case up front and tell the user what happened
        // instead of launching into a failure. Non-custom Windows installs
        // only; any check error leaves the launch untouched.
        if (isWindows && !isCustom && gameDirectory) {
          try {
            const missingDlls = await dllGuard.findMissingCompatDlls(
              gameDirectory,
              sanitizeGameName(game)
            );
            if (missingDlls.length) {
              console.warn(
                `[Games] Blocking launch of ${game}: missing compat DLL(s): ${missingDlls
                  .map(entry => entry.file)
                  .join(", ")}`
              );
              if (!event.sender.isDestroyed()) {
                event.sender.send("game-dll-missing", { game, missing: missingDlls });
              }
              return false;
            }
          } catch (guardError) {
            console.warn("[Games] DLL guard check failed:", guardError.message);
          }
        }

        const exitMonitor = createGameExitMonitor({ elevated: launchWithAdmin });
        let launchFailed = false;
        const runGame = spawn(executablePath, gameHandlerArgs, {
          detached: false,
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        });

        let activityOutput = "";
        runGame.stdout.on("data", data => {
          exitMonitor.write(data);
          activityOutput += data.toString();
          const activityLines = activityOutput.split(/\r?\n/);
          activityOutput = activityLines.pop().slice(-4096);
          for (const line of activityLines) {
            if (line === "ASCENDARA_STOP_READY") runGame.stopSupported = true;
            if (/^ASCENDARA_SESSION_DURATION_MS:\d+$/.test(line)) {
              runGame.sessionEnded = true;
              runGame.emit("session-ended");
            }
          }
          console.log(`Game handler output: ${data}`);
        });

        runGame.stderr.on("data", data => {
          console.error(`Game handler error: ${data}`);
        });

        runGame.playSession = {
          sessionId: require("crypto").randomUUID(),
          startedAt: Date.now(),
          name: game,
          isCustom,
          sourceDir:
            installation?._sourceDir || (!isCustom ? path.dirname(gameDirectory) : ""),
          executable,
        };
        runGameProcesses.set(game, runGame);
        require("../app/protocol").markGamePlaying(game, true);

        runGame.once("spawn", () => {
          setPlayingActivity(game, `pc:${game}`, { mature });
          require("../app/livePing").refreshLivePing();
        });

        // The handler still runs cleanup (trainer, backups) after the game ends,
        // so show the window as soon as the session is over instead of waiting.
        runGame.once("session-ended", () => {
          if (settings.hideOnGameLaunch !== false) showWindow();
        });

        runGame.on("error", error => {
          launchFailed = true;
          console.error(`Failed to start game ${game}:`, error);
          event.sender.send("game-launch-error", { game, error: error.message });
          runGameProcesses.delete(game);
          require("../app/protocol").markGamePlaying(game, false);
          updateDiscordRPCToLibrary(`pc:${game}`);
          showWindow();
        });

        // close follows stdout drain, so the final duration is available.
        runGame.on("close", code => {
          console.log(`Game ${game} exited with code ${code}`);
          runGameProcesses.delete(game);
          require("../app/livePing").refreshLivePing();
          require("../app/protocol").markGamePlaying(game, false);
          if (settings.hideOnGameLaunch !== false && !runGame.sessionEnded) {
            showWindow();
          }
          updateDiscordRPCToLibrary(`pc:${game}`);
          const exit = exitMonitor.result({
            stopped: runGame.killed || runGame.stopRequested,
            failed: launchFailed,
          });
          if (launchReport) reportLaunchOutcome({ ...launchReport, executable, ...exit });
          event.sender.send("game-closed", {
            game,
            isCustom,
            installation: {
              ...installation,
              ...(!isCustom ? { _sourceDir: path.dirname(gameDirectory) } : {}),
              executable,
            },
            ...exit,
          });
        });

        await new Promise(resolve => setTimeout(resolve, 500));
        if (!runGameProcesses.has(game)) return false;
        event.sender.send("game-launch-success", { game });

        if (settings.hideOnGameLaunch !== false) {
          const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed());
          // Verify URL
          const isBP = win && win.webContents.getURL().includes("bigpicture");

          if (isBP) {
            setTimeout(() => {
              if (runGameProcesses.get(game) === runGame) hideWindow();
            }, 10200);
          } else {
            hideWindow();
          }
        }

        // Download Steamgriddb assets
        if (isWindows && gameDirectory) {
          const customGame = isCustom ? findCustomGame(game, settings) : null;
          fs.ensureDir(gameDirectory)
            .then(() =>
              customGame?.launcher
                ? require("./launcher-import").ensureImportedAssets(customGame)
                : steamgrid.fetchGameAssets(game, gameDirectory)
            )
            .catch(err => console.error(`Failed to fetch assets for ${game}:`, err));
        }

        return true;
      } catch (error) {
        console.error("Error launching game:", error);
        event.sender.send("game-launch-error", { game, error: error.message });
        return false;
      }
    }
  );

  // Stop game
  ipcMain.handle("get-running-game-sessions", () =>
    [...runGameProcesses.values()]
      .filter(proc => !proc.sessionEnded)
      .map(proc => ({ ...proc.playSession, canStop: !!proc.stopSupported }))
  );
  // Last resort for helpers without the stop protocol (or that ignore it):
  // kill the helper and everything it started. The session's playtime may not
  // be saved, which is why the graceful stop is always tried first.
  const forceKillGame = proc =>
    new Promise(resolve => {
      proc.stopRequested = true;
      if (proc.exitCode !== null || proc.signalCode !== null) return resolve();
      const timeout = setTimeout(resolve, 5000);
      proc.once("close", () => {
        clearTimeout(timeout);
        resolve();
      });
      if (isWindows && proc.pid) {
        spawn("taskkill", ["/PID", String(proc.pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        })
          .on("error", () => proc.kill())
          .on("close", code => code !== 0 && proc.kill());
      } else {
        proc.kill("SIGKILL");
      }
    });

  // options.force: used by the in-app stop button, which must always end the
  // game; remote stops keep requiring the graceful protocol.
  ipcMain.handle("stop-game", async (_, game, sessionId, options = {}) => {
    const proc = runGameProcesses.get(game);
    if (!proc || (sessionId && proc.playSession.sessionId !== sessionId)) {
      throw new Error("This play session has already ended.");
    }
    if (!proc.stopSupported) {
      if (options.force) {
        await forceKillGame(proc);
        return { success: true, forced: true };
      }
      throw new Error(
        "Update the desktop game helper and relaunch this game to enable remote stop."
      );
    }
    proc.stopRequested = true;
    let forced = false;
    // Let the helper stop the actual game and flush the final playtime.
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (!options.force) {
          finish(
            new Error("Game did not stop. Check the desktop for permission errors.")
          );
          return;
        }
        forced = true;
        forceKillGame(proc).then(() => finish());
      }, 15000);
      const closed = () => finish();
      const finish = error => {
        clearTimeout(timeout);
        proc.removeListener("close", closed);
        proc.removeListener("session-ended", closed);
        error ? reject(error) : resolve();
      };
      proc.once("close", closed);
      proc.once("session-ended", closed);
      proc.stdin.write("ASCENDARA_STOP\n", error => {
        if (error) finish(error);
      });
    });
    return { success: true, forced };
  });

  // Check if game is running
  ipcMain.handle("is-game-running", async (_, game) => {
    return runGameProcesses.has(game);
  });

  // Save deleted game data as a stub in games.json before deletion
  ipcMain.handle("save-deleted-game-data", async (_, gameName, installation) => {
    const settings = settingsManager.getSettings();
    try {
      if (!settings.downloadDirectory) return { success: false };

      const sanitizedGame = sanitizeGameName(gameName);
      const allDirectories = getSelectedGameDirectories(settings, installation);

      // Find the game's .ascendara.json to extract stats
      let gameInfo = null;
      for (const dir of allDirectories) {
        const testPath = path.join(
          getManagedGameDirectory(dir, gameName, installation),
          `${installation?._folderName || sanitizedGame}.ascendara.json`
        );
        if (fs.existsSync(testPath)) {
          try {
            gameInfo = JSON.parse(fs.readFileSync(testPath, "utf8"));
          } catch (e) {}
          break;
        }
        // Also try with original name (unsanitized folder)
        const testPathOrig = path.join(dir, gameName, `${gameName}.ascendara.json`);
        if (fs.existsSync(testPathOrig)) {
          try {
            gameInfo = JSON.parse(fs.readFileSync(testPathOrig, "utf8"));
          } catch (e) {}
          break;
        }
      }

      const gamesFilePath = path.join(settings.downloadDirectory, "games.json");

      // Ensure games.json exists
      let gamesData = { games: [] };
      if (fs.existsSync(gamesFilePath)) {
        try {
          gamesData = JSON.parse(fs.readFileSync(gamesFilePath, "utf8"));
        } catch (e) {}
      }
      if (!Array.isArray(gamesData.games)) gamesData.games = [];

      // Replace history only; a same-title custom installation is independent.
      gamesData.games = gamesData.games.filter(g => g.game !== gameName || !g._isDeleted);

      // Build the stub with preserved stats
      const stub = {
        game: gameName,
        _isDeleted: true,
        playTime: gameInfo?.playTime || 0,
        ...(gameInfo?.playTimeAdjustment && {
          playTimeAdjustment: gameInfo.playTimeAdjustment,
        }),
        launchCount: gameInfo?.launchCount || 0,
        ...(gameInfo?.sessions && { sessions: mergeSessions(gameInfo.sessions) }),
        lastPlayed: gameInfo?.lastPlayed || null,
        favorite: gameInfo?.favorite || false,
        gameID: gameInfo?.gameID || null,
        imgID: gameInfo?.imgID || null,
        online: gameInfo?.online || false,
        dlc: gameInfo?.dlc || false,
        version: gameInfo?.version || null,
        isVr: gameInfo?.isVr || false,
        deletedAt: new Date().toISOString(),
      };

      gamesData.games.push(stub);
      fs.writeFileSync(gamesFilePath, JSON.stringify(gamesData, null, 2));
      console.log(`[save-deleted-game-data] Saved deletion stub for: ${gameName}`);
      return { success: true };
    } catch (error) {
      console.error("Error saving deleted game data:", error);
      return { success: false, error: error.message };
    }
  });

  // Restore deleted game data: write stats from stub back into the game's .ascendara.json and remove the stub
  ipcMain.handle("restore-deleted-game-data", async (_, gameName) => {
    const settings = settingsManager.getSettings();
    try {
      if (!settings.downloadDirectory) return { success: false };

      const gamesFilePath = path.join(settings.downloadDirectory, "games.json");
      if (!fs.existsSync(gamesFilePath))
        return { success: false, error: "No games.json" };

      const gamesData = JSON.parse(fs.readFileSync(gamesFilePath, "utf8"));
      const stub = (gamesData.games || []).find(g => g._isDeleted && g.game === gameName);
      if (!stub) return { success: false, error: "No stub found" };

      // Find the game's .ascendara.json and merge stats in
      const sanitizedGame = sanitizeGameName(gameName);
      const allDirectories = [
        settings.downloadDirectory,
        ...(settings.additionalDirectories || []),
      ];

      let restored = false;
      for (const dir of allDirectories) {
        for (const nameVariant of [sanitizedGame, gameName]) {
          const gameInfoPath = path.join(
            dir,
            nameVariant,
            `${nameVariant}.ascendara.json`
          );
          if (fs.existsSync(gameInfoPath)) {
            try {
              const gameData = JSON.parse(fs.readFileSync(gameInfoPath, "utf8"));
              gameData.playTime = Math.max(gameData.playTime || 0, stub.playTime || 0);
              if (stub.playTimeAdjustment && !gameData.playTimeAdjustment)
                gameData.playTimeAdjustment = stub.playTimeAdjustment;
              gameData.launchCount = Math.max(
                gameData.launchCount || 0,
                stub.launchCount || 0
              );
              if (stub.sessions)
                gameData.sessions = mergeSessions(stub.sessions, gameData.sessions);
              if (stub.lastPlayed) gameData.lastPlayed = stub.lastPlayed;
              if (stub.favorite) gameData.favorite = true;
              fs.writeFileSync(gameInfoPath, JSON.stringify(gameData, null, 2));
              restored = true;
            } catch (e) {
              console.warn(
                `[restore-deleted-game-data] Could not write game info:`,
                e.message
              );
            }
            break;
          }
        }
        if (restored) break;
      }

      // If no .ascendara.json found, try merging into a matching custom game entry in games.json
      if (!restored) {
        const customIdx = gamesData.games.findIndex(
          g => !g._isDeleted && g.game === gameName
        );
        if (customIdx !== -1) {
          const entry = gamesData.games[customIdx];
          gamesData.games[customIdx] = {
            ...entry,
            playTime: Math.max(entry.playTime || 0, stub.playTime || 0),
            playTimeAdjustment: entry.playTimeAdjustment || stub.playTimeAdjustment,
            launchCount: Math.max(entry.launchCount || 0, stub.launchCount || 0),
            ...(stub.sessions && {
              sessions: mergeSessions(stub.sessions, entry.sessions),
            }),
            lastPlayed: stub.lastPlayed || entry.lastPlayed || null,
            favorite: entry.favorite || stub.favorite || false,
          };
          restored = true;
        }
      }

      // Remove the stub regardless of whether the game info was found
      gamesData.games = gamesData.games.filter(
        g => !(g._isDeleted && g.game === gameName)
      );
      fs.writeFileSync(gamesFilePath, JSON.stringify(gamesData, null, 2));
      console.log(`[restore-deleted-game-data] Restored data for: ${gameName}`);
      return { success: true, restored };
    } catch (error) {
      console.error("Error restoring deleted game data:", error);
      return { success: false, error: error.message };
    }
  });

  // Discard deleted game stub without restoring (user chose not to restore)
  ipcMain.handle("discard-deleted-game-data", async (_, gameName) => {
    const settings = settingsManager.getSettings();
    try {
      if (!settings.downloadDirectory) return { success: false };

      const gamesFilePath = path.join(settings.downloadDirectory, "games.json");
      if (!fs.existsSync(gamesFilePath)) return { success: true };

      const gamesData = JSON.parse(fs.readFileSync(gamesFilePath, "utf8"));
      gamesData.games = (gamesData.games || []).filter(
        g => !(g._isDeleted && g.game === gameName)
      );
      fs.writeFileSync(gamesFilePath, JSON.stringify(gamesData, null, 2));
      console.log(`[discard-deleted-game-data] Discarded stub for: ${gameName}`);
      return { success: true };
    } catch (error) {
      console.error("Error discarding deleted game data:", error);
      return { success: false, error: error.message };
    }
  });

  // Resolve which download directory a game would be placed into, mirroring
  // the logic used by the download-file handler in downloads.js
  function resolveTargetDirectory(settings, additionalDirIndex) {
    if (!additionalDirIndex) {
      return settings.downloadDirectory;
    }
    const additionalDirectories = settings.additionalDirectories || [];
    return additionalDirectories[additionalDirIndex - 1] || settings.downloadDirectory;
  }

  // Check whether a folder with this game's name already exists in the
  // directory a new download would be placed into (name collision check).
  ipcMain.handle("check-game-directory-conflict", async (_, game, additionalDirIndex) => {
    try {
      const settings = settingsManager.getSettings();
      if (!settings.downloadDirectory) return { exists: false };

      const sanitizedGame = sanitizeGameName(sanitizeText(game));
      const targetDirectory = resolveTargetDirectory(settings, additionalDirIndex);
      const gameDirectory = path.join(targetDirectory, sanitizedGame);

      return {
        exists: fs.existsSync(gameDirectory),
        path: gameDirectory,
        sanitizedName: sanitizedGame,
      };
    } catch (error) {
      console.error("Error checking game directory conflict:", error);
      return { exists: false, error: error.message };
    }
  });

  // Rename an existing conflicting game folder out of the way (e.g. "_OLD")
  // so a fresh download can use the original folder name.
  ipcMain.handle(
    "rename-existing-game-directory",
    async (_, game, additionalDirIndex) => {
      try {
        const settings = settingsManager.getSettings();
        if (!settings.downloadDirectory) return { success: false };

        const sanitizedGame = sanitizeGameName(sanitizeText(game));
        const targetDirectory = resolveTargetDirectory(settings, additionalDirIndex);
        const gameDirectory = path.join(targetDirectory, sanitizedGame);

        if (!fs.existsSync(gameDirectory)) {
          return { success: true, skipped: true };
        }

        let newPath = `${gameDirectory}_OLD`;
        let counter = 1;
        while (fs.existsSync(newPath)) {
          newPath = `${gameDirectory}_OLD${counter}`;
          counter++;
        }

        fs.renameSync(gameDirectory, newPath);
        console.log(`Renamed existing game directory: ${gameDirectory} -> ${newPath}`);
        return { success: true, newPath };
      } catch (error) {
        console.error("Error renaming existing game directory:", error);
        return { success: false, error: error.message };
      }
    }
  );

  // Mutations use the selected record's source, never another install with the same title.
  ipcMain.handle("delete-game", async (_, game, installation, options = {}) => {
    try {
      if (game === "local") {
        resetOnboarding();
        return;
      }
      const settings = settingsManager.getSettings();
      for (const directory of getSelectedGameDirectories(settings, installation)) {
        const gameDirectory = getManagedGameDirectory(directory, game, installation);
        const metadata = path.join(
          gameDirectory,
          `${path.basename(gameDirectory)}.ascendara.json`
        );
        try {
          await rawFs.promises.access(metadata);
        } catch {
          continue;
        }
        await rawFs.promises.rm(gameDirectory, { recursive: true, force: true });
        if (isWindows || isLinux) {
          deleteGameShortcut(game);
          deleteStartMenuShortcut(game);
        }
        // Saves live in the prefix or bottle, so they outlive the game unless asked
        if (options.deleteSaves) {
          if (isLinux && proton) await proton.deleteGamePrefix(game);
          if (highball.isSupported()) await highball.resetBottle(game);
        }
        return true;
      }
      throw new Error(`Game directory not found for ${game}`);
    } catch (error) {
      console.error("Error deleting game:", error);
      throw error;
    }
  });

  ipcMain.handle("remove-game", async (_, game, installation) => {
    const settings = settingsManager.getSettings();
    for (const directory of getSelectedGameDirectories(settings, installation)) {
      const gamesFilePath = path.join(directory, "games.json");
      if (!fs.existsSync(gamesFilePath)) continue;
      const gamesData = JSON.parse(fs.readFileSync(gamesFilePath, "utf8"));
      const matches = entry =>
        entry.game === game &&
        !entry._isDeleted &&
        (!installation || entry.executable === installation.executable);
      if (!gamesData.games.some(matches)) continue;
      gamesData.games = gamesData.games.filter(entry => !matches(entry));
      fs.writeFileSync(gamesFilePath, JSON.stringify(gamesData, null, 2));
      if (!gamesData.games.some(entry => entry.game === game)) {
        if (isWindows || isLinux) {
          deleteGameShortcut(game);
          deleteStartMenuShortcut(game);
        }
        for (const ext of [".jpg", ".jpeg", ".png"]) {
          const gamesDirectory = path.resolve(directory, "games");
          const imagePath = path.resolve(gamesDirectory, `${game}.ascendara${ext}`);
          if (path.dirname(imagePath) === gamesDirectory && fs.existsSync(imagePath)) {
            fs.unlinkSync(imagePath);
          }
        }
      }
      return true;
    }
    throw new Error(`Custom game not found for ${game}`);
  });

  // Rename a game the user added by hand. The title is the record's key, so
  // its cover and Linux prefix move with it.
  ipcMain.handle("rename-custom-game", async (_, game, newName, installation) => {
    const name = typeof newName === "string" ? newName.trim() : "";
    if (
      !name ||
      name.length > 128 ||
      /[<>:"/\\|?*\x00-\x1f]/.test(name) ||
      /^\.+$/.test(name)
    ) {
      return { success: false, error: "invalid" };
    }
    if (name === game) return { success: true, name };

    const settings = settingsManager.getSettings();
    const directories = getGameDirectories(settings);
    const sameTitle = title => title?.toLowerCase() === name.toLowerCase();
    const caseOnly = sameTitle(game);
    for (const directory of directories) {
      const gamesFilePath = path.join(directory, "games.json");
      if (fs.existsSync(gamesFilePath)) {
        const { games = [] } = JSON.parse(fs.readFileSync(gamesFilePath, "utf8"));
        if (
          !caseOnly &&
          games.some(entry => !entry._isDeleted && sameTitle(entry.game))
        ) {
          return { success: false, error: "exists" };
        }
      }
      if (
        !caseOnly &&
        fs.existsSync(path.join(directory, name, `${name}.ascendara.json`))
      ) {
        return { success: false, error: "exists" };
      }
    }

    for (const directory of getSelectedGameDirectories(settings, installation)) {
      const gamesFilePath = path.join(directory, "games.json");
      if (!fs.existsSync(gamesFilePath)) continue;
      const gamesData = JSON.parse(fs.readFileSync(gamesFilePath, "utf8"));
      const entry = gamesData.games.find(
        candidate =>
          candidate.game === game &&
          !candidate._isDeleted &&
          (!installation || candidate.executable === installation.executable)
      );
      if (!entry) continue;
      entry.game = name;
      const temporary = `${gamesFilePath}.${require("crypto").randomUUID()}.tmp`;
      try {
        fs.writeFileSync(temporary, JSON.stringify(gamesData, null, 2));
        fs.renameSync(temporary, gamesFilePath);
      } finally {
        if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
      }

      // Other installs may still use the old title; leave its cover for them
      const titleStillUsed = gamesData.games.some(
        other => other.game === game && !other._isDeleted
      );
      for (const root of directories) {
        const gamesDirectory = path.resolve(root, "games");
        for (const ext of [".jpg", ".jpeg", ".png"]) {
          const from = path.join(gamesDirectory, `${game}.ascendara${ext}`);
          const to = path.join(gamesDirectory, `${name}.ascendara${ext}`);
          if (!fs.existsSync(from)) continue;
          try {
            if (titleStillUsed) fs.copyFileSync(from, to);
            else await fs.move(from, to, { overwrite: caseOnly });
          } catch (error) {
            console.warn(`Could not carry cover over to ${name}:`, error.message);
          }
        }
      }
      if (!titleStillUsed) {
        if (isWindows || isLinux) {
          deleteGameShortcut(game);
          deleteStartMenuShortcut(game);
        }
        if (isLinux && proton) {
          await proton
            .renameGamePrefix(game, name)
            .catch(error => console.warn("Could not move prefix:", error.message));
        }
      }
      console.log(`Renamed custom game: ${game} -> ${name}`);
      return { success: true, name };
    }
    return { success: false, error: "notFound" };
  });

  // Open game directory
  ipcMain.handle("open-game-directory", (_, game, isCustom, installation) => {
    if (game === "local") {
      shell.openPath(path.dirname(process.execPath));
      return;
    }

    if (game === "debuglog") {
      shell.openPath(
        isWindows
          ? path.join(process.env.APPDATA, "Ascendara by tagoWorks")
          : app.getPath("userData")
      );
      return;
    }

    if (game === "workshop") {
      shell.openPath(
        path.join(os.homedir(), "ascendaraSteamcmd", "steamapps/workshop/content")
      );
      return;
    }

    if (game === "backupDir") {
      const settings = settingsManager.getSettings();
      if (settings.ludusavi?.backupLocation) {
        shell.openPath(settings.ludusavi.backupLocation);
      }
      return;
    }

    const settings = settingsManager.getSettings();
    if (!settings.downloadDirectory) return;

    const allDirectories = getSelectedGameDirectories(settings, installation);

    if (!isCustom) {
      for (const directory of allDirectories) {
        const gameDirectory = getManagedGameDirectory(directory, game, installation);
        if (fs.existsSync(gameDirectory)) {
          shell.openPath(gameDirectory);
          return;
        }
      }
    } else {
      try {
        const gameInfo = findCustomGame(
          game,
          {
            downloadDirectory: allDirectories[0],
            additionalDirectories: allDirectories.slice(1),
          },
          installation?.executable
        );
        const directory = gameInfo?.launcher
          ? gameInfo.installPath
          : gameInfo?.executable
            ? path.dirname(gameInfo.executable)
            : null;
        if (
          typeof directory === "string" &&
          path.isAbsolute(directory) &&
          fs.existsSync(directory) &&
          fs.statSync(directory).isDirectory()
        ) {
          return shell.openPath(directory);
        }
      } catch (error) {
        console.error("Error reading games.json:", error);
      }
    }
  });

  // Get game image
  ipcMain.handle("get-game-image", async (_, game, type = "header") => {
    const settings = settingsManager.getSettings();
    if (!settings.downloadDirectory) return null;

    const allDirectories = [
      settings.downloadDirectory,
      ...(settings.additionalDirectories || []),
    ].filter(Boolean);
    const cacheKey = `${type}\0${game}\0${allDirectories.join("\0")}`;
    const cached = gameImagePathCache.get(cacheKey);
    if (cached) {
      gameImagePathCache.delete(cacheKey);
      gameImagePathCache.set(cacheKey, cached);
      const cachedBuffer = await tryReadFile(cached.filePath).catch(() => null);
      if (cachedBuffer) return cachedBuffer.toString("base64");
      gameImagePathCache.delete(cacheKey);
    }

    // Define search patterns
    const legacyPatterns = [
      "header.ascendara.jpg",
      "header.ascendara.png",
      "header.jpeg",
      "header.jpg",
      "header.png",
    ];
    let searchPatterns = [];

    if (type === "grid") {
      searchPatterns = ["grid.ascendara.jpg", "grid.ascendara.png", ...legacyPatterns];
    } else if (type === "hero") {
      searchPatterns = ["hero.ascendara.jpg", "hero.ascendara.png", ...legacyPatterns];
    } else if (type === "logo") {
      searchPatterns = ["logo.ascendara.png", "logo.ascendara.jpg"];
    } else {
      searchPatterns = legacyPatterns;
    }

    // 1. Search in games.json (Custom Games)
    const gameInfo = await findCustomGameAsync(game, settings);
    const customDir = await getCustomGameDirectoryAsync(gameInfo, settings);
    if (customDir && gameInfo.assetDirectory && type === "header") {
      searchPatterns = [
        ...searchPatterns,
        "hero.ascendara.jpg",
        "hero.ascendara.png",
        "grid.ascendara.jpg",
        "grid.ascendara.png",
      ];
    }
    if (
      customDir &&
      gameInfo.assetDirectory &&
      ["grid", "header"].includes(type) &&
      path.basename(game) === game
    ) {
      for (const directory of allDirectories) {
        for (const extension of [".jpg", ".png", ".jpeg"]) {
          const cover = path.join(directory, "games", `${game}.ascendara${extension}`);
          const buffer = await tryReadFile(cover).catch(() => null);
          if (buffer) {
            cacheResolvedImagePath(cacheKey, cover, game);
            return buffer.toString("base64");
          }
        }
      }
    }
    if (customDir) {
      try {
        for (const pattern of searchPatterns) {
          const p = path.join(customDir, pattern);
          const buffer = await tryReadFile(p);
          if (buffer) {
            if (isPrimaryAssetPattern(type, pattern)) {
              cacheResolvedImagePath(cacheKey, p, game);
            }
            return buffer.toString("base64");
          }
        }
      } catch (e) {}
    }
    if (gameInfo?.launcher || gameInfo?.assetDirectory) return null;

    // 2. Search in standard directories
    const sanitizedGame = sanitizeGameName(game);
    for (const dir of allDirectories) {
      const stdDir = path.join(dir, sanitizedGame);
      if (await pathExistsAsync(stdDir)) {
        for (const pattern of searchPatterns) {
          const p = path.join(stdDir, pattern);
          const buffer = await tryReadFile(p).catch(() => null);
          if (buffer) {
            if (isPrimaryAssetPattern(type, pattern)) {
              cacheResolvedImagePath(cacheKey, p, game);
            }
            return buffer.toString("base64");
          }
        }
      }
    }

    // 3. Fallback: "games" folder (For custom images)
    const centralGamesDir = path.join(settings.downloadDirectory, "games");
    if (await pathExistsAsync(centralGamesDir)) {
      const baseName = `${game}.ascendara`;
      const exts = [".jpg", ".png", ".jpeg"];
      for (const ext of exts) {
        const p = path.join(centralGamesDir, baseName + ext);
        const buffer = await tryReadFile(p).catch(() => null);
        if (buffer) {
          return buffer.toString("base64");
        }
      }
    }

    return null;
  });

  // Save game asset (grid, logo, hero images)
  ipcMain.handle("save-game-asset", async (_, gameName, filename, dataUrl) => {
    const settings = settingsManager.getSettings();
    if (!settings.downloadDirectory)
      return { success: false, error: "No download directory" };

    try {
      // Convert data URL to buffer
      const base64Data = dataUrl.replace(/^data:image\/\w+;base64,/, "");
      const buffer = Buffer.from(base64Data, "base64");

      const { dir: gameDir, error: dirError } = findGameAssetDirectory(
        gameName,
        settings
      );
      if (!gameDir) return { success: false, error: dirError };

      if (
        typeof filename !== "string" ||
        !/^(header|grid|hero|logo)\.ascendara\.(jpg|jpeg|png)$/.test(filename)
      ) {
        return { success: false, error: "Invalid asset filename" };
      }
      await fs.ensureDir(gameDir);

      // Delete old assets with same type (e.g., old grid.ascendara.jpg)
      const assetType = filename.split(".")[0]; // grid, logo, or hero
      const oldPatterns = [`${assetType}.ascendara.jpg`, `${assetType}.ascendara.png`];
      for (const pattern of oldPatterns) {
        const oldPath = path.join(gameDir, pattern);
        await fs.promises.unlink(oldPath).catch(error => {
          if (error.code !== "ENOENT") throw error;
        });
      }

      // Save new asset
      const assetPath = path.join(gameDir, filename);
      await fs.promises.writeFile(assetPath, buffer);
      invalidateGameImageCache(gameName);

      return { success: true, path: assetPath };
    } catch (error) {
      console.error("Error saving game asset:", error);
      return { success: false, error: error.message };
    }
  });

  // Save the Steam store cover as a game's library cover once it's linked to
  // a Steam App ID. Leaves an existing grid alone unless `force` is set.
  ipcMain.handle("save-steam-cover", async (_, gameName, appId, force = false) => {
    const settings = settingsManager.getSettings();
    if (!settings.downloadDirectory || !/^\d+$/.test(String(appId ?? ""))) return null;

    const { dir: gameDir } = findGameAssetDirectory(gameName, settings);
    if (gameDir && !force) {
      for (const name of ["grid.ascendara.jpg", "grid.ascendara.png"]) {
        if (await pathExistsAsync(path.join(gameDir, name))) return null;
      }
    }

    // Portrait library art first, the wide store header for older listings
    let buffer = null;
    for (const file of ["library_600x900_2x.jpg", "library_600x900.jpg", "header.jpg"]) {
      try {
        const response = await axios.get(
          `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/${file}`,
          { responseType: "arraybuffer", timeout: 10000 }
        );
        if (response.data?.byteLength) {
          buffer = Buffer.from(response.data);
          break;
        }
      } catch (e) {}
    }
    if (!buffer) return null;

    try {
      if (gameDir) {
        await fs.ensureDir(gameDir);
        for (const name of ["grid.ascendara.jpg", "grid.ascendara.png"]) {
          await fs.remove(path.join(gameDir, name));
        }
        await fs.promises.writeFile(path.join(gameDir, "grid.ascendara.jpg"), buffer);
      } else {
        // Not installed (e.g. a favorite): same spot custom covers use
        if (path.basename(gameName) !== gameName) return null;
        const centralDir = path.join(settings.downloadDirectory, "games");
        await fs.ensureDir(centralDir);
        await fs.promises.writeFile(
          path.join(centralDir, `${gameName}.ascendara.jpg`),
          buffer
        );
      }
    } catch (error) {
      console.error("[save-steam-cover] Error:", error);
      return null;
    }

    invalidateGameImageCache(gameName);
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) {
        win.webContents.send("game-assets-updated", { game: gameName, success: true });
      }
    });
    return buffer.toString("base64");
  });

  // Repair a missing header image for an installed game.
  // Looks up imgID from the local index, copies the image, or falls back to SteamGridDB.
  ipcMain.handle("repair-game-image", async (_, gameName) => {
    const settings = settingsManager.getSettings();
    if (!settings.downloadDirectory) return null;

    const sanitizedGame = sanitizeGameName(gameName);

    // Find game directory and its ascendara.json
    let gameDirectory = null;
    let gameInfo = null;
    const allDirectories = [
      settings.downloadDirectory,
      ...(settings.additionalDirectories || []),
    ].filter(Boolean);
    for (const dir of allDirectories) {
      const testDir = path.join(dir, sanitizedGame);
      const testInfoPath = path.join(testDir, `${sanitizedGame}.ascendara.json`);
      const rawInfo = await tryReadFile(testInfoPath).catch(() => null);
      if (rawInfo !== null) {
        gameDirectory = testDir;
        try {
          gameInfo = JSON.parse(rawInfo.toString("utf8"));
        } catch (e) {}
        break;
      }
    }

    if (!gameDirectory) return null;

    // Check if header image already exists (race condition guard)
    let files = [];
    try {
      files = await fs.promises.readdir(gameDirectory);
    } catch (e) {}
    const existingHeader = files.find(f => f.startsWith("header.ascendara"));
    if (existingHeader) {
      const buffer = await fs.promises.readFile(path.join(gameDirectory, existingHeader));
      return buffer.toString("base64");
    }

    const gameID = gameInfo?.gameID;
    let imageBuffer = null;
    let headerImagePath = null;

    // 1. Try local index: find imgID by matching gameID in ascendara_games.json
    if (settings.localIndex) {
      try {
        const lookup = await getLocalIndexImgIdLookupAsync(settings.localIndex);
        if (lookup) {
          let imgID = null;
          if (gameID) {
            imgID = lookup.byGameId.get(gameID) || null;
          }
          if (!imgID) {
            imgID = lookup.byLowerName.get(gameName.toLowerCase()) || null;
          }
          if (imgID) {
            const localImagePath = path.join(settings.localIndex, "imgs", `${imgID}.jpg`);
            const localBuffer = await tryReadFile(localImagePath).catch(() => null);
            if (localBuffer) {
              imageBuffer = localBuffer;
              headerImagePath = path.join(gameDirectory, "header.ascendara.jpg");
              await fs.promises.writeFile(headerImagePath, imageBuffer);
              invalidateGameImageCache(gameName);
              console.log(
                `[repair-game-image] Restored header from local index for: ${gameName}`
              );
            }
          }
        }
      } catch (e) {
        console.warn(
          `[repair-game-image] Local index lookup failed for ${gameName}:`,
          e.message
        );
      }
    }

    // 2. SteamGridDB fallback
    if (!imageBuffer) {
      try {
        const steamGridHeader = await steamgrid.getHeaderUrl(gameName);
        if (steamGridHeader?.url) {
          const response = await axios({
            url: steamGridHeader.url,
            method: "GET",
            responseType: "arraybuffer",
            timeout: 10000,
          });
          imageBuffer = Buffer.from(response.data);
          const mimeType = response.headers["content-type"] || "image/jpeg";
          const ext = getExtensionFromMimeType(mimeType);
          headerImagePath = path.join(gameDirectory, `header.ascendara${ext}`);
          await fs.promises.writeFile(headerImagePath, imageBuffer);
          invalidateGameImageCache(gameName);
          console.log(
            `[repair-game-image] Restored header from SteamGridDB for: ${gameName}`
          );
        }
      } catch (e) {
        console.warn(
          `[repair-game-image] SteamGridDB fallback failed for ${gameName}:`,
          e.message
        );
      }
    }

    if (imageBuffer) {
      return imageBuffer.toString("base64");
    }
    return null;
  });

  // Create game shortcut handler
  ipcMain.handle("create-game-shortcut", async (_, game) => {
    if (isWindows) {
      return await createGameShortcut(game);
    }
    if (process.platform === "darwin") {
      return createMacGameShortcut(game, path.join(os.homedir(), "Desktop"));
    }
    if (isLinux) {
      return createLinuxGameShortcut(game, linuxShortcuts.desktopDirectory());
    }
    return false;
  });

  // Create start menu shortcut handler
  ipcMain.handle("create-start-menu-shortcut", async (_, game) => {
    if (isWindows) {
      return await createStartMenuShortcut(game);
    }
    if (process.platform === "darwin") {
      return createMacGameShortcut(
        game,
        path.join(os.homedir(), "Applications", "Ascendara")
      );
    }
    if (isLinux) {
      return createLinuxGameShortcut(game, linuxShortcuts.applicationsDirectory());
    }
    return false;
  });

  // Get/Set game executables
  ipcMain.handle("get-game-executables", (_, game, isCustom = false) => {
    const settings = settingsManager.getSettings();
    try {
      if (!settings.downloadDirectory) return [];

      if (isCustom) {
        const gameInfo = findCustomGame(game, settings);
        if (!gameInfo) return [];
        return gameInfo.executables || (gameInfo.executable ? [gameInfo.executable] : []);
      }

      const allDirectories = [
        settings.downloadDirectory,
        ...(settings.additionalDirectories || []),
      ];
      for (const directory of allDirectories) {
        const gameInfoPath = path.join(
          directory,
          sanitizeGameName(game),
          `${sanitizeGameName(game)}.ascendara.json`
        );
        if (fs.existsSync(gameInfoPath)) {
          const gameInfo = JSON.parse(fs.readFileSync(gameInfoPath, "utf8"));
          return (
            gameInfo.executables || (gameInfo.executable ? [gameInfo.executable] : [])
          );
        }
      }

      return [];
    } catch (error) {
      console.error("Error getting game executables:", error);
      return [];
    }
  });

  ipcMain.handle("set-game-executables", (_, game, executables, isCustom = false) => {
    const settings = settingsManager.getSettings();
    try {
      if (
        !settings.downloadDirectory ||
        !Array.isArray(executables) ||
        executables.length === 0
      ) {
        return false;
      }

      if (isCustom) {
        for (const directory of [
          settings.downloadDirectory,
          ...(settings.additionalDirectories || []),
        ].filter(Boolean)) {
          const gamesPath = path.join(directory, "games.json");
          if (!fs.existsSync(gamesPath)) continue;
          const gamesData = JSON.parse(fs.readFileSync(gamesPath, "utf8"));
          const gameIndex = gamesData.games.findIndex(
            g => g.game === game && !g._isDeleted
          );
          if (gameIndex === -1) continue;
          gamesData.games[gameIndex].executable = executables[0];
          gamesData.games[gameIndex].executables = executables;
          fs.writeFileSync(gamesPath, JSON.stringify(gamesData, null, 2));
          return true;
        }
        return false;
      }

      const allDirectories = [
        settings.downloadDirectory,
        ...(settings.additionalDirectories || []),
      ];
      for (const directory of allDirectories) {
        const gameInfoPath = path.join(
          directory,
          sanitizeGameName(game),
          `${sanitizeGameName(game)}.ascendara.json`
        );
        if (fs.existsSync(gameInfoPath)) {
          const gameInfo = JSON.parse(fs.readFileSync(gameInfoPath, "utf8"));
          gameInfo.executable = executables[0];
          gameInfo.executables = executables;
          // A recommended executable never replaces one the player chose
          gameInfo.executableUserSet = true;
          fs.writeFileSync(gameInfoPath, JSON.stringify(gameInfo, null, 2));
          return true;
        }
      }

      return false;
    } catch (error) {
      console.error("Error setting game executables:", error);
      return false;
    }
  });

  // Launch commands
  ipcMain.handle("get-launch-commands", (_, game, isCustom = false) => {
    const settings = settingsManager.getSettings();
    try {
      if (!settings.downloadDirectory) return null;

      if (isCustom) {
        const gamesPath = path.join(settings.downloadDirectory, "games.json");
        if (!fs.existsSync(gamesPath)) return null;
        const gamesData = JSON.parse(fs.readFileSync(gamesPath, "utf8"));
        const gameInfo = gamesData.games.find(g => g.game === game);
        return gameInfo?.launchCommands || null;
      }

      const allDirectories = [
        settings.downloadDirectory,
        ...(settings.additionalDirectories || []),
      ];
      const sanitizedGame = sanitizeGameName(game);

      for (const directory of allDirectories) {
        const gameInfoPath = path.join(
          directory,
          sanitizedGame,
          `${sanitizedGame}.ascendara.json`
        );
        if (fs.existsSync(gameInfoPath)) {
          const gameInfo = JSON.parse(fs.readFileSync(gameInfoPath, "utf8"));
          return gameInfo.launchCommands || null;
        }
      }

      return null;
    } catch (error) {
      console.error("Error getting launch commands:", error);
      return null;
    }
  });

  ipcMain.handle("save-launch-commands", (_, game, launchCommands, isCustom = false) => {
    const settings = settingsManager.getSettings();
    try {
      if (!settings.downloadDirectory) return false;

      if (isCustom) {
        const gamesPath = path.join(settings.downloadDirectory, "games.json");
        if (!fs.existsSync(gamesPath)) return false;
        const gamesData = JSON.parse(fs.readFileSync(gamesPath, "utf8"));
        const gameIndex = gamesData.games.findIndex(g => g.game === game);
        if (gameIndex === -1) return false;
        gamesData.games[gameIndex].launchCommands = launchCommands;
        fs.writeFileSync(gamesPath, JSON.stringify(gamesData, null, 2));
        return true;
      }

      const allDirectories = [
        settings.downloadDirectory,
        ...(settings.additionalDirectories || []),
      ];
      const sanitizedGame = sanitizeGameName(game);

      for (const directory of allDirectories) {
        const gameInfoPath = path.join(
          directory,
          sanitizedGame,
          `${sanitizedGame}.ascendara.json`
        );
        if (fs.existsSync(gameInfoPath)) {
          const gameInfo = JSON.parse(fs.readFileSync(gameInfoPath, "utf8"));
          gameInfo.launchCommands = launchCommands;
          fs.writeFileSync(gameInfoPath, JSON.stringify(gameInfo, null, 2));
          return true;
        }
      }

      return false;
    } catch (error) {
      console.error("Error saving launch commands:", error);
      return false;
    }
  });

  // Per-game macOS compatibility overrides (macRunner, highballRenderer)
  const MAC_COMPAT_KEYS = ["macRunner", "highballRenderer"];
  const findGameInfoFile = (game, isCustom) => {
    const settings = settingsManager.getSettings();
    const directories = [
      settings.downloadDirectory,
      ...(settings.additionalDirectories || []),
    ].filter(Boolean);
    for (const directory of directories) {
      if (isCustom) {
        const gamesPath = path.join(directory, "games.json");
        if (!fs.existsSync(gamesPath)) continue;
        const data = JSON.parse(fs.readFileSync(gamesPath, "utf8"));
        const entry = (data.games || []).find(g => g.game === game && !g._isDeleted);
        if (entry) return { file: gamesPath, data, entry };
      } else {
        const sanitizedGame = sanitizeGameName(game);
        const file = path.join(
          directory,
          sanitizedGame,
          `${sanitizedGame}.ascendara.json`
        );
        if (fs.existsSync(file)) {
          const data = JSON.parse(fs.readFileSync(file, "utf8"));
          return { file, data, entry: data };
        }
      }
    }
    return null;
  };

  ipcMain.handle("get-mac-compat-overrides", (_, game, isCustom = false) => {
    try {
      const found = findGameInfoFile(game, isCustom);
      return {
        macRunner: found?.entry.macRunner || "auto",
        highballRenderer: found?.entry.highballRenderer || "auto",
      };
    } catch (error) {
      console.error("Error reading compatibility overrides:", error);
      return { macRunner: "auto", highballRenderer: "auto" };
    }
  });

  ipcMain.handle("set-mac-compat-override", (_, game, key, value, isCustom = false) => {
    if (!MAC_COMPAT_KEYS.includes(key)) return false;
    try {
      const found = findGameInfoFile(game, isCustom);
      if (!found) return false;
      if (!value || value === "auto") delete found.entry[key];
      else found.entry[key] = value;
      fs.writeFileSync(found.file, JSON.stringify(found.data, null, 2));
      return true;
    } catch (error) {
      console.error("Error saving compatibility override:", error);
      return false;
    }
  });

  // Required libraries
  ipcMain.handle("required-libraries", async (_, game) => {
    const settings = settingsManager.getSettings();
    if (!settings.downloadDirectory) return;
    const gameLibsPath = path.join(settings.downloadDirectory, game, "_CommonRedist");
    shell.openPath(gameLibsPath);
  });

  // Check file exists
  ipcMain.handle("check-file-exists", async (_, execPath) => {
    try {
      const settings = settingsManager.getSettings();
      if (!settings.downloadDirectory) return false;

      const executable = path.isAbsolute(execPath)
        ? execPath
        : path.join(settings.downloadDirectory, execPath);

      return fs.existsSync(executable);
    } catch (error) {
      console.error("Error checking executable:", error);
      return false;
    }
  });

  // Is Steam running
  ipcMain.handle("is-steam-running", () => isSteamProcessRunning());

  // Launch game (legacy handler)
  ipcMain.handle("launch-game", async (_, game) => {
    const settings = settingsManager.getSettings();
    try {
      const gameData = settings.games?.[game];

      await validateGameExecutable(gameData);

      const gameProcess = spawn(gameData.executable, [], {
        cwd: path.dirname(gameData.executable),
      });

      let hasError = false;

      gameProcess.once("spawn", () => {
        setPlayingActivity(game, `pc:${game}`, { mature: isMatureGame(gameData) });
      });

      gameProcess.on("error", async error => {
        hasError = true;
        updateDiscordRPCToLibrary(`pc:${game}`);
        await dialog.showMessageBox(BrowserWindow.getFocusedWindow(), {
          type: "error",
          title: "Game Launch Error",
          message: `Failed to launch game: ${error.message}`,
          buttons: ["OK"],
        });
        console.error("Game process error:", error);
      });

      gameProcess.on("close", code => {
        showWindow();
        updateDiscordRPCToLibrary(`pc:${game}`);
        if (code !== 0) {
          console.log(`Game process exited with code ${code}`);
        }
      });

      await new Promise(resolve => setTimeout(resolve, 500));

      if (!hasError) {
        hideWindow();
      }

      return true;
    } catch (error) {
      await dialog.showMessageBox(BrowserWindow.getFocusedWindow(), {
        type: "error",
        title: "Game Launch Error",
        message: `Failed to launch game: ${error.message}`,
        buttons: ["OK"],
      });
      console.error("Error launching game:", error);
      return false;
    }
  });

  // Restore cloud game data (playTime, launchCount, etc.) to a game's JSON file
  ipcMain.handle("restore-cloud-game-data", async (_, gameName, cloudData) => {
    const settings = settingsManager.getSettings();
    try {
      if (!settings.downloadDirectory) {
        return { success: false, error: "Download directory not set" };
      }

      const sanitizedGame = sanitizeGameName(gameName);
      const allDirectories = [
        settings.downloadDirectory,
        ...(settings.additionalDirectories || []),
      ];

      // Merge helpers — mirror cloud-upload semantics (Math.max on numeric
      // counters) so that restoring after a local play session never loses
      // progress. The client's upload path already uses max-merge, so this
      // keeps local <-> cloud consistent in both directions.
      const mergeNumber = (localVal, cloudVal) => {
        const l = typeof localVal === "number" ? localVal : 0;
        const c = typeof cloudVal === "number" ? cloudVal : 0;
        return Math.max(l, c);
      };
      const mergeLastPlayed = (localVal, cloudVal) => {
        // Prefer the newer ISO timestamp (or the one that parses)
        const lt = localVal ? new Date(localVal).getTime() : 0;
        const ct = cloudVal ? new Date(cloudVal).getTime() : 0;
        if (!lt && !ct) return localVal || cloudVal || null;
        return lt >= ct ? localVal : cloudVal;
      };

      // First, try to find the game in regular game folders
      let gameInfoPath = null;
      for (const directory of allDirectories) {
        // Try with sanitized name
        let testPath = path.join(
          directory,
          sanitizedGame,
          `${sanitizedGame}.ascendara.json`
        );
        if (fs.existsSync(testPath)) {
          gameInfoPath = testPath;
          break;
        }
        // Also try with original name (in case folder name wasn't sanitized)
        testPath = path.join(directory, gameName, `${gameName}.ascendara.json`);
        if (fs.existsSync(testPath)) {
          gameInfoPath = testPath;
          break;
        }
      }

      // If found in regular games, update the JSON file
      if (gameInfoPath) {
        const gameData = JSON.parse(await fs.promises.readFile(gameInfoPath, "utf8"));

        if (cloudData.playTime !== undefined) {
          gameData.playTime = mergeNumber(gameData.playTime, cloudData.playTime);
        }
        if (cloudData.launchCount !== undefined) {
          gameData.launchCount = mergeNumber(gameData.launchCount, cloudData.launchCount);
        }
        if (cloudData.lastPlayed !== undefined) {
          gameData.lastPlayed = mergeLastPlayed(
            gameData.lastPlayed,
            cloudData.lastPlayed
          );
        }
        if (cloudData.favorite !== undefined) {
          // Favorite is a boolean — OR-merge so user's favorite flag is never lost
          gameData.favorite = !!(gameData.favorite || cloudData.favorite);
        }

        await fs.promises.writeFile(
          gameInfoPath,
          JSON.stringify(gameData, null, 4),
          "utf8"
        );

        console.log(`Restored cloud data for ${gameName} (regular game):`, {
          playTime: gameData.playTime,
          launchCount: gameData.launchCount,
        });

        return { success: true };
      }

      // If not found in regular games, check custom games in games.json
      const gamesFilePath = path.join(settings.downloadDirectory, "games.json");
      if (fs.existsSync(gamesFilePath)) {
        const gamesData = JSON.parse(await fs.promises.readFile(gamesFilePath, "utf8"));

        // Find the game by name (case-insensitive)
        const gameIndex = gamesData.games?.findIndex(
          g => g.game?.toLowerCase() === gameName.toLowerCase()
        );

        if (gameIndex !== -1) {
          const target = gamesData.games[gameIndex];
          // Merge the custom game data (max-merge for counters)
          if (cloudData.playTime !== undefined) {
            target.playTime = mergeNumber(target.playTime, cloudData.playTime);
          }
          if (cloudData.launchCount !== undefined) {
            target.launchCount = mergeNumber(target.launchCount, cloudData.launchCount);
          }
          if (cloudData.lastPlayed !== undefined) {
            target.lastPlayed = mergeLastPlayed(target.lastPlayed, cloudData.lastPlayed);
          }
          if (cloudData.favorite !== undefined) {
            target.favorite = !!(target.favorite || cloudData.favorite);
          }

          await fs.promises.writeFile(
            gamesFilePath,
            JSON.stringify(gamesData, null, 4),
            "utf8"
          );

          console.log(`Restored cloud data for ${gameName} (custom game):`, {
            playTime: cloudData.playTime,
            launchCount: cloudData.launchCount,
          });

          return { success: true };
        }
      }

      return { success: false, error: "Game not found" };
    } catch (error) {
      console.error("Error restoring cloud game data:", error);
      return { success: false, error: error.message };
    }
  });

  // Online-Fix IPC handlers
  ipcMain.handle("onlinefix-detect", async (_, game, isCustom = false) => {
    try {
      const settings = settingsManager.getSettings();
      let gameDir = null;
      let executable = null;
      if (!isCustom) {
        for (const dir of [
          settings.downloadDirectory,
          ...(settings.additionalDirectories || []),
        ].filter(Boolean)) {
          const p = path.join(dir, sanitizeGameName(game));
          if (fs.existsSync(p)) {
            gameDir = p;
            try {
              const gi = JSON.parse(
                fs.readFileSync(
                  path.join(p, `${sanitizeGameName(game)}.ascendara.json`),
                  "utf8"
                )
              );
              executable = gi.executable || null;
            } catch {}
            break;
          }
        }
      } else {
        const info = findCustomGame(game, settings);
        gameDir = info?.executable ? path.dirname(info.executable) : null;
        executable = info?.executable || null;
      }
      if (!gameDir) return { success: false, error: "Game directory not found" };
      const result = await parseOnlineFix(gameDir, { executable });
      if (result) {
        // Preserve user's useProtonDirect choice if they had one
        let existing = null;
        try {
          if (!isCustom) {
            for (const dir of [
              settings.downloadDirectory,
              ...(settings.additionalDirectories || []),
            ].filter(Boolean)) {
              const p = path.join(
                dir,
                sanitizeGameName(game),
                `${sanitizeGameName(game)}.ascendara.json`
              );
              if (fs.existsSync(p)) {
                existing = JSON.parse(fs.readFileSync(p, "utf8")).onlineFix;
                break;
              }
            }
          } else {
            existing = findCustomGame(game, settings)?.onlineFix || null;
          }
        } catch {}
        if (existing && typeof existing.useProtonDirect === "boolean") {
          result.useProtonDirect = existing.useProtonDirect;
        }
      }
      return { success: true, onlineFix: result };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle("onlinefix-get", async (_, game, isCustom = false) => {
    try {
      const settings = settingsManager.getSettings();
      if (!isCustom) {
        for (const dir of [
          settings.downloadDirectory,
          ...(settings.additionalDirectories || []),
        ].filter(Boolean)) {
          const p = path.join(
            dir,
            sanitizeGameName(game),
            `${sanitizeGameName(game)}.ascendara.json`
          );
          if (fs.existsSync(p)) {
            return JSON.parse(fs.readFileSync(p, "utf8")).onlineFix || null;
          }
        }
      } else {
        return findCustomGame(game, settings)?.onlineFix || null;
      }
      return null;
    } catch {
      return null;
    }
  });

  ipcMain.handle("onlinefix-set", async (_, game, isCustom, onlineFix) => {
    try {
      const settings = settingsManager.getSettings();
      if (!isCustom) {
        for (const dir of [
          settings.downloadDirectory,
          ...(settings.additionalDirectories || []),
        ].filter(Boolean)) {
          const p = path.join(
            dir,
            sanitizeGameName(game),
            `${sanitizeGameName(game)}.ascendara.json`
          );
          if (fs.existsSync(p)) {
            const data = JSON.parse(fs.readFileSync(p, "utf8"));
            if (onlineFix) data.onlineFix = onlineFix;
            else delete data.onlineFix;
            fs.writeFileSync(p, JSON.stringify(data, null, 2));
            return { success: true };
          }
        }
      } else {
        const gamesPath = path.join(settings.downloadDirectory, "games.json");
        const data = JSON.parse(fs.readFileSync(gamesPath, "utf8"));
        const idx = data.games.findIndex(g => g.game === game && !g._isDeleted);
        if (idx === -1) return { success: false, error: "Custom game not found" };
        if (onlineFix) data.games[idx].onlineFix = onlineFix;
        else delete data.games[idx].onlineFix;
        fs.writeFileSync(gamesPath, JSON.stringify(data, null, 2));
        return { success: true };
      }
      return { success: false, error: "Game config not found" };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // Moving a game between library directories. Shortcuts the user already has
  // point at the old folder, so each one is written again for the new one.
  require("./gameMove").registerGameMoveHandlers({
    isGameRunning: game => runGameProcesses.has(game),
    isDownloading: folder =>
      require("../downloads/downloads").getDownloadProcesses().has(folder),
    refreshShortcuts: async gameInfo => {
      const name = gameInfo.game || gameInfo.name;
      if (!name) return;
      if (isWindows) {
        if (fs.existsSync(path.join(os.homedir(), "Desktop", `${name}.lnk`))) {
          await createGameShortcut(gameInfo);
        }
        if (fs.existsSync(path.join(getStartMenuProgramsDirectory(), `${name}.lnk`))) {
          await createStartMenuShortcut(gameInfo);
        }
      } else if (isLinux) {
        for (const directory of [
          linuxShortcuts.desktopDirectory(),
          linuxShortcuts.applicationsDirectory(),
        ]) {
          if (linuxShortcuts.deleteLinuxShortcut(name, directory)) {
            await createLinuxGameShortcut(gameInfo, directory);
          }
        }
      }
    },
  });
}

// Library game sessions live only in this process, so quitting mid-game would
// orphan the helper and lose the live session and Stop control.
const hasRunningGames = () => runGameProcesses.size > 0;

module.exports = {
  registerGameHandlers,
  hasRunningGames,
  createGameShortcut,
  createStartMenuShortcut,
  validateGameExecutable,
  findGameAssetDirectory,
  findCustomGame,
  findCustomGameAsync,
  getCustomGameDirectory,
  getCustomGameDirectoryAsync,
  invalidateGameImageCache,
  clearArtworkCaches,
};
