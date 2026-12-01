// Moves a Playnite user's installed games and playtime over. Playnite keeps its
// library in LiteDB files in a "library" folder; games.db has one document per
// game, with field names as in Playnite's Game model (Name, Playtime in
// seconds, GameActions, ...). Playnite is Windows-only and opens the file
// exclusively, so it can only be read while Playnite is closed.
const fs = require("fs-extra");
const os = require("os");
const path = require("path");
const { readLiteDB } = require("./litedb-reader");
const { saveImportedGame, sameGame, ensureImportedAssets } = require("./launcher-import");

const LOCKED_CODES = new Set(["EBUSY", "EPERM", "EACCES"]);

function expandPlayniteFolder(value, env) {
  return value.replace(/%AppData%/gi, env.APPDATA || "");
}

// The installed build keeps its data in %APPDATA%\Playnite, where config.json
// may point the library somewhere else. Portable builds keep everything next
// to Playnite.exe, which we can't find on our own.
async function playniteDatabaseCandidates(env = process.env, home = os.homedir()) {
  const root = path.join(
    env.APPDATA || path.join(home, "AppData", "Roaming"),
    "Playnite"
  );
  const candidates = [];
  try {
    const config = JSON.parse(await fs.readFile(path.join(root, "config.json"), "utf8"));
    const custom =
      typeof config?.DatabasePath === "string" ? config.DatabasePath.trim() : "";
    if (custom && !/\{PlayniteDir\}/i.test(custom)) {
      const expanded = expandPlayniteFolder(custom, env);
      if (path.win32.isAbsolute(expanded)) candidates.push(expanded);
    }
  } catch {
    // No config, or Playnite isn't installed
  }
  candidates.push(path.join(root, "library"));
  return candidates;
}

async function findPlayniteDatabase(candidates) {
  if (!candidates) {
    if (process.platform !== "win32") return null;
    candidates = await playniteDatabaseCandidates();
  }
  for (const candidate of candidates) {
    if (await fs.pathExists(path.join(candidate, "games.db"))) return candidate;
  }
  return null;
}

async function readPlayniteData(database) {
  try {
    const { documents } = await readLiteDB(path.join(database, "games.db"));
    return {
      games: documents.filter(game => typeof game?.Name === "string"),
      locked: false,
    };
  } catch (error) {
    if (LOCKED_CODES.has(error?.code)) return { games: [], locked: true };
    throw error;
  }
}

async function isFile(file) {
  try {
    return (await fs.stat(file)).isFile();
  } catch {
    return false;
  }
}

const playtimeOf = game => Math.max(0, Math.floor(Number(game.Playtime) || 0));

// The executable a game's play action runs, with Playnite's {InstallDir}
// filled in. Actions that open a URL, run an emulator, or use other variables
// can't be launched from Ascendara.
// LiteDB stores enums by name; File is GameActionType 0
const isFileAction = action => [undefined, null, "File", 0].includes(action?.Type);

function playActionPath(game) {
  const actions = (Array.isArray(game.GameActions) ? game.GameActions : []).filter(
    item => item && isFileAction(item)
  );
  const action = actions.find(item => item.IsPlayAction) || actions[0];
  if (typeof action?.Path !== "string" || !action.Path.trim()) return null;
  const installDir =
    typeof game.InstallDirectory === "string" ? game.InstallDirectory : "";
  let target = action.Path.trim().replace(/\{InstallDir\}/gi, installDir);
  if (/\{[A-Za-z]+\}/.test(target)) return null;
  if (!path.isAbsolute(target) && installDir) target = path.join(installDir, target);
  return path.isAbsolute(target) ? path.resolve(target) : null;
}

// Installed Playnite games Ascendara can launch, as launcher-import candidates.
// Games launched by a Playnite library plugin (Steam, Epic, ...) have no
// executable of their own; they only bring their playtime over.
async function playniteCandidates(games) {
  const candidates = [];
  let notLaunchable = 0;
  for (const game of games) {
    if (!game.IsInstalled || !game.Name.trim()) continue;
    const executable = playActionPath(game);
    if (!executable || !(await isFile(executable))) {
      notLaunchable++;
      continue;
    }
    const lastPlayed = game.LastActivity instanceof Date ? game.LastActivity : null;
    const playtime = playtimeOf(game);
    candidates.push({
      game: game.Name.trim(),
      launcher: "playnite",
      launcherId: game._id,
      installPath:
        typeof game.InstallDirectory === "string" &&
        path.isAbsolute(game.InstallDirectory)
          ? path.resolve(game.InstallDirectory)
          : path.dirname(executable),
      executable,
      executables: [executable],
      // Not timed by Ascendara, so it's a local adjustment rather than tracked
      // playtime, and stays off Ascend
      ...(playtime > 0 ? { playTimeAdjustment: playtime } : {}),
      ...(lastPlayed && !isNaN(lastPlayed)
        ? { lastPlayed: lastPlayed.toISOString() }
        : {}),
      ...(game.Favorite ? { favorite: true } : {}),
    });
  }
  return { candidates, notLaunchable };
}

// Playnite playtime by game, for games that have some
function playniteTimes(games) {
  return games
    .filter(game => game.Name.trim() && playtimeOf(game) > 0)
    .map(game => ({ game: game.Name.trim(), seconds: playtimeOf(game) }));
}

function libraryDirectories(settings) {
  return [
    ...new Set(
      [settings.downloadDirectory, ...(settings.additionalDirectories || [])].filter(
        Boolean
      )
    ),
  ];
}

