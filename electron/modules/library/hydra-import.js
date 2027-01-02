// Moves a Hydra Launcher user's installed games and download sources over.
// Hydra keeps everything in a LevelDB database in its userData folder, under
// "!games!<shop>:<objectId>", "!downloads!<shop>:<objectId>" and
// "!downloadSources!<id>" (abstract-level sublevel keys, JSON values).
const fs = require("fs-extra");
const os = require("os");
const path = require("path");
const { readLevelDB } = require("./leveldb-reader");
const {
  createImportBatch,
  mapConcurrent,
  ensureImportedAssets,
} = require("./launcher-import");

const ASSET_CONCURRENCY = 4;

const PREFIXES = {
  games: "!games!",
  downloads: "!downloads!",
  sources: "!downloadSources!",
};

// Hydra 5 (the native rewrite) keeps its data in "hydralauncher-native", copied
// from the Electron app's folder on first run, so it's the newer one when both
// exist. The Electron app's folder is named after its package name; "Hydra"
// covers builds that use the product name instead. The installer and portable builds
// share %APPDATA% on Windows; on Linux the AppImage, deb and rpm builds use
// ~/.config and the Snap build keeps its own.
function hydraDatabaseCandidates(
  platform = process.platform,
  env = process.env,
  home = os.homedir()
) {
  const join = (platform === "win32" ? path.win32 : path.posix).join;
  const roots =
    platform === "win32"
      ? [env.APPDATA || join(home, "AppData", "Roaming")]
      : platform === "darwin"
        ? [join(home, "Library", "Application Support")]
        : [
            env.XDG_CONFIG_HOME || join(home, ".config"),
            join(home, "snap", "hydralauncher", "current", ".config"),
          ];
  return roots.flatMap(root =>
    ["hydralauncher-native", "hydralauncher", "Hydra"].map(name =>
      join(root, name, "hydra-db")
    )
  );
}

async function findHydraDatabase(candidates = hydraDatabaseCandidates()) {
  for (const candidate of candidates) {
    if (await fs.pathExists(path.join(candidate, "CURRENT"))) return candidate;
  }
  return null;
}

async function readHydraData(database) {
  const { entries, unreadable } = await readLevelDB(database, key =>
    Object.values(PREFIXES).some(prefix => key.startsWith(prefix))
  );
  // Hydra is still running and holds its newest writes locked (Windows)
  const data = {
    games: [],
    downloads: new Map(),
    sources: [],
    locked: unreadable.length > 0,
  };
  for (const [key, value] of entries) {
    let parsed;
    try {
      parsed = JSON.parse(value.toString("utf8"));
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object") continue;
    if (key.startsWith(PREFIXES.games)) data.games.push(parsed);
    else if (key.startsWith(PREFIXES.downloads))
      data.downloads.set(key.slice(PREFIXES.downloads.length), parsed);
    else data.sources.push(parsed);
  }
  return data;
}

function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative && !relative.startsWith("..") && !path.isAbsolute(relative);
}

async function isFile(file) {
  try {
    return (await fs.stat(file)).isFile();
  } catch {
    return false;
  }
}

// Installed Hydra games as launcher-import candidates. Games without an
// executable on disk are library entries only and can't be launched from here.
async function hydraCandidates(data) {
  const candidates = [];
  let notInstalled = 0;
  for (const game of data.games) {
    if (game.isDeleted || typeof game.title !== "string" || !game.title.trim()) continue;
    const executable =
      typeof game.executablePath === "string" && path.isAbsolute(game.executablePath)
        ? path.resolve(game.executablePath)
        : null;
    if (!executable || !(await isFile(executable))) {
      notInstalled++;
      continue;
    }
    const id = `${game.shop}:${game.objectId}`;
    const download = data.downloads.get(id);
    const downloadFolder =
      download?.downloadPath && download?.folderName
        ? path.join(download.downloadPath, download.folderName)
        : null;
    const lastPlayed = game.lastTimePlayed ? new Date(game.lastTimePlayed) : null;
    const playedSeconds = Math.floor((Number(game.playTimeInMilliseconds) || 0) / 1000);
    candidates.push({
      game: game.title.trim(),
      launcher: "hydra",
      launcherId: id,
      installPath:
        downloadFolder && isInside(downloadFolder, executable)
          ? downloadFolder
          : path.dirname(executable),
      executable,
      executables: [executable],
      // Not timed by Ascendara, so it's a local adjustment rather than tracked
      // playtime, and stays off Ascend
      ...(playedSeconds > 0 ? { playTimeAdjustment: playedSeconds } : {}),
      ...(lastPlayed && !isNaN(lastPlayed)
        ? { lastPlayed: lastPlayed.toISOString() }
        : {}),
      ...(game.favorite ? { favorite: true } : {}),
    });
  }
  return { candidates, notInstalled };
}

