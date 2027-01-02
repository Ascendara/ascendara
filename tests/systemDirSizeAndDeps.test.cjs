const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const DIR_SIZE = require.resolve("../electron/modules/system/dirSize.js");
const SYSTEM = require.resolve("../electron/modules/system/system.js");
const INSTALL_SIZE = require.resolve("../electron/modules/library/installSize.js");
const GAME_UPDATE_BACKUP =
  require.resolve("../electron/modules/downloads/gameUpdateBackup.js");

async function makeTempDir(t, prefix = "ascendara-dirsize-") {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fsp.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

function loadSystemModule({
  userDataDir = os.tmpdir(),
  settings = {},
  dependencyPaths = {},
  childProcessMock = null,
} = {}) {
  const handlers = {};
  const realLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") {
      return {
        app: { getPath: () => userDataDir, isPackaged: true },
        BrowserWindow: { getAllWindows: () => [] },
        ipcMain: {
          handle(name, handler) {
            handlers[name] = handler;
          },
        },
      };
    }
    if (request === "../core/settings") {
      return { getSettingsManager: () => ({ getSettings: () => settings }) };
    }
    if (request === "../core/config") {
      return {
        isDev: false,
        isWindows: true,
        isLinux: false,
        TIMESTAMP_FILE: path.join(userDataDir, "timestamp.ascendara.json"),
        DEPENDENCY_REGISTRY_PATHS: dependencyPaths,
      };
    }
    if (request === "child_process" && childProcessMock) {
      return childProcessMock;
    }
    return realLoad.call(this, request, parent, isMain);
  };

  let mod;
  try {
    delete require.cache[SYSTEM];
    mod = require(SYSTEM);
    mod.registerSystemHandlers();
  } finally {
    Module._load = realLoad;
    delete require.cache[SYSTEM];
  }
  return { mod, handlers };
}

test("calculateDirectorySize bounds concurrent FS ops and sums exact bytes while skipping symlinks", async t => {
  const root = await makeTempDir(t);
  let expectedBytes = 0;

  // Create 12 subdirectories x 10 files = 120 files
  for (let d = 0; d < 12; d++) {
    const sub = path.join(root, `sub-${d}`);
    await fsp.mkdir(sub);
    for (let f = 0; f < 10; f++) {
      const content = Buffer.alloc(100 + d * 10 + f, 0x61);
      await fsp.writeFile(path.join(sub, `file-${f}.bin`), content);
      expectedBytes += content.length;
    }
  }

  // Symlink to a file and a cyclic symlink back to root must both be ignored
  await fsp.symlink(path.join(root, "sub-0", "file-0.bin"), path.join(root, "link.bin"));
  await fsp.symlink(root, path.join(root, "sub-0", "loop"));

  const { calculateDirectorySize, DIR_WALK_CONCURRENCY } = require(DIR_SIZE);
  const realReaddir = fs.promises.readdir;
  const realLstat = fs.promises.lstat;

  let active = 0;
  let peak = 0;
  const wrapAsync = fn =>
    async function (...args) {
      active++;
      if (active > peak) peak = active;
      try {
        await new Promise(resolve => setTimeout(resolve, 2));
        return await fn.apply(this, args);
      } finally {
        active--;
      }
    };

  fs.promises.readdir = wrapAsync(realReaddir);
  fs.promises.lstat = wrapAsync(realLstat);
  t.after(() => {
    fs.promises.readdir = realReaddir;
    fs.promises.lstat = realLstat;
  });

  const total = await calculateDirectorySize(root);
  assert.equal(total, expectedBytes);
  assert.ok(
    peak <= DIR_WALK_CONCURRENCY,
    `expected peak FS concurrency <= ${DIR_WALK_CONCURRENCY}, got ${peak}`
  );
  assert.ok(peak > 1, `expected bounded parallelism > 1, got ${peak}`);
});

