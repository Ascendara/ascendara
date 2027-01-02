const fs = require("fs-extra");
const path = require("path");
const crypto = require("crypto");

const LAUNCHER_IDS = ["steam", "epic", "gog", "ubisoft", "battlenet"];
const ACTIVE_PHASES = new Set(["scanning", "importing", "assets"]);
const DEFAULT_EMIT_THROTTLE_MS = 80;
const DEFAULT_ASSET_CONCURRENCY = 4;
const INSTALLED_SCAN_CONCURRENCY = 16;
const normalizeName = name =>
  String(name || "")
    .replace(/[<>:"/\\|?*]/g, "")
    .trim()
    .toLowerCase();
const normalizePath = value => (value ? path.resolve(value).toLowerCase() : "");
const assetFiles = {
  grid: "grid.ascendara",
  hero: "hero.ascendara",
  logo: "logo.ascendara",
};

async function mapConcurrent(items, limit, worker) {
  if (!items.length) return [];
  const results = new Array(items.length);
  const concurrency = Math.max(1, Math.min(limit, items.length));
  let cursor = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        results[index] = await worker(items[index], index);
      }
    })
  );
  return results;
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

function sanitizeImportedGameName(name) {
  const gameName = String(name || "")
    // eslint-disable-next-line no-control-regex -- Reject control characters in external paths.
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "")
    .trim()
    .replace(/[. ]+$/, "");
  if (!gameName || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(gameName))
    throw new Error("Invalid game name");
  return gameName;
}

function buildImportedRecord(candidate, gameName, settings, stub = null) {
  const assetId = crypto
    .createHash("sha256")
    .update(
      `${candidate.launcher}:${candidate.launcherId || normalizePath(candidate.installPath)}`
    )
    .digest("hex")
    .slice(0, 24);
  // Added by mergeLauncherStats below, so a restored game keeps its own edits
  const details = { ...candidate };
  for (const key of ["playTimeAdjustment", "lastPlayed", "achievementWatcher"])
    delete details[key];
  const record = {
    ...(stub || {}),
    ...details,
    game: gameName,
    online: false,
    dlc: false,
    version: "-1",
    isRunning: false,
    assetDirectory: path.join(settings.downloadDirectory, "games", "imported", assetId),
  };
  delete record._isDeleted;
  delete record.deletedAt;
  delete record._sourceDir;
  mergeLauncherStats(record, candidate);
  return record;
}