function hydraSources(data) {
  const seen = new Set();
  return data.sources
    .filter(source => {
      if (typeof source.url !== "string" || seen.has(source.url)) return false;
      try {
        if (!["http:", "https:"].includes(new URL(source.url).protocol)) return false;
      } catch {
        return false;
      }
      seen.add(source.url);
      return true;
    })
    .map(source => ({
      id: source.id,
      name: source.name || new URL(source.url).hostname,
      url: source.url,
      gamesCount: Number(source.downloadCount) || null,
    }));
}

async function detectHydra({ database: databaseOverride } = {}) {
  const database = databaseOverride || (await findHydraDatabase());
  if (!database) return { found: false };
  const data = await readHydraData(database);
  if (data.locked) return { found: true, running: true };
  const { candidates, notInstalled } = await hydraCandidates(data);
  return {
    found: true,
    games: candidates.map(candidate => candidate.game),
    notInstalled,
    sources: hydraSources(data),
  };
}

async function importHydraGames(
  settings,
  {
    database: databaseOverride,
    downloadAssets = ensureImportedAssets,
    onAssetsUpdated = () => {},
    io = fs,
  } = {}
) {
  if (!settings.downloadDirectory) return { success: false, error: "directoryRequired" };
  const database = databaseOverride || (await findHydraDatabase());
  if (!database) return { success: false, error: "notFound" };
  const data = await readHydraData(database);
  if (data.locked) return { success: false, error: "hydraRunning" };
  const { candidates } = await hydraCandidates(data);
  const result = { success: true, imported: 0, skipped: 0, failed: 0 };
  const added = [];
  if (candidates.length) {
    const batch = await createImportBatch(settings, io);
    try {
      for (const candidate of candidates) {
        try {
          const { status, record } = await batch.save(candidate);
          result[status === "added" ? "imported" : "skipped"]++;
          if (status === "added") added.push(record);
        } catch {
          result.failed++;
        }
      }
    } finally {
      await batch.flush();
    }
  }
  // Artwork can take a while; fetch it after reporting back
  if (added.length) {
    void mapConcurrent(added, ASSET_CONCURRENCY, async record => {
      try {
        await downloadAssets(record);
        onAssetsUpdated(record.game);
      } catch {
        // The library retries missing artwork when the game is shown
      }
    });
  }
  return result;
}

function registerHydraImportHandlers() {
  const { ipcMain, BrowserWindow } = require("electron");
  const { getSettingsManager } = require("../core/settings");
  ipcMain.handle("hydra-import-detect", async () => {
    try {
      return await detectHydra();
    } catch (error) {
      console.error("[hydra-import] Detection failed:", error);
      return { found: false };
    }
  });
  ipcMain.handle("hydra-import-games", async () => {
    try {
      return await importHydraGames(structuredClone(getSettingsManager().getSettings()), {
        onAssetsUpdated: game => {
          for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed())
              win.webContents.send("game-assets-updated", { game, success: true });
          }
        },
      });
    } catch (error) {
      console.error("[hydra-import] Import failed:", error);
      return { success: false, error: "failed" };
    }
  });
}

module.exports = {
  hydraDatabaseCandidates,
  findHydraDatabase,
  readHydraData,
  hydraCandidates,
  hydraSources,
  detectHydra,
  importHydraGames,
  registerHydraImportHandlers,
};
