/**
 * Game Move
 * Moves an installed game's folder to another of the user's library
 * directories, like Steam's "Move install folder". Within one drive the folder
 * is renamed in place; across drives it is copied file by file with progress,
 * and the original is removed only once the copy is complete. The game's info
 * file stores absolute executable paths, so those are rewritten to the new
 * location.
 */

const fs = require("fs-extra");
const path = require("path");
const { Transform } = require("stream");
const { pipeline } = require("stream/promises");
const { ipcMain, BrowserWindow } = require("electron");
const { getSettingsManager } = require("../core/settings");
const {
  getGameDirectories,
  getSelectedGameDirectories,
  getManagedGameDirectory,
} = require("./gameDirectories");

const UPDATES_FOLDER = ".ascendara-updates";
const PROGRESS_INTERVAL_MS = 200;
// Room left free on the target so the drive is never filled to the last byte
const SPACE_MARGIN = 256 * 1024 * 1024;

// Source game folder -> { cancelled }
const activeMoves = new Map();

const cancelledError = () => Object.assign(new Error("cancelled"), { code: "CANCELLED" });

const identity = directory => {
  let resolved = path.resolve(directory);
  try {
    resolved = fs.realpathSync.native(resolved);
  } catch {}
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
};

const isInside = (child, parent) => {
  const relative = path.relative(parent, child);
  return !!relative && !relative.startsWith("..") && !path.isAbsolute(relative);
};

// A completed download can leave an all-false downloadingData behind; only
// flags for work in progress or pending block a move.
function isInstallBusy(info) {
  const data = info?.downloadingData;
  return Boolean(
    info?.isRunning ||
    (data &&
      (data.downloading ||
        data.extracting ||
        data.verifying ||
        data.updating ||
        data.waiting ||
        data.paused ||
        data.stopped ||
        data.pendingManualInstall ||
        data.awaitingRecoveryAction))
  );
}

async function measure(directory) {
  let bytes = 0;
  let files = 0;
  const walk = async current => {
    for (const entry of await fs.promises.readdir(current, { withFileTypes: true })) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(entryPath);
      else if (entry.isFile()) {
        try {
          bytes += (await fs.promises.lstat(entryPath)).size;
          files++;
        } catch {}
      }
    }
  };
  if (await fs.pathExists(directory)) await walk(directory);
  return { bytes, files };
}

async function freeSpace(directory) {
  try {
    const stats = await fs.promises.statfs(directory);
    return {
      freeSpace: Number(stats.bavail) * Number(stats.bsize),
      totalSpace: Number(stats.blocks) * Number(stats.bsize),
    };
  } catch {
    return { freeSpace: 0, totalSpace: 0 };
  }
}

async function sameDevice(a, b) {
  try {
    const [first, second] = await Promise.all([fs.stat(a), fs.stat(b)]);
    return first.dev === second.dev;
  } catch {
    return false;
  }
}

// Replace the old folder prefix in every string of the info file, so
// executable, executables and any other stored path follow the game.
function rewritePaths(value, from, to) {
  const caseless = process.platform === "win32";
  const prefix = caseless ? from.toLowerCase() : from;
  const visit = item => {
    if (typeof item === "string") {
      const compare = caseless ? item.toLowerCase() : item;
      if (compare === prefix) return to;
      for (const separator of ["\\", "/"]) {
        if (compare.startsWith(prefix + separator)) return to + item.slice(from.length);
      }
      return item;
    }
    if (Array.isArray(item)) return item.map(visit);
    if (item && typeof item === "object") {
      return Object.fromEntries(Object.entries(item).map(([k, v]) => [k, visit(v)]));
    }
    return item;
  };
  return visit(value);
}

async function rewriteInfoFile(file, from, to) {
  if (!(await fs.pathExists(file))) return null;
  const info = rewritePaths(await fs.readJson(file), from, to);
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeJson(temporary, info, { spaces: 4 });
    await fs.rename(temporary, file);
  } finally {
    await fs.remove(temporary).catch(() => {});
  }
  return info;
}