test("getDirectorySize returns 0 on missing root while installSize.folderSize rejects", async t => {
  const userDataDir = await makeTempDir(t, "ascendara-userdata-");
  const missing = path.join(userDataDir, "does-not-exist");

  const { mod } = loadSystemModule({ userDataDir });
  const realError = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = realError;
  });

  assert.equal(await mod.getDirectorySize(missing), 0);

  // Load installSize with mocked config so it never touches real home dir
  const realLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "../core/config") return { API_URL: "https://example.invalid" };
    if (request === "../core/auth-helper") return { authenticatedFetch: async () => {} };
    return realLoad.call(this, request, parent, isMain);
  };
  let installSize;
  try {
    delete require.cache[INSTALL_SIZE];
    installSize = require(INSTALL_SIZE);
  } finally {
    Module._load = realLoad;
    delete require.cache[INSTALL_SIZE];
  }

  await assert.rejects(() => installSize.folderSize(missing));

  const validDir = await makeTempDir(t, "ascendara-installsize-");
  await fsp.writeFile(path.join(validDir, "game.bin"), Buffer.alloc(4096, 1));
  await fsp.symlink(path.join(validDir, "game.bin"), path.join(validDir, "link.bin"));
  assert.equal(await installSize.folderSize(validDir), 4096);
});