async function readLibraryAsync(directory, io = fs) {
  const filename = path.join(directory, "games.json");
  let raw;
  try {
    raw = await io.readFile(filename, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return { games: [] };
    throw error;
  }
  const data = JSON.parse(raw);
  if (!Array.isArray(data.games)) throw new Error("Invalid games.json");
  return data;
}

async function writeJsonAtomic(filename, data, io = fs) {
  const directory = path.dirname(filename);
  if (typeof io.ensureDir === "function") await io.ensureDir(directory);
  else await io.mkdir(directory, { recursive: true });
  const temporary = `${filename}.${crypto.randomUUID()}.tmp`;
  let renamed = false;
  try {
    await io.writeFile(temporary, JSON.stringify(data, null, 2));
    await io.rename(temporary, filename);
    renamed = true;
  } finally {
    if (!renamed) await io.unlink(temporary).catch(() => {});
  }
}

async function writeLibraryAsync(directory, data, io = fs) {
  await writeJsonAtomic(path.join(directory, "games.json"), data, io);
}

async function pathExistsAsync(target, io = fs) {
  try {
    await io.stat(target);
    return true;
  } catch {
    return false;
  }
}

async function isRegularFileAsync(target, io = fs) {
  try {
    return (await io.stat(target)).isFile();
  } catch {
    return false;
  }
}

function compareEntryOrder(a, b) {
  return a.bucket !== b.bucket ? a.bucket - b.bucket : a.index - b.index;
}

function launcherIdKeyOf(game) {
  return game.launcher && game.launcherId
    ? `${game.launcher}\0${String(game.launcherId)}`
    : "";
}

// Loads existing library state once asynchronously, maintains O(1) indexes
// matching exact sameGame() precedence, and flushes each dirty games.json once.
async function createImportBatch(settings, io = fs) {
  const directories = libraryDirectories(settings);
  const libraries = new Map();
  const dirtyDirs = new Set();
  const byLauncherId = new Map();
  const byName = new Map();
  const byExecutable = new Map();
  const deletedStubsByName = new Map();

  const addToMap = (map, key, entry) => {
    if (!key) return;
    let list = map.get(key);
    if (!list) {
      map.set(key, [entry]);
      return;
    }
    let pos = list.length;
    while (pos > 0 && compareEntryOrder(entry, list[pos - 1]) < 0) pos--;
    list.splice(pos, 0, entry);
  };

  const removeFromMap = (map, key, entry) => {
    if (!key) return;
    const list = map.get(key);
    if (!list) return;
    const idx = list.indexOf(entry);
    if (idx >= 0) list.splice(idx, 1);
    if (!list.length) map.delete(key);
  };

  const indexEntry = entry => {
    addToMap(byLauncherId, launcherIdKeyOf(entry.record), entry);
    addToMap(byName, normalizeName(entry.record.game || entry.record.name), entry);
    addToMap(
      byExecutable,
      entry.record.executable ? normalizePath(entry.record.executable) : "",
      entry
    );
  };

  const findExisting = candidate => {
    let best = null;
    const consider = list => {
      const first = list?.[0];
      if (first && (!best || compareEntryOrder(first, best) < 0)) best = first;
    };
    consider(byLauncherId.get(launcherIdKeyOf(candidate)));
    const nameKey = normalizeName(candidate.game || candidate.name);
    if (nameKey) consider(byName.get(nameKey));
    const execKey = candidate.executable ? normalizePath(candidate.executable) : "";
    if (execKey) consider(byExecutable.get(execKey));
    return best;
  };

  for (let dirIdx = 0; dirIdx < directories.length; dirIdx++) {
    const directory = directories[dirIdx];
    const data = await readLibraryAsync(directory, io);
    libraries.set(directory, data);
    const gamesBucket = dirIdx * 2;
    const installedBucket = dirIdx * 2 + 1;

    for (let i = 0; i < data.games.length; i++) {
      const record = data.games[i];
      if (record._isDeleted) {
        if (directory === settings.downloadDirectory) {
          const stubKey = normalizeName(record.game);
          if (stubKey) {
            let indices = deletedStubsByName.get(stubKey);
            if (!indices) {
              indices = [];
              deletedStubsByName.set(stubKey, indices);
            }
            indices.push(i);
          }
        }
        continue;
      }
      indexEntry({ record, directory, bucket: gamesBucket, index: i });
    }

    let dirEntries = [];
    try {
      dirEntries = await io.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") throw error;
    }
    const subdirs = dirEntries.filter(entry => entry.isDirectory());
    const installedGames = await mapConcurrent(
      subdirs,
      INSTALLED_SCAN_CONCURRENCY,
      async entry => {
        const filename = path.join(directory, entry.name, `${entry.name}.ascendara.json`);
        let raw;
        try {
          raw = await io.readFile(filename, "utf8");
        } catch (error) {
          if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return null;
          throw error;
        }
        const game = JSON.parse(raw);
        return game._isDeleted ? null : game;
      }
    );
    let installedIndex = 0;
    for (const game of installedGames) {
      if (!game) continue;
      indexEntry({
        record: game,
        directory: null,
        bucket: installedBucket,
        index: installedIndex++,
      });
    }
  }

  async function save(candidate) {
    const existing = findExisting(candidate);
    if (existing) {
      const { directory, record } = existing;
      if (directory && record.launcher === candidate.launcher) {
        let changed = false;
        if (
          candidate.executable &&
          (!record.executable || !(await pathExistsAsync(record.executable, io))) &&
          (await isRegularFileAsync(candidate.executable, io))
        ) {
          const oldExecKey = record.executable ? normalizePath(record.executable) : "";
          record.executable = candidate.executable;
          record.executables = candidate.executables || [candidate.executable];
          const newExecKey = normalizePath(record.executable);
          if (oldExecKey !== newExecKey) {
            removeFromMap(byExecutable, oldExecKey, existing);
            addToMap(byExecutable, newExecKey, existing);
          }
          changed = true;
        }
        // Running the import again picks up new playtime and unlocks
        if (
          record.launcherId &&
          String(record.launcherId) === String(candidate.launcherId) &&
          mergeLauncherStats(record, candidate)
        )
          changed = true;
        if (changed) {
          dirtyDirs.add(directory);
          return { status: "skipped", record };
        }
      }
      return { status: "skipped", record };
    }

    const downloadDir = settings.downloadDirectory;
    const data = libraries.get(downloadDir);
    const gameName = sanitizeImportedGameName(candidate.game);
    const stubKey = normalizeName(gameName);
    const stubList = stubKey ? deletedStubsByName.get(stubKey) : null;
    const stubIndex = stubList?.length ? stubList.shift() : -1;
    if (stubList && !stubList.length) deletedStubsByName.delete(stubKey);

    const record = buildImportedRecord(
      candidate,
      gameName,
      settings,
      stubIndex >= 0 ? data.games[stubIndex] : null
    );
    let recordIndex;
    if (stubIndex >= 0) {
      data.games[stubIndex] = record;
      recordIndex = stubIndex;
    } else {
      recordIndex = data.games.length;
      data.games.push(record);
    }
    indexEntry({ record, directory: downloadDir, bucket: 0, index: recordIndex });
    dirtyDirs.add(downloadDir);
    return { status: "added", record };
  }

  async function flush() {
    if (!dirtyDirs.size) return 0;
    let written = 0;
    for (const directory of [...dirtyDirs]) {
      const data = libraries.get(directory);
      await writeLibraryAsync(directory, data, io);
      dirtyDirs.delete(directory);
      written++;
    }
    return written;
  }

  return {
    save,
    flush,
  };
}

function readLibrary(directory, io = fs) {
  const filename = path.join(directory, "games.json");
  if (!io.existsSync(filename)) return { games: [] };
  const data = JSON.parse(io.readFileSync(filename, "utf8"));
  if (!Array.isArray(data.games)) throw new Error("Invalid games.json");
  return data;
}

function readExisting(settings, io = fs, installedCache = new Map()) {
  const games = [];
  for (const directory of new Set(
    [settings.downloadDirectory, ...(settings.additionalDirectories || [])].filter(
      Boolean
    )
  )) {
    const data = readLibrary(directory, io);
    games.push(
      ...data.games
        .filter(game => !game._isDeleted)
        .map(game => ({ ...game, _sourceDir: directory }))
    );
    if (!installedCache.has(directory)) {
      const installed = [];
      if (io.existsSync(directory)) {
        for (const entry of io.readdirSync(directory, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const filename = path.join(
            directory,
            entry.name,
            `${entry.name}.ascendara.json`
          );
          if (!io.existsSync(filename)) continue;
          const game = JSON.parse(io.readFileSync(filename, "utf8"));
          if (!game._isDeleted) installed.push(game);
        }
      }
      installedCache.set(directory, installed);
    }
    games.push(...installedCache.get(directory));
  }
  return games;
}

function sameGame(a, b) {
  return (
    (a.launcher &&
      a.launcherId &&
      b.launcherId &&
      a.launcher === b.launcher &&
      String(a.launcherId) === String(b.launcherId)) ||
    (normalizeName(a.game || a.name) &&
      normalizeName(a.game || a.name) === normalizeName(b.game || b.name)) ||
    (a.executable &&
      b.executable &&
      normalizePath(a.executable) === normalizePath(b.executable))
  );
}

// Gives a record the playtime, last played date and achievements its launcher
// reported. Playtime only fills an unset adjustment, so hours the user edited
// stay, and Ascendara's own tracked time isn't counted twice. Achievements are
// replaced only when the launcher wrote them. Returns whether anything changed.
function mergeLauncherStats(record, candidate) {
  let changed = false;
  const launcherSeconds = Math.floor(Number(candidate.playTimeAdjustment) || 0);
  if (launcherSeconds > 0 && !Number(record.playTimeAdjustment)) {
    const adjustment = launcherSeconds - Math.floor(Number(record.playTime) || 0);
    if (adjustment > 0) {
      record.playTimeAdjustment = adjustment;
      changed = true;
    }
  }
  const lastPlayed = Date.parse(candidate.lastPlayed);
  if (lastPlayed && !(Date.parse(record.lastPlayed) >= lastPlayed)) {
    record.lastPlayed = candidate.lastPlayed;
    changed = true;
  }
  const achievements = candidate.achievementWatcher;
  if (
    achievements &&
    (!record.achievementWatcher ||
      record.achievementWatcher.source === achievements.source ||
      !record.achievementWatcher.achievements?.length) &&
    JSON.stringify(record.achievementWatcher?.achievements) !==
      JSON.stringify(achievements.achievements)
  ) {
    record.achievementWatcher = achievements;
    changed = true;
  }
  return changed;
}

function saveImportedGame(candidate, settings, io = fs, installedCache) {
  const existing = readExisting(settings, io, installedCache).find(game =>
    sameGame(game, candidate)
  );
  if (existing) {
    const directory = existing._sourceDir;
    if (directory && existing.launcher === candidate.launcher) {
      const data = readLibrary(directory, io);
      const record = data.games.find(
        game => !game._isDeleted && sameGame(game, existing)
      );
      let changed = false;
      if (
        record &&
        candidate.executable &&
        (!record.executable || !io.existsSync(record.executable)) &&
        io.existsSync(candidate.executable) &&
        io.statSync(candidate.executable).isFile()
      ) {
        record.executable = candidate.executable;
        record.executables = candidate.executables || [candidate.executable];
        changed = true;
      }
      // Running the import again picks up new playtime and unlocks
      if (
        record &&
        record.launcherId &&
        String(record.launcherId) === String(candidate.launcherId) &&
        mergeLauncherStats(record, candidate)
      )
        changed = true;
      if (changed) {
        writeLibrary(directory, data, io);
        return { status: "skipped", record };
      }
    }
    return { status: "skipped", record: existing };
  }
  const data = readLibrary(settings.downloadDirectory, io);
  const gameName = sanitizeImportedGameName(candidate.game);
  const stubIndex = data.games.findIndex(
    game => game._isDeleted && normalizeName(game.game) === normalizeName(gameName)
  );
  const record = buildImportedRecord(
    candidate,
    gameName,
    settings,
    stubIndex >= 0 ? data.games[stubIndex] : null
  );
  if (stubIndex >= 0) data.games[stubIndex] = record;
  else data.games.push(record);
  writeLibrary(settings.downloadDirectory, data, io);
  return { status: "added", record };
}

// The title is also the cover's file name, so it can't hold path characters
const customGameName = name =>
  String(name || "")
    // eslint-disable-next-line no-control-regex -- Reject control characters in file names.
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "")
    .replace(/\s+/g, " ")
    .trim();

// Adds a game by hand. The executable is optional: without one the game is only
// tracked, and its artwork gets a folder of its own since there is no game folder.
function saveCustomGame(details, settings, io = fs) {
  const name = customGameName(details.game);
  if (!name || /^\.+$/.test(name)) throw new Error("Invalid game name");
  const executable = details.executable || undefined;
  const data = readLibrary(settings.downloadDirectory, io);
  if (
    data.games.some(
      existing => !existing._isDeleted && sameGame(existing, { game: name, executable })
    )
  )
    throw new Error("This game is already in your library.");
  const record = {
    game: name,
    online: details.online,
    dlc: details.dlc,
    version: details.version,
    ...(executable
      ? { executable }
      : {
          assetDirectory: path.join(
            settings.downloadDirectory,
            "games",
            "imported",
            crypto.randomBytes(12).toString("hex")
          ),
        }),
    isRunning: false,
    installedAt: Date.now(),
  };
  data.games.push(record);
  writeLibrary(settings.downloadDirectory, data, io);
  return record;
}

// The library entry that starts an executable, whatever the user has named it.
function findGameByExecutable(executable, settings, io = fs) {
  for (const directory of [
    settings.downloadDirectory,
    ...(settings.additionalDirectories || []),
  ].filter(Boolean)) {
    const data = readLibrary(directory, io);
    const record = data.games.find(
      game =>
        !game._isDeleted && normalizePath(game.executable) === normalizePath(executable)
    );
    if (record) return { directory, data, record };
  }
  return null;
}

// Adds a PC port to the library, or brings its entry up to date after an update.
function savePortGame(details, settings, io = fs) {
  const existing = findGameByExecutable(details.executable, settings, io);
  if (!existing)
    return saveCustomGame({ ...details, online: false, dlc: false }, settings, io);
  if (existing.record.version !== details.version) {
    existing.record.version = details.version;
    writeLibrary(existing.directory, existing.data, io);
  }
  return existing.record;
}

function writeLibrary(directory, data, io) {
  io.ensureDirSync(directory);
  const filename = path.join(directory, "games.json");
  const temporary = `${filename}.${crypto.randomUUID()}.tmp`;
  try {
    io.writeFileSync(temporary, JSON.stringify(data, null, 2));
    io.renameSync(temporary, filename);
  } finally {
    if (io.existsSync(temporary)) io.unlinkSync(temporary);
  }
}

async function downloadImportedAssets(record, options = {}) {
  const download = options.download || require("axios").get;
  const getImageUrls = options.getImageUrls || require("./steamgrid").getImageUrls;
  const signal = options.signal;
  const directory = record.assetDirectory;
  if (typeof directory !== "string" || !path.isAbsolute(directory))
    throw new Error("Invalid artwork directory");
  for (const folder of [
    path.dirname(path.dirname(directory)),
    path.dirname(directory),
    directory,
  ]) {
    if (await fs.pathExists(folder)) {
      const stat = await fs.lstat(folder);
      if (stat.isSymbolicLink() || !stat.isDirectory())
        throw new Error("Unsafe artwork directory");
    }
  }
  await fs.ensureDir(directory);
  const existingFiles = new Set(await fs.readdir(directory));
  const exists = base =>
    [".jpg", ".jpeg", ".png"].some(ext => existingFiles.has(base + ext));
  if (Object.values(assetFiles).every(exists)) return "complete";
  if (signal?.aborted) {
    const count = Object.values(assetFiles).filter(exists).length;
    return count > 0 ? "partial" : "missing";
  }
  const urls = await getImageUrls(record.game, { reportErrors: true });
  let failed = Boolean(urls.failed);
  const pending = Object.entries(assetFiles).filter(
    ([type, base]) => !exists(base) && urls[type]
  );
  if (!signal?.aborted && pending.length) {
    const outcomes = await Promise.all(
      pending.map(async ([type, base]) => {
        if (signal?.aborted) return false;
        try {
          const url = new URL(urls[type]);
          if (
            url.protocol !== "https:" ||
            !["steamgriddb.com", "steamstatic.com"].some(
              host => url.hostname === host || url.hostname.endsWith(`.${host}`)
            )
          )
            throw new Error("Untrusted artwork host");
          const response = await download(url.href, {
            responseType: "arraybuffer",
            timeout: 20000,
            maxContentLength: 20 * 1024 * 1024,
            maxRedirects: 0,
            ...(signal ? { signal } : {}),
          });
          const buffer = Buffer.from(response.data);
          const png = buffer
            .subarray(0, 8)
            .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
          const jpeg = buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255;
          if (!png && !jpeg) throw new Error("Unsupported artwork format");
          const fileBasename = base + (png ? ".png" : ".jpg");
          const filename = path.join(record.assetDirectory, fileBasename);
          const temporary = `${filename}.${crypto.randomUUID()}.tmp`;
          let renamed = false;
          try {
            await fs.writeFile(temporary, buffer);
            await fs.rename(temporary, filename);
            renamed = true;
            existingFiles.add(fileBasename);
          } finally {
            if (!renamed) await fs.unlink(temporary).catch(() => {});
          }
          return true;
        } catch {
          return false;
        }
      })
    );
    if (!signal?.aborted && outcomes.some(ok => !ok)) failed = true;
  }
  const count = Object.values(assetFiles).filter(exists).length;
  return count === 3 ? "complete" : count > 0 ? "partial" : failed ? "error" : "missing";
}

const artworkJobs = new Map();

function ensureImportedAssets(record, options) {
  if (artworkJobs.has(record.assetDirectory))
    return artworkJobs.get(record.assetDirectory);
  const task = downloadImportedAssets(record, options).finally(() =>
    artworkJobs.delete(record.assetDirectory)
  );
  artworkJobs.set(record.assetDirectory, task);
  return task;
}

function createLauncherImporter({
  getSettings,
  discover,
  publish = () => {},
  assetsUpdated = () => {},
  downloadAssets = ensureImportedAssets,
  saveGame = saveImportedGame,
  platform = process.platform,
  emitThrottleMs = DEFAULT_EMIT_THROTTLE_MS,
  assetConcurrency = DEFAULT_ASSET_CONCURRENCY,
  io = fs,
}) {
  const supportedLaunchers = platform === "win32" ? LAUNCHER_IDS : ["steam"];
  let state = {
    id: null,
    revision: 0,
    phase: "idle",
    supportedLaunchers,
    launchers: [],
    items: [],
    imported: 0,
    skipped: 0,
    failed: 0,
    assetCompleted: 0,
    assetTotal: 0,
    error: null,
  };
  let cancelled = false;
  let abortController = null;
  let running = Promise.resolve();
  let emitTimer = null;
  let pendingEmit = false;
  let lastEmitAt = 0;
  const snapshot = () => structuredClone(state);
  const clearEmitTimer = () => {
    if (emitTimer) {
      clearTimeout(emitTimer);
      emitTimer = null;
    }
  };
  const emitNow = () => {
    clearEmitTimer();
    pendingEmit = false;
    state.revision++;
    lastEmitAt = Date.now();
    publish(snapshot());
  };
  const emit = () => {
    if (emitThrottleMs <= 0) {
      emitNow();
      return;
    }
    const elapsed = Date.now() - lastEmitAt;
    if (elapsed >= emitThrottleMs && !emitTimer) {
      emitNow();
      return;
    }
    pendingEmit = true;
    if (!emitTimer) {
      emitTimer = setTimeout(
        () => {
          emitTimer = null;
          if (pendingEmit) emitNow();
        },
        Math.max(0, emitThrottleMs - elapsed)
      );
    }
  };

  async function run(ids, settings) {
    const candidates = [];
    const queue = [];
    const queuedAssets = new Set();
    const installedCache = new Map();
    const controller = abortController;
    try {
      for (const id of ids) {
        if (cancelled) break;
        const launcher = state.launchers.find(item => item.id === id);
        launcher.status = "scanning";
        emitNow();
        try {
          const result = await discover(id);
          launcher.found = result.games.length;
          launcher.warnings = result.warnings || [];
          launcher.status = "complete";
          candidates.push(...result.games);
        } catch {
          launcher.status = "error";
          launcher.warnings = ["scanFailed"];
        }
        emitNow();
      }
      if (!cancelled) {
        state.phase = "importing";
        emitNow();
        const useBatch = !saveGame || saveGame === saveImportedGame;
        const batch =
          useBatch && candidates.length ? await createImportBatch(settings, io) : null;
        let lastYield = Date.now();
        try {
          for (let i = 0; i < candidates.length; i++) {
            if (cancelled) break;
            const candidate = candidates[i];
            const item = {
              game: candidate.game,
              launcher: candidate.launcher,
              launcherId: candidate.launcherId,
              status: "error",
              assets: null,
            };
            try {
              const { status, record } = batch
                ? await batch.save(candidate)
                : await saveGame(candidate, settings, io, installedCache);
              item.game = record.game;
              item.status = status;
              state[status === "added" ? "imported" : "skipped"]++;
              if (
                record.assetDirectory &&
                record.launcher &&
                !queuedAssets.has(record.assetDirectory)
              ) {
                queuedAssets.add(record.assetDirectory);
                item.assets = "pending";
                queue.push({ record, item });
              }
            } catch {
              state.failed++;
            }
            state.items.push(item);
            emit();
            if (Date.now() - lastYield >= 8 || (i & 15) === 15) {
              await new Promise(resolve => setImmediate(resolve));
              lastYield = Date.now();
            }
          }
        } finally {
          if (batch) await batch.flush();
        }
      }
      state.assetTotal = queue.length;
      if (!cancelled && queue.length) {
        state.phase = "assets";
        emitNow();
        const workerCount = Math.max(1, Math.min(assetConcurrency, queue.length));
        let cursor = 0;
        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (!cancelled && cursor < queue.length) {
              const { record, item } = queue[cursor++];
              item.assets = "downloading";
              emit();
              try {
                item.assets = await downloadAssets(record, {
                  signal: controller.signal,
                });
              } catch {
                item.assets = "error";
              }
              state.assetCompleted++;
              assetsUpdated(record.game);
              emit();
            }
          })
        );
      }
      state.phase = cancelled ? "cancelled" : "complete";
    } catch {
      state.phase = "error";
      state.error = "failed";
    }
    emitNow();
  }

  return {
    snapshot,
    start(ids) {
      if (ACTIVE_PHASES.has(state.phase)) return { success: false, error: "busy" };
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        ids.length > supportedLaunchers.length ||
        ids.some(id => !supportedLaunchers.includes(id))
      )
        return { success: false, error: "invalidLaunchers" };
      const settings = structuredClone(getSettings());
      if (!settings.downloadDirectory)
        return { success: false, error: "directoryRequired" };
      cancelled = false;
      abortController = new AbortController();
      lastEmitAt = 0;
      pendingEmit = false;
      clearEmitTimer();
      state = {
        ...state,
        id: crypto.randomUUID(),
        phase: "scanning",
        launchers: [...new Set(ids)].map(id => ({
          id,
          status: "pending",
          found: 0,
          warnings: [],
        })),
        items: [],
        imported: 0,
        skipped: 0,
        failed: 0,
        assetCompleted: 0,
        assetTotal: 0,
        error: null,
      };
      emitNow();
      running = new Promise(resolve => setImmediate(resolve)).then(() =>
        run([...new Set(ids)], settings)
      );
      return { success: true };
    },
    cancel() {
      if (!ACTIVE_PHASES.has(state.phase)) return false;
      cancelled = true;
      abortController?.abort();
      return true;
    },
    wait: () => running,
  };
}

function registerLauncherImportHandlers() {
  const { ipcMain, BrowserWindow } = require("electron");
  const { getSettingsManager } = require("../core/settings");
  const { discoverLauncherGames } = require("./launcher-discovery");
  const send = (channel, data) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed())
        win.webContents.send(channel, data);
    }
  };
  const importer = createLauncherImporter({
    getSettings: () => getSettingsManager().getSettings(),
    discover: discoverLauncherGames,
    publish: state => send("launcher-import-progress", state),
    assetsUpdated: game => send("game-assets-updated", { game, success: true }),
  });
  ipcMain.handle("get-launcher-import-state", () => importer.snapshot());
  ipcMain.handle("start-launcher-import", (_, ids) => importer.start(ids));
  ipcMain.handle("cancel-launcher-import", () => importer.cancel());
}

module.exports = {
  createLauncherImporter,
  createImportBatch,
  customGameName,
  savePortGame,
  findGameByExecutable,
  saveCustomGame,
  saveImportedGame,
  sameGame,
  normalizeName,
  mapConcurrent,
  writeJsonAtomic,
  downloadImportedAssets,
  ensureImportedAssets,
  registerLauncherImportHandlers,
};