// Copies one file at a time so the main process stays responsive, reporting
// bytes as they land. Symlinks are recreated, never followed.
async function copyTree(source, destination, onBytes, move) {
  await fs.ensureDir(destination);
  for (const entry of await fs.promises.readdir(source, { withFileTypes: true })) {
    if (move.cancelled) throw cancelledError();
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.isDirectory()) {
      await copyTree(from, to, onBytes, move);
    } else if (entry.isSymbolicLink()) {
      await fs.symlink(await fs.readlink(from), to);
    } else if (entry.isFile()) {
      await pipeline(
        fs.createReadStream(from, { highWaterMark: 4 * 1024 * 1024 }),
        new Transform({
          transform(chunk, _encoding, callback) {
            if (move.cancelled) return callback(cancelledError());
            onBytes(chunk.length);
            callback(null, chunk);
          },
        }),
        fs.createWriteStream(to)
      );
      const { mode, atime, mtime } = await fs.stat(from);
      await fs.chmod(to, mode).catch(() => {});
      await fs.utimes(to, atime, mtime).catch(() => {});
    }
  }
}

function sendProgress(payload) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send("game-move-progress", payload);
  }
}

/**
 * Locate the installed game the renderer picked and validate it can move.
 */
async function resolveSource(settings, game, installation) {
  for (const directory of getSelectedGameDirectories(settings, installation)) {
    const gameDirectory = getManagedGameDirectory(directory, game, installation);
    const folder = path.basename(gameDirectory);
    const infoFile = path.join(gameDirectory, `${folder}.ascendara.json`);
    if (!(await fs.pathExists(infoFile))) continue;
    return { library: directory, gameDirectory, folder, infoFile };
  }
  throw new Error("notFound");
}