test("calculateGamesSize reuses idle installedBytes, invalidates on dir changes/busy state, and caches legacy games", async t => {
  const userDataDir = await makeTempDir(t, "ascendara-userdata-");
  const libraryDir = await makeTempDir(t, "ascendara-lib-");

  // 1. Idle game with valid installedBytes -> should NOT walk Assets/
  const idleGameDir = path.join(libraryDir, "IdleGame");
  const idleAssetsDir = path.join(idleGameDir, "Assets");
  await fsp.mkdir(idleAssetsDir, { recursive: true });
  await fsp.writeFile(path.join(idleAssetsDir, "pak0.bin"), Buffer.alloc(2000, 1));
  const idleInfoPath = path.join(idleGameDir, "IdleGame.ascendara.json");
  await fsp.writeFile(
    idleInfoPath,
    JSON.stringify({ game: "IdleGame", sizeMeasured: true, installedBytes: 123456 })
  );

  // 2. Busy games (downloadingData present or isRunning: true) -> MUST walk instead of trusting installedBytes
  const busyGameDir = path.join(libraryDir, "BusyGame");
  await fsp.mkdir(busyGameDir, { recursive: true });
  const busyPayload = Buffer.alloc(3000, 2);
  await fsp.writeFile(path.join(busyGameDir, "data.bin"), busyPayload);
  const busyInfo = JSON.stringify({
    game: "BusyGame",
    sizeMeasured: true,
    installedBytes: 999999,
    downloadingData: { downloading: true },
  });
  const busyInfoPath = path.join(busyGameDir, "BusyGame.ascendara.json");
  await fsp.writeFile(busyInfoPath, busyInfo);

  const runningGameDir = path.join(libraryDir, "RunningGame");
  await fsp.mkdir(runningGameDir, { recursive: true });
  const runningPayload = Buffer.alloc(1500, 6);
  await fsp.writeFile(path.join(runningGameDir, "save.bin"), runningPayload);
  const runningInfo = JSON.stringify({
    game: "RunningGame",
    sizeMeasured: true,
    installedBytes: 888888,
    isRunning: true,
  });
  const runningInfoPath = path.join(runningGameDir, "RunningGame.ascendara.json");
  await fsp.writeFile(runningInfoPath, runningInfo);

  // 3. Legacy game without installedBytes -> walked once, cached on repeat scan until mtime changes
  const legacyGameDir = path.join(libraryDir, "LegacyGame");
  const legacySubDir = path.join(legacyGameDir, "Data");
  await fsp.mkdir(legacySubDir, { recursive: true });
  const legacyPayload = Buffer.alloc(4000, 3);
  await fsp.writeFile(path.join(legacySubDir, "level.dat"), legacyPayload);
  const legacyInfo = JSON.stringify({ game: "LegacyGame", sizeMeasured: true });
  const legacyInfoPath = path.join(legacyGameDir, "LegacyGame.ascendara.json");
  await fsp.writeFile(legacyInfoPath, legacyInfo);

  // 4. Special .ascendara-updates folder -> always walked
  const updatesDir = path.join(libraryDir, ".ascendara-updates");
  await fsp.mkdir(updatesDir, { recursive: true });
  const updatePayload = Buffer.alloc(500, 4);
  await fsp.writeFile(path.join(updatesDir, "backup.bin"), updatePayload);

  const { mod } = loadSystemModule({
    userDataDir,
    settings: { downloadDirectory: libraryDir, additionalDirectories: [] },
  });

  const readdirCalls = [];
  const realReaddir = fs.promises.readdir;
  fs.promises.readdir = async function (targetPath, ...rest) {
    readdirCalls.push(String(targetPath));
    return realReaddir.call(this, targetPath, ...rest);
  };
  t.after(() => {
    fs.promises.readdir = realReaddir;
  });

  const first = await mod.calculateGamesSize([libraryDir]);
  const expectedBusySize = busyPayload.length + Buffer.byteLength(busyInfo);
  const expectedRunningSize = runningPayload.length + Buffer.byteLength(runningInfo);
  const expectedLegacySize = legacyPayload.length + Buffer.byteLength(legacyInfo);
  const expectedTotal =
    123456 +
    expectedBusySize +
    expectedRunningSize +
    expectedLegacySize +
    updatePayload.length;

  assert.equal(first.totalSize, expectedTotal);
  assert.ok(
    !readdirCalls.includes(idleAssetsDir),
    "idle game with valid installedBytes must not have its subdirectories walked"
  );
  assert.ok(
    readdirCalls.includes(busyGameDir),
    "busy game with downloadingData must be walked"
  );
  assert.ok(
    readdirCalls.includes(runningGameDir),
    "running game with isRunning: true must be walked"
  );
  assert.ok(
    readdirCalls.includes(legacySubDir),
    "legacy game without installedBytes must be walked on first scan"
  );

  // Repeat scan: LegacyGame should hit in-memory cache and NOT re-walk Data/
  readdirCalls.length = 0;
  const second = await mod.calculateGamesSize([libraryDir]);
  assert.equal(second.totalSize, expectedTotal);
  assert.ok(
    !readdirCalls.includes(legacySubDir),
    "untouched legacy game should reuse validated in-memory cache on repeat scan"
  );

  // Simulate mod added to IdleGame folder AFTER .ascendara.json (mtime newer by >2s)
  const modFile = Buffer.alloc(7000, 5);
  await fsp.writeFile(path.join(idleGameDir, "mod.pak"), modFile);
  const futureTime = new Date(Date.now() + 10_000);
  await fsp.utimes(idleGameDir, futureTime, futureTime);

  readdirCalls.length = 0;
  const third = await mod.calculateGamesSize([libraryDir]);
  const idleInfoSize = (await fsp.lstat(idleInfoPath)).size;
  const actualIdleSize = 2000 + modFile.length + idleInfoSize;
  assert.ok(
    readdirCalls.includes(idleAssetsDir),
    "modified idle game dir with newer mtime must invalidate installedBytes and walk"
  );
  assert.equal(
    third.totalSize,
    actualIdleSize +
      expectedBusySize +
      expectedRunningSize +
      expectedLegacySize +
      updatePayload.length
  );

  // Rewriting .ascendara.json (e.g. playTime / sizeReported) bumps infoStat.mtimeMs
  // past dirStat.mtimeMs, but must NOT revert the measured modded size back to stale installedBytes
  const updatedIdleInfo = JSON.stringify({
    game: "IdleGame",
    sizeMeasured: true,
    installedBytes: 123456,
    sizeReported: true,
    playTime: 42,
  });
  await fsp.writeFile(idleInfoPath, updatedIdleInfo);
  const laterTime = new Date(Date.now() + 20_000);
  await fsp.utimes(idleInfoPath, laterTime, laterTime);

  const fourth = await mod.calculateGamesSize([libraryDir]);
  const updatedIdleInfoSize = Buffer.byteLength(updatedIdleInfo);
  assert.equal(
    fourth.totalSize,
    2000 +
      modFile.length +
      updatedIdleInfoSize +
      expectedBusySize +
      expectedRunningSize +
      expectedLegacySize +
      updatePayload.length,
    "rewriting .ascendara.json must not revert a measured diverged size to stale installedBytes"
  );
});