// Ascendara games that already exist, each with a save that writes it back
function libraryEntries(settings, io) {
  const entries = [];
  for (const directory of libraryDirectories(settings)) {
    const gamesFile = path.join(directory, "games.json");
    if (io.existsSync(gamesFile)) {
      const data = JSON.parse(io.readFileSync(gamesFile, "utf8"));
      for (const game of Array.isArray(data.games) ? data.games : []) {
        if (game._isDeleted) continue;
        entries.push({
          game,
          save: () => io.writeFileSync(gamesFile, JSON.stringify(data, null, 2)),
        });
      }
    }
    if (!io.existsSync(directory)) continue;
    for (const entry of io.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const file = path.join(directory, entry.name, `${entry.name}.ascendara.json`);
      if (!io.existsSync(file)) continue;
      const game = JSON.parse(io.readFileSync(file, "utf8"));
      if (game._isDeleted) continue;
      entries.push({
        game,
        save: () => io.writeFileSync(file, JSON.stringify(game, null, 2)),
      });
    }
  }
  return entries;
}

// Gives matching Ascendara games their Playnite playtime as a local
// adjustment. Games that already have one keep it, so a playtime the user set
// isn't overwritten and running the import again changes nothing.
function applyPlaynitePlaytime(times, settings, io = fs) {
  const result = { updated: 0, skipped: 0 };
  const entries = libraryEntries(settings, io);
  for (const { game: name, seconds } of times) {
    const match = entries.find(entry => sameGame(entry.game, { game: name }));
    if (!match) continue;
    if (Number(match.game.playTimeAdjustment)) {
      result.skipped++;
      continue;
    }
    match.game.playTimeAdjustment = seconds;
    match.save();
    result.updated++;
  }
  return result;
}

async function detectPlaynite({ database: databaseOverride, settings } = {}) {
  const database = databaseOverride || (await findPlayniteDatabase());
  if (!database) return { found: false };
  const data = await readPlayniteData(database);
  if (data.locked) return { found: true, running: true };
  const { candidates, notLaunchable } = await playniteCandidates(data.games);
  const times = playniteTimes(data.games);
  // Playtime only lands on games in the library, or ones this import adds.
  // Before setup picks a library folder there are none of the former.
  let entries = [];
  try {
    if (settings?.downloadDirectory) entries = libraryEntries(settings, fs);
  } catch {
    // An unreadable library counts as empty
  }
  const imported = new Set(candidates.map(candidate => candidate.game));
  const matched = times.filter(
    ({ game }) =>
      imported.has(game) || entries.some(entry => sameGame(entry.game, { game }))
  ).length;
  return {
    found: true,
    games: candidates.map(candidate => candidate.game),
    notLaunchable,
    playtimeGames: matched,
  };
}

async function importPlaynite(
  settings,
  {
    database: databaseOverride,
    games: importGames = true,
    playtime: importPlaytime = true,
    downloadAssets = ensureImportedAssets,
    onAssetsUpdated = () => {},
  } = {}
) {
  if (!settings.downloadDirectory) return { success: false, error: "directoryRequired" };
  const database = databaseOverride || (await findPlayniteDatabase());
  if (!database) return { success: false, error: "notFound" };
  const data = await readPlayniteData(database);
  if (data.locked) return { success: false, error: "playniteRunning" };
  const result = { success: true, games: null, playtime: null };

  const added = [];
  if (importGames) {
    const { candidates } = await playniteCandidates(data.games);
    result.games = { imported: 0, skipped: 0, failed: 0 };
    const installedCache = new Map();
    for (const candidate of candidates) {
      try {
        const { status, record } = saveImportedGame(
          candidate,
          settings,
          fs,
          installedCache
        );
        result.games[status === "added" ? "imported" : "skipped"]++;
        if (status === "added") added.push(record);
      } catch {
        result.games.failed++;
      }
    }
  }
  // After the games, so ones imported just now already have their playtime
  if (importPlaytime) {
    try {
      result.playtime = applyPlaynitePlaytime(playniteTimes(data.games), settings, fs);
    } catch (error) {
      console.error("[playnite-import] Playtime import failed:", error);
      result.playtime = { updated: 0, skipped: 0, failed: true };
    }
  }

  // Artwork can take a while; fetch it after reporting back
  (async () => {
    for (const record of added) {
      try {
        await downloadAssets(record);
        onAssetsUpdated(record.game);
      } catch {
        // The library retries missing artwork when the game is shown
      }
    }
  })();
  return result;
}

function registerPlayniteImportHandlers() {
  const { ipcMain, BrowserWindow } = require("electron");
  const { getSettingsManager } = require("../core/settings");
  ipcMain.handle("playnite-import-detect", async () => {
    try {
      return await detectPlaynite({ settings: getSettingsManager().getSettings() });
    } catch (error) {
      console.error("[playnite-import] Detection failed:", error);
      return { found: false };
    }
  });
  ipcMain.handle("playnite-import", async (_, choices = {}) => {
    try {
      return await importPlaynite(structuredClone(getSettingsManager().getSettings()), {
        games: choices.games !== false,
        playtime: choices.playtime !== false,
        onAssetsUpdated: game => {
          for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed())
              win.webContents.send("game-assets-updated", { game, success: true });
          }
        },
      });
    } catch (error) {
      console.error("[playnite-import] Import failed:", error);
      return { success: false, error: "failed" };
    }
  });
}

module.exports = {
  playniteDatabaseCandidates,
  findPlayniteDatabase,
  readPlayniteData,
  playActionPath,
  playniteCandidates,
  playniteTimes,
  applyPlaynitePlaytime,
  detectPlaynite,
  importPlaynite,
  registerPlayniteImportHandlers,
};