function registerGameMoveHandlers({ isGameRunning, isDownloading, refreshShortcuts }) {
  const settingsManager = getSettingsManager();

  ipcMain.handle("get-game-move-targets", async (_, game, installation) => {
    try {
      const settings = settingsManager.getSettings();
      const source = await resolveSource(settings, game, installation);
      const info = await fs.readJson(source.infoFile);
      const size = Number.isSafeInteger(info.installedBytes)
        ? info.installedBytes
        : (await measure(source.gameDirectory)).bytes;
      const current = identity(source.library);
      const targets = await Promise.all(
        getGameDirectories(settings).map(async directory => ({
          path: directory,
          current: identity(directory) === current,
          exists: await fs.pathExists(path.join(directory, source.folder)),
          available: await fs.pathExists(directory),
          ...(await freeSpace(directory)),
        }))
      );
      return { success: true, size, targets };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("move-game", async (_, game, installation, targetDirectory) => {
    const settings = settingsManager.getSettings();
    let source;
    try {
      source = await resolveSource(settings, game, installation);
    } catch (error) {
      return { success: false, error: error.message };
    }

    const target = getGameDirectories(settings).find(
      directory => identity(directory) === identity(targetDirectory || "")
    );
    if (!target) return { success: false, error: "invalidTarget" };
    if (identity(target) === identity(source.library)) {
      return { success: false, error: "sameDirectory" };
    }
    if (!(await fs.pathExists(target))) return { success: false, error: "targetMissing" };

    const destination = path.join(path.resolve(target), source.folder);
    if (await fs.pathExists(destination)) return { success: false, error: "exists" };
    if (isInside(identity(target), identity(source.gameDirectory))) {
      return { success: false, error: "invalidTarget" };
    }

    const info = await fs.readJson(source.infoFile).catch(() => null);
    if (
      isGameRunning(game) ||
      isDownloading(source.folder) ||
      isInstallBusy(info) ||
      activeMoves.has(identity(source.gameDirectory))
    ) {
      return { success: false, error: "busy" };
    }

    const backupFrom = path.join(source.library, UPDATES_FOLDER, source.folder);
    const backupTo = path.join(path.resolve(target), UPDATES_FOLDER, source.folder);
    const hasBackup = await fs.pathExists(backupFrom);

    const move = { cancelled: false };
    const key = identity(source.gameDirectory);
    activeMoves.set(key, move);
    const report = (phase, copied = 0, total = 0) =>
      sendProgress({ game, phase, copied, total });

    let copiedTo = [];
    try {
      report("preparing");
      if (await sameDevice(source.gameDirectory, target)) {
        await fs.rename(source.gameDirectory, destination);
        copiedTo = null;
        if (hasBackup && !(await fs.pathExists(backupTo))) {
          await fs.ensureDir(path.dirname(backupTo));
          await fs.rename(backupFrom, backupTo).catch(error =>
            console.warn("Could not move update backup:", error.message)
          );
        }
      } else {
        const gameSize = await measure(source.gameDirectory);
        const backup = hasBackup ? await measure(backupFrom) : { bytes: 0 };
        const total = gameSize.bytes + backup.bytes;
        const { freeSpace: available } = await freeSpace(target);
        if (available && total + SPACE_MARGIN > available) {
          return { success: false, error: "noSpace", required: total, available };
        }

        let copied = 0;
        let lastSent = 0;
        const onBytes = bytes => {
          copied += bytes;
          const now = Date.now();
          if (now - lastSent >= PROGRESS_INTERVAL_MS) {
            lastSent = now;
            report("copying", copied, total);
          }
        };

        // Copied under a name the library scan skips, so a partial copy never
        // shows up as a second install
        const staging = path.join(path.resolve(target), `.ascendara-moving-${source.folder}`);
        await fs.remove(staging);
        copiedTo.push(staging);
        await copyTree(source.gameDirectory, staging, onBytes, move);
        await fs.rename(staging, destination);
        copiedTo[copiedTo.indexOf(staging)] = destination;
        if (hasBackup && !(await fs.pathExists(backupTo))) {
          copiedTo.push(backupTo);
          await copyTree(backupFrom, backupTo, onBytes, move);
        }
        report("copying", total, total);
      }

      // Past this point the game lives at the destination; nothing rolls back.
      report("finishing");
      const updated = await rewriteInfoFile(
        path.join(destination, `${source.folder}.ascendara.json`),
        source.gameDirectory,
        destination
      );
      await rewriteInfoFile(
        path.join(backupTo, "original", `${source.folder}.ascendara.json`),
        source.gameDirectory,
        destination
      ).catch(() => {});

      if (copiedTo) {
        await fs.remove(source.gameDirectory).catch(error =>
          console.warn("Could not remove the old game folder:", error.message)
        );
        if (hasBackup) await fs.remove(backupFrom).catch(() => {});
      }

      await refreshShortcuts({ ...updated, game: updated?.game || game }).catch(error =>
        console.warn("Could not refresh shortcuts after move:", error.message)
      );

      console.log(`Moved ${game}: ${source.gameDirectory} -> ${destination}`);
      report("done");
      return {
        success: true,
        executable: updated?.executable,
        executables: updated?.executables,
        _sourceDir: target,
        _folderName: source.folder,
      };
    } catch (error) {
      // Only the partial copy is removed; the original folder was never touched.
      for (const partial of copiedTo || []) await fs.remove(partial).catch(() => {});
      report("failed");
      if (error.code === "CANCELLED") return { success: false, error: "cancelled" };
      console.error(`Error moving ${game}:`, error);
      return { success: false, error: error.message };
    } finally {
      activeMoves.delete(key);
    }
  });

  ipcMain.handle("cancel-game-move", (_, game, installation) => {
    try {
      const settings = settingsManager.getSettings();
      for (const directory of getSelectedGameDirectories(settings, installation)) {
        const move = activeMoves.get(
          identity(getManagedGameDirectory(directory, game, installation))
        );
        if (move) {
          move.cancelled = true;
          return true;
        }
      }
    } catch {}
    return false;
  });
}

const isMovingGames = () => activeMoves.size > 0;

module.exports = { registerGameMoveHandlers, isMovingGames, rewritePaths, isInstallBusy };