test("abandonInPlace clears cached size metadata only when staging folders remain", async t => {
  const { abandonInPlace } = require(GAME_UPDATE_BACKUP);

  // Case 1: deleteStaging = false with staging folder present -> clears size metadata
  const gameWithStaging = await makeTempDir(t, "ascendara-abandon-keep-");
  const stagingName = path.basename(gameWithStaging);
  await fsp.mkdir(path.join(gameWithStaging, ".ascendara-downloads"), {
    recursive: true,
  });
  const keepMetaPath = path.join(gameWithStaging, `${stagingName}.ascendara.json`);
  await fsp.writeFile(
    keepMetaPath,
    JSON.stringify({
      game: stagingName,
      downloadingData: { updating: true },
      playTime: 15,
    })
  );

  await abandonInPlace(
    gameWithStaging,
    {
      game: stagingName,
      sizeMeasured: true,
      installedBytes: 50000,
      sizeReported: true,
    },
    false
  );
  const restoredWithStaging = JSON.parse(await fsp.readFile(keepMetaPath, "utf8"));
  assert.equal("installedBytes" in restoredWithStaging, false);
  assert.equal("sizeMeasured" in restoredWithStaging, false);
  assert.equal("sizeReported" in restoredWithStaging, false);
  assert.equal(restoredWithStaging.playTime, 15);

  // Case 2: deleteStaging = true -> staging deleted, original installedBytes stays intact
  const gameCleaned = await makeTempDir(t, "ascendara-abandon-del-");
  const cleanName = path.basename(gameCleaned);
  await fsp.mkdir(path.join(gameCleaned, ".ascendara-downloads"), { recursive: true });
  const cleanMetaPath = path.join(gameCleaned, `${cleanName}.ascendara.json`);
  await fsp.writeFile(
    cleanMetaPath,
    JSON.stringify({ game: cleanName, downloadingData: { updating: true } })
  );

  await abandonInPlace(
    gameCleaned,
    {
      game: cleanName,
      sizeMeasured: true,
      installedBytes: 50000,
      sizeReported: true,
    },
    true
  );
  const restoredCleaned = JSON.parse(await fsp.readFile(cleanMetaPath, "utf8"));
  assert.equal(restoredCleaned.installedBytes, 50000);
  assert.equal(restoredCleaned.sizeMeasured, true);
});

test("calculateGamesSize deduplicates concurrent calls for same dirs and isolates different dir sets", async t => {
  const userDataDir = await makeTempDir(t, "ascendara-userdata-");
  const dirA = await makeTempDir(t, "ascendara-libA-");
  const dirB = await makeTempDir(t, "ascendara-libB-");
  await fsp.writeFile(path.join(dirA, "a.bin"), Buffer.alloc(1024, 1));
  await fsp.writeFile(path.join(dirB, "b.bin"), Buffer.alloc(2048, 2));

  const settings = { downloadDirectory: dirA, additionalDirectories: [] };
  const { mod, handlers } = loadSystemModule({ userDataDir, settings });

  let dirAReads = 0;
  const realReaddir = fs.promises.readdir;
  fs.promises.readdir = async function (targetPath, ...rest) {
    if (String(targetPath) === dirA) {
      dirAReads++;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    return realReaddir.call(this, targetPath, ...rest);
  };
  t.after(() => {
    fs.promises.readdir = realReaddir;
  });

  // Startup prefetch + Library mount + System Health hitting IPC simultaneously
  const [r1, r2, r3] = await Promise.all([
    handlers["get-installed-games-size"](),
    handlers["get-installed-games-size"](),
    handlers["get-installed-games-size"](),
  ]);

  assert.equal(dirAReads, 1, "concurrent calls for identical dirs must share one walk");
  assert.equal(r1.totalSize, 1024);
  assert.equal(r2.totalSize, 1024);
  assert.equal(r3.totalSize, 1024);

  // Concurrent calls for DIFFERENT directory sets must not cross-contaminate
  dirAReads = 0;
  const [onlyA, bothAB] = await Promise.all([
    mod.calculateGamesSize([dirA]),
    mod.calculateGamesSize([dirA, dirB]),
  ]);

  assert.equal(onlyA.totalSize, 1024);
  assert.equal(onlyA.directorySizes.length, 1);
  assert.equal(bothAB.totalSize, 3072);
  assert.equal(bothAB.directorySizes.length, 2);
});

test("checkFileExists uses fs.promises.access without spawning PowerShell", async t => {
  const userDataDir = await makeTempDir(t, "ascendara-userdata-");
  const existingFile = path.join(userDataDir, "d3dx9_43.dll");
  const missingFile = path.join(userDataDir, "OpenAL32.dll");
  await fsp.writeFile(existingFile, "dll");

  let execCalls = 0;
  const childProcessMock = {
    exec: () => {
      execCalls++;
      throw new Error("checkFileExists must not spawn a shell");
    },
    execFile: () => {},
    spawn: () => {},
  };

  const { mod } = loadSystemModule({ userDataDir, childProcessMock });

  assert.equal(await mod.checkFileExists(existingFile), true);
  assert.equal(await mod.checkFileExists(missingFile), false);
  assert.equal(await mod.checkFileExists(""), false);
  assert.equal(await mod.checkFileExists(null), false);
  assert.equal(execCalls, 0);
});

test("checkGameDependencies runs file and registry checks in parallel and preserves order", async t => {
  const userDataDir = await makeTempDir(t, "ascendara-userdata-");
  const dxFile = path.join(userDataDir, "d3dx9_43.dll");
  const openAlFile = path.join(userDataDir, "OpenAL32.dll");
  await fsp.writeFile(dxFile, "dx");

  let activeRegChecks = 0;
  let peakRegChecks = 0;
  class FakeWinreg {
    constructor({ key }) {
      this.key = key;
    }
    get(valueName, cb) {
      activeRegChecks++;
      if (activeRegChecks > peakRegChecks) peakRegChecks = activeRegChecks;
      setTimeout(() => {
        activeRegChecks--;
        if (this.key.includes("NET Framework")) {
          cb(null, { value: "1" });
        } else if (this.key.includes("RuntimeMinimum")) {
          cb(null, { value: "1" });
        } else {
          cb(new Error("not found"), null);
        }
      }, 40);
    }
  }

  let execCalls = 0;
  const dependencyPaths = {
    "dotNetFx40_Full_x86_x64.exe": {
      key: "HKLM\\SOFTWARE\\Microsoft\\NET Framework Setup\\NDP\\v4\\Full",
      value: "Install",
      name: ".NET Framework 4.0",
      checkType: "registry",
    },
    "dxwebsetup.exe": {
      filePath: dxFile,
      name: "DirectX",
      checkType: "file",
    },
    "oalinst.exe": {
      filePath: openAlFile,
      name: "OpenAL",
      checkType: "file",
    },
    "VC_redist.x64.exe": {
      key: "HKLM\\SOFTWARE\\Microsoft\\DevDiv\\VC\\Servicing\\14.0\\RuntimeMinimum",
      value: "Install",
      name: "Visual C++ Redistributable",
      checkType: "registry",
    },
    "xnafx40_redist.msi": {
      key: "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\XNA\\Framework\\v4.0",
      value: "Installed",
      name: "XNA Framework",
      checkType: "registry",
    },
  };

  const { mod } = loadSystemModule({
    userDataDir,
    dependencyPaths,
    childProcessMock: {
      exec: () => {
        execCalls++;
      },
      execFile: () => {},
      spawn: () => {},
    },
  });

  // checkRegistryKey requires("winreg") lazily when called
  const realLoad = Module._load;
  Module._load = function (request, ...rest) {
    if (request === "winreg") return FakeWinreg;
    return realLoad.call(this, request, ...rest);
  };
  t.after(() => {
    Module._load = realLoad;
  });

  const results = await mod.checkGameDependencies();

  assert.equal(execCalls, 0, "file dependency checks must not spawn PowerShell");
  assert.equal(peakRegChecks, 3, "all 3 registry checks should execute concurrently");
  assert.deepEqual(results, [
    { name: ".NET Framework 4.0", file: "dotNetFx40_Full_x86_x64.exe", installed: true },
    { name: "DirectX", file: "dxwebsetup.exe", installed: true },
    { name: "OpenAL", file: "oalinst.exe", installed: false },
    {
      name: "Visual C++ Redistributable",
      file: "VC_redist.x64.exe",
      installed: true,
    },
    { name: "XNA Framework", file: "xnafx40_redist.msi", installed: false },
  ]);
});
