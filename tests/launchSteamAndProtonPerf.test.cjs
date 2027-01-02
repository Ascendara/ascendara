const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { Readable } = require("node:stream");
const util = require("node:util");

function makeMockExecFile(impl) {
  function mockExecFile(cmd, args, opts, cb) {
    const callback = typeof opts === "function" ? opts : cb;
    const options = typeof opts === "function" ? {} : opts || {};
    impl(cmd, args, options, callback);
  }
  mockExecFile[util.promisify.custom] = (cmd, args, opts = {}) =>
    new Promise((resolve, reject) => {
      impl(cmd, args, opts, (err, stdout, stderr) => {
        if (err) reject(err);
        else resolve({ stdout, stderr });
      });
    });
  return mockExecFile;
}

function makeTempDir(t, prefix = "ascendara-pr13-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * Load a CommonJS module with mocked dependencies and clean require cache.
 */
function loadWithMocks(moduleRelPath, mocks) {
  const targetPath = require.resolve(path.resolve(__dirname, "..", moduleRelPath));
  const origLoad = Module._load;
  const savedCache = new Map();
  const deleteKey = key => {
    if (require.cache[key]) {
      savedCache.set(key, require.cache[key]);
      delete require.cache[key];
    }
  };
  deleteKey(targetPath);

  Module._load = function mockedLoad(request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(mocks, request)) {
      return mocks[request];
    }
    return origLoad.call(this, request, parent, isMain);
  };

  try {
    return require(targetPath);
  } finally {
    Module._load = origLoad;
    delete require.cache[targetPath];
    for (const [k, v] of savedCache.entries()) {
      require.cache[k] = v;
    }
  }
}

// ─── 1. onlinefix-parser.js (async BFS, parseOnlineFix, scanModLoaderOverrides) ───

test("onlinefix-parser: async parseOnlineFix detects UE Binaries/Win64 fix, skips Engine/Saved/Content, and rewrites steamfix.ini", async t => {
  const {
    parseOnlineFix,
    SCAN_VERSION,
  } = require("../electron/modules/compat/onlinefix-parser.js");
  const root = makeTempDir(t, "onlinefix-ue-");

  // Marker in root, DLLs in Unreal Binaries/Win64, decoy DLLs in Engine/Saved/Content
  const ueBin = path.join(root, "MyGame", "Binaries", "Win64");
  const engineBin = path.join(root, "Engine", "Binaries", "Win64");
  const savedBin = path.join(root, "Saved", "Binaries", "Win64");
  fs.mkdirSync(ueBin, { recursive: true });
  fs.mkdirSync(engineBin, { recursive: true });
  fs.mkdirSync(savedBin, { recursive: true });

  fs.writeFileSync(
    path.join(root, "SteamFix.ini"),
    "[Main]\nRealAppId=12345\nFakeAppId=480\n[Misc]\nExtraProtection=true\n",
    "utf8"
  );
  fs.writeFileSync(path.join(ueBin, "OnlineFix64.dll"), "stub");
  fs.writeFileSync(path.join(ueBin, "winmm.dll"), "stub");
  fs.writeFileSync(path.join(ueBin, "dlllist.txt"), "sub\\ExtraHook.dll\n#comment\n");
  // Should be ignored because Engine/Saved are skipped
  fs.writeFileSync(path.join(engineBin, "steam_api64.dll"), "decoy");
  fs.writeFileSync(path.join(savedBin, "eos_sdk.dll"), "decoy");

  const result = await parseOnlineFix(root);
  assert.ok(result);
  assert.equal(result.detected, true);
  assert.equal(result.fixType, "freetp");
  assert.equal(result.fakeAppId, "480");
  assert.equal(result.realAppId, "12345");
  assert.equal(result._scanVersion, SCAN_VERSION);

  const overrideList = result.overrides.split(";");
  assert.ok(overrideList.includes("onlinefix64=n"));
  assert.ok(overrideList.includes("winmm=n,b"));
  assert.ok(overrideList.includes("extrahook=n"));
  assert.equal(
    overrideList.some(o => o.startsWith("steam_api64=") || o.startsWith("eos_sdk=")),
    false
  );

  // Verify SteamFix.ini was rewritten properly
  const rewritten = fs.readFileSync(path.join(root, "SteamFix.ini"), "utf8");
  assert.match(rewritten, /RealAppId=480/);
  assert.match(rewritten, /\[OnlineFix Linux\]/);
  assert.match(rewritten, /ExtraProtection=false/);

  // Re-running parseOnlineFix when ini is already rewritten should not fail or change overrides
  const rescan = await parseOnlineFix(root);
  assert.equal(rescan.realAppId, "12345");
  assert.equal(rescan.fakeAppId, "480");
});

test("onlinefix-parser: async scanModLoaderOverrides detects root and UE proxy DLLs plus txt lists", async t => {
  const {
    scanModLoaderOverrides,
  } = require("../electron/modules/compat/onlinefix-parser.js");
  const root = makeTempDir(t, "modloader-");
  const ueBin = path.join(root, "Game", "Binaries", "Win64");
  fs.mkdirSync(ueBin, { recursive: true });

  fs.writeFileSync(path.join(root, "version.dll"), "proxy");
  fs.writeFileSync(path.join(ueBin, "dinput8.dll"), "proxy");
  fs.writeFileSync(path.join(ueBin, "winhttp.dll"), "proxy");
  fs.writeFileSync(path.join(ueBin, "winmm.txt"), "BepInEx\\Doorstop.dll\n");

  const overrides = await scanModLoaderOverrides(root);
  const items = overrides.split(";");
  assert.ok(items.includes("version=n,b"));
  assert.ok(items.includes("dinput8=n,b"));
  assert.ok(items.includes("winhttp=n,b"));
  assert.ok(items.includes("doorstop=n"));

  assert.equal(await scanModLoaderOverrides(path.join(root, "does-not-exist")), "");
});

test("onlinefix-parser: Photon launch_data.of links Newtonsoft.Json.dll asynchronously", async t => {
  const { parseOnlineFix } = require("../electron/modules/compat/onlinefix-parser.js");
  const root = makeTempDir(t, "photon-");
  const nested = path.join(root, "Game_Data", "Managed");
  fs.mkdirSync(nested, { recursive: true });

  fs.writeFileSync(path.join(root, "launch_data.of"), "{}");
  fs.writeFileSync(path.join(root, "Launcher.exe"), "exe");
  fs.writeFileSync(path.join(root, "winmm.dll"), "dll");
  fs.writeFileSync(path.join(nested, "Newtonsoft.Json.dll"), "newtonsoft-payload");

  const result = await parseOnlineFix(root);
  assert.equal(result.fixType, "photon");
  assert.equal(fs.existsSync(path.join(root, "Newtonsoft.Json.dll")), true);
});

// ─── 2. umu-database.js (mtime/size cache, Map indexes, invalidation) ────────

test("umu-database: caches parsed CSV by mtime/size, matches exact/acronym/normalized/partial, and invalidates on update", async t => {
  const configDir = makeTempDir(t, "umu-db-");
  const csvPath = path.join(configDir, "umu-database.csv");
  const csvContent = [
    "TITLE,STORE,CODENAME,UMU_ID,COMMON ACRONYM,NOTE,EXE_STRINGS",
    "Elden Ring,steam,1245620,umu-1245620,ER,,",
    '"Witcher 3, The: Wild Hunt",gog,1207664643,umu-292030,TW3,,',
    "Half-Life: Alyx,steam,546560,umu-546560,HLA,,",
    "Cyberpunk 2077,gog,1423049311,umu-1091500,CP2077,,",
    "Super Long Title Edition,steam,999,umu-999,,,",
    "Super Long Title Edition,epic,999b,umu-999-dup,,,",
  ].join("\n");
  fs.writeFileSync(csvPath, csvContent, "utf8");

  let readCount = 0;
  const fsExtra = require("fs-extra");
  const wrappedFs = {
    ...fsExtra,
    promises: {
      ...fsExtra.promises,
      readFile: async (...args) => {
        if (args[0] === csvPath) readCount += 1;
        return fsExtra.promises.readFile(...args);
      },
    },
  };

  const umuDb = loadWithMocks("electron/modules/compat/umu-database.js", {
    "fs-extra": wrappedFs,
    electron: { ipcMain: { handle: () => {} } },
    "../core/config": { linuxConfigDir: configDir, isLinux: true },
    "../core/settings": { getSettingsManager: () => ({ getSettings: () => ({}) }) },
    "../core/utils": { sanitizeGameName: s => s },
  });

  // Exact match (case-insensitive, first entry wins on duplicate titles)
  assert.equal(await umuDb.findUmuId("elden ring"), "umu-1245620");
  assert.equal(await umuDb.findUmuId("Super Long Title Edition"), "umu-999");

  // Quoted CSV field with comma
  assert.equal(await umuDb.findUmuId("Witcher 3, The: Wild Hunt"), "umu-292030");

  // Acronym match
  assert.equal(await umuDb.findUmuId("tw3"), "umu-292030");
  assert.equal(await umuDb.findUmuId("CP2077"), "umu-1091500");

  // Normalized title match (punctuation/whitespace insensitive)
  assert.equal(await umuDb.findUmuId("Half Life Alyx"), "umu-546560");

  // Partial match (>= 0.7 ratio)
  assert.equal(await umuDb.findUmuId("Cyberpunk 2077 GOTY"), "umu-1091500");
  // Below 0.7 threshold -> null
  assert.equal(await umuDb.findUmuId("Cyber"), null);
  assert.equal(await umuDb.findUmuId("   "), null);

  // All 9 lookups above must have read & parsed the CSV only ONCE
  assert.equal(readCount, 1);

  // Modify CSV file (changes size and mtimeMs) -> cache must invalidate automatically
  const updatedCsv = csvContent + "\nHades II,steam,1145350,umu-1145350,H2,,\n";
  fs.writeFileSync(csvPath, updatedCsv, "utf8");
  const nextMtime = new Date(Date.now() + 2000);
  fs.utimesSync(csvPath, nextMtime, nextMtime);

  assert.equal(await umuDb.findUmuId("Hades II"), "umu-1145350");
  assert.equal(readCount, 2);
});

// ─── 3. steamShortcuts.js (async isSteamRunning & cached getSteamRoot) ──────

test("steamShortcuts: async isSteamRunning and cached/deduped getSteamRoot on Windows", async t => {
  const fakeSteamRoot = makeTempDir(t, "fake-steam-win-");
  const execCalls = [];
  let steamRunningNow = true;

  const mockChildProcess = {
    execFile: makeMockExecFile((cmd, args, opts, callback) => {
      execCalls.push({ cmd, args, opts });
      setImmediate(() => {
        if (cmd === "reg") {
          callback(null, `    SteamPath    REG_SZ    ${fakeSteamRoot}\r\n`, "");
          return;
        }
        if (cmd === "tasklist") {
          const out = steamRunningNow
            ? '"steam.exe","1234","Console","1","120,000 K"\r\n'
            : "INFO: No tasks are running which match the specified criteria.\r\n";
          callback(null, out, "");
          return;
        }
        callback(new Error(`Unexpected command: ${cmd}`));
      });
    }),
    execFileSync() {
      throw new Error("execFileSync must not be called for Steam checks or getSteamRoot");
    },
    spawn() {
      return { on() {}, unref() {} };
    },
  };

  const steamShortcuts = loadWithMocks("electron/modules/library/steamShortcuts.js", {
    child_process: mockChildProcess,
    electron: { ipcMain: { handle: () => {} } },
    "../core/config": {
      isLinux: false,
      isWindows: true,
      isDev: false,
      STEAM_INSTALL_PATHS: [],
    },
    "../core/settings": { getSettingsManager: () => ({ getSettings: () => ({}) }) },
  });

  // Concurrent getSteamRoot calls deduplicate into a single reg query
  const [r1, r2, r3] = await Promise.all([
    steamShortcuts.getSteamRoot(),
    steamShortcuts.getSteamRoot(),
    steamShortcuts.getSteamRoot(),
  ]);
  assert.equal(r1, path.normalize(fakeSteamRoot));
  assert.equal(r2, r1);
  assert.equal(r3, r1);
  assert.equal(execCalls.filter(c => c.cmd === "reg").length, 1);

  // Subsequent call hits cache -> still 1 reg call
  assert.equal(await steamShortcuts.getSteamRoot(), r1);
  assert.equal(execCalls.filter(c => c.cmd === "reg").length, 1);

  // Async isSteamRunning checks tasklist without shell or sync exec
  assert.equal(await steamShortcuts.isSteamRunning(), true);
  steamRunningNow = false;
  assert.equal(await steamShortcuts.isSteamRunning(), false);
  const tasklistCalls = execCalls.filter(c => c.cmd === "tasklist");
  assert.equal(tasklistCalls.length, 2);
  assert.equal(tasklistCalls[0].opts.windowsHide, true);
  assert.ok(tasklistCalls[0].opts.timeout > 0);
});

test("steamShortcuts: async isSteamRunning and getSteamRoot on Linux", async t => {
  const fakeSteamRoot = makeTempDir(t, "fake-steam-linux-");
  fs.mkdirSync(path.join(fakeSteamRoot, "userdata"), { recursive: true });
  let pgrepRunning = true;
  const execCalls = [];

  const mockChildProcess = {
    execFile: makeMockExecFile((cmd, args, opts, callback) => {
      execCalls.push({ cmd, args });
      setImmediate(() => {
        if (cmd === "pgrep") {
          if (pgrepRunning) callback(null, "4242\n", "");
          else callback(Object.assign(new Error("not running"), { code: 1 }));
          return;
        }
        callback(new Error(`Unexpected command: ${cmd}`));
      });
    }),
    execFileSync() {
      throw new Error("execFileSync must not be called");
    },
    spawn() {
      return { on() {}, unref() {} };
    },
  };

  const steamShortcuts = loadWithMocks("electron/modules/library/steamShortcuts.js", {
    child_process: mockChildProcess,
    electron: { ipcMain: { handle: () => {} } },
    "../core/config": {
      isLinux: true,
      isWindows: false,
      isDev: false,
      STEAM_INSTALL_PATHS: [fakeSteamRoot],
    },
    "../core/settings": { getSettingsManager: () => ({ getSettings: () => ({}) }) },
  });

  assert.equal(await steamShortcuts.getSteamRoot(), fakeSteamRoot);
  assert.equal(await steamShortcuts.isSteamRunning(), true);
  pgrepRunning = false;
  assert.equal(await steamShortcuts.isSteamRunning(), false);
  assert.deepEqual(execCalls, [
    { cmd: "pgrep", args: ["-x", "steam"] },
    { cmd: "pgrep", args: ["-x", "steam"] },
  ]);
});

// ─── 4. proton.js (streaming download, throttled progress, cleanup on error) ─

test("proton: streamResponseToFile streams directly to disk, throttles progress, and emits 0% and 100%", async t => {
  const proton = loadWithMocks("electron/modules/compat/proton.js", {
    electron: { ipcMain: { handle: () => {} }, BrowserWindow: function () {} },
    "../core/config": {
      isLinux: true,
      linuxConfigDir: os.tmpdir(),
      linuxCompatDataDir: os.tmpdir(),
      linuxRunnersDir: os.tmpdir(),
      STEAM_COMMON_PATHS: [],
      STEAM_INSTALL_PATHS: [],
    },
    "../core/settings": { getSettingsManager: () => ({ getSettings: () => ({}) }) },
  });

  const tmpDir = makeTempDir(t, "proton-stream-");
  const destPath = path.join(tmpDir, "runner.tar.gz");

  // 100 chunks of 4KB each = 400KB, advancing synthetic clock by 5ms per chunk (500ms total)
  const chunkCount = 100;
  const chunkSize = 4096;
  const totalBytes = chunkCount * chunkSize;
  const expectedChunks = Array.from({ length: chunkCount }, (_, i) =>
    Buffer.alloc(chunkSize, i % 251)
  );

  let fakeNow = 1000;
  const body = new ReadableStream({
    start(controller) {
      for (const buf of expectedChunks) {
        controller.enqueue(buf);
      }
      controller.close();
    },
  });

  const response = {
    headers: new Headers({ "content-length": String(totalBytes) }),
    body,
  };

  const progressEvents = [];
  const result = await proton.streamResponseToFile(response, destPath, {
    throttleMs: 150,
    now: () => {
      // Advance 5ms on every progress check so 100 chunks span ~500ms
      fakeNow += 5;
      return fakeNow;
    },
    onProgress: evt => progressEvents.push(evt),
  });

  assert.equal(result.downloaded, totalBytes);
  assert.equal(result.totalSize, totalBytes);

  // File on disk matches byte-for-byte
  const written = fs.readFileSync(destPath);
  assert.equal(Buffer.compare(written, Buffer.concat(expectedChunks)), 0);

  // First event is 0%, last event is 100%, and total events are heavily throttled (<< 100)
  assert.equal(progressEvents[0].ratio, 0);
  assert.equal(progressEvents[0].downloaded, 0);
  assert.equal(progressEvents[progressEvents.length - 1].ratio, 1);
  assert.equal(progressEvents[progressEvents.length - 1].downloaded, totalBytes);
  assert.ok(
    progressEvents.length <= 10,
    `Expected <= 10 throttled progress events, got ${progressEvents.length}`
  );
});

test("proton: streamResponseToFile removes partial file on stream error and on abort", async t => {
  const proton = loadWithMocks("electron/modules/compat/proton.js", {
    electron: { ipcMain: { handle: () => {} }, BrowserWindow: function () {} },
    "../core/config": {
      isLinux: true,
      linuxConfigDir: os.tmpdir(),
      linuxCompatDataDir: os.tmpdir(),
      linuxRunnersDir: os.tmpdir(),
      STEAM_COMMON_PATHS: [],
      STEAM_INSTALL_PATHS: [],
    },
    "../core/settings": { getSettingsManager: () => ({ getSettings: () => ({}) }) },
  });

  const tmpDir = makeTempDir(t, "proton-err-");

  // Case A: Mid-stream error
  const errorDest = path.join(tmpDir, "partial-error.tar.gz");
  let sentFirst = false;
  const failingBody = new Readable({
    read() {
      if (!sentFirst) {
        sentFirst = true;
        this.push(Buffer.alloc(8192, 0xab));
      } else {
        this.destroy(new Error("simulated network reset"));
      }
    },
  });

  await assert.rejects(
    () =>
      proton.streamResponseToFile(
        { headers: { get: () => "16384" }, body: failingBody },
        errorDest
      ),
    /simulated network reset/
  );
  assert.equal(fs.existsSync(errorDest), false);

  // Case B: AbortSignal cancellation
  const abortDest = path.join(tmpDir, "partial-abort.tar.gz");
  const controller = new AbortController();
  let abortChunkIdx = 0;
  const abortableBody = new Readable({
    read() {
      abortChunkIdx += 1;
      if (abortChunkIdx === 1) {
        this.push(Buffer.alloc(8192, 0xcd));
      } else {
        controller.abort();
      }
    },
  });

  await assert.rejects(() =>
    proton.streamResponseToFile(
      { headers: { get: () => "65536" }, body: abortableBody },
      abortDest,
      { signal: controller.signal }
    )
  );
  assert.equal(fs.existsSync(abortDest), false);
});

// ─── 5. games.js (non-blocking is-steam-running & single-read Linux launch) ─

test("games.js: is-steam-running uses async execFile and play-game avoids duplicate reads/UMU calls", async t => {
  // Exercise the actual registered is-steam-running & play-game IPC handlers with mocked child_process
  const downloadDir = makeTempDir(t, "games-linux-launch-");
  const gameDir = path.join(downloadDir, "TestGame");
  fs.mkdirSync(gameDir, { recursive: true });
  const exePath = path.join(gameDir, "Game.exe");
  fs.writeFileSync(exePath, "mz-stub");
  const infoPath = path.join(gameDir, "TestGame.ascendara.json");
  fs.writeFileSync(
    infoPath,
    JSON.stringify({
      game: "TestGame",
      executable: "Game.exe",
      linuxRunner: "/opt/proton-custom",
      umuId: "umu-4242",
      onlineFix: {
        detected: false,
        _lastScan: Date.now(),
        _scanVersion: 3,
      },
    }),
    "utf8"
  );

  // Stub dev handler path check by setting isDev=false
  const handlers = new Map();
  const execCalls = [];
  let pgrepRunning = true;
  let infoReadCount = 0;
  let getGameUmuIdCalls = 0;
  let modLoaderScanCalls = 0;
  let capturedBuildLaunchArgs = null;

  const fsExtra = require("fs-extra");
  const wrappedFs = {
    ...fsExtra,
    readFileSync: (...args) => {
      if (args[0] === infoPath) infoReadCount += 1;
      return fsExtra.readFileSync(...args);
    },
    promises: {
      ...fsExtra.promises,
      readFile: async (...args) => {
        if (args[0] === infoPath) infoReadCount += 1;
        return fsExtra.promises.readFile(...args);
      },
    },
  };

  const origLoad = Module._load;
  const targetPath = require.resolve(
    path.resolve(__dirname, "../electron/modules/library/games.js")
  );
  delete require.cache[targetPath];
  const mocks = {
    "fs-extra": wrappedFs,
    child_process: {
      spawn: () => ({
        stdout: { on: () => {} },
        stderr: { on: () => {} },
        on: () => {},
        once: () => {},
      }),
      execFile: makeMockExecFile((cmd, args, opts, callback) => {
        execCalls.push({ cmd, args, opts });
        setImmediate(() => {
          if (pgrepRunning) callback(null, "9001\n", "");
          else callback(Object.assign(new Error("no process"), { code: 1 }));
        });
      }),
    },
    electron: {
      app: { getPath: () => os.tmpdir(), isPackaged: false },
      ipcMain: {
        handle: (channel, fn) => handlers.set(channel, fn),
        on: () => {},
      },
      shell: {},
      dialog: {},
      BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
    },
    axios: {},
    "../core/config": {
      isDev: false,
      isWindows: false,
      isLinux: true,
      appDirectory: os.tmpdir(),
    },
    "../core/settings": {
      getSettingsManager: () => ({
        getSettings: () => ({ downloadDirectory: downloadDir }),
      }),
    },
    "../app/discord-rpc": {
      setPlayingActivity: () => {},
      updateDiscordRPCToLibrary: () => {},
    },
    "../app/window": { hideWindow: () => {}, showWindow: () => {} },
    "../core/onboarding": { resetOnboarding: () => {} },
    "../compat/onlinefix-parser": {
      parseOnlineFix: async () => null,
      scanModLoaderOverrides: async () => {
        modLoaderScanCalls += 1;
        return "version=n,b";
      },
      SCAN_VERSION: 3,
    },
    "../compat/umu-database": {
      getGameUmuId: async () => {
        getGameUmuIdCalls += 1;
        return null;
      },
      autoDetectAndSaveUmuId: async () => null,
    },
    "../compat/proton": {
      isWindowsExecutable: () => true,
      buildLaunchConfig: async (...args) => {
        capturedBuildLaunchArgs = args;
        return { error: "test-stop-before-spawn" };
      },
    },
    "../compat/highball": { shouldUseHighball: () => false },
    "./macShortcuts": { createMacShortcut: () => {} },
    "./linuxShortcuts": {},
    "./steamgrid": {},
    "./dllGuard": { findMissingCompatDlls: async () => [] },
    "./launchExecutable": {
      recommendedExecutable: async () => null,
      reportLaunchOutcome: () => {},
    },
    "./gameMove": { registerGameMoveHandlers: () => {} },
  };

  Module._load = function mockedLoad(request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(mocks, request)) {
      return mocks[request];
    }
    return origLoad.call(this, request, parent, isMain);
  };
  const origResourcesPath = process.resourcesPath;
  process.resourcesPath = downloadDir;
  t.after(() => {
    process.resourcesPath = origResourcesPath;
    Module._load = origLoad;
    delete require.cache[targetPath];
  });

  const gamesModule = require(targetPath);
  gamesModule.registerGameHandlers();

  // 1. is-steam-running uses async execFile
  const isSteamRunningHandler = handlers.get("is-steam-running");
  assert.equal(typeof isSteamRunningHandler, "function");
  assert.equal(await isSteamRunningHandler(), true);
  pgrepRunning = false;
  assert.equal(await isSteamRunningHandler(), false);
  assert.equal(execCalls.length, 2);
  assert.equal(execCalls[0].cmd, "pgrep");
  assert.deepEqual(execCalls[0].args, ["-x", "steam"]);
  assert.ok(execCalls[0].opts.timeout > 0);

  // 2. play-game on Linux reads .ascendara.json ONCE, reuses linuxRunner/umuId/onlineFix,
  //    avoids redundant getGameUmuId calls, and awaits scanModLoaderOverrides
  const playGameHandler = handlers.get("play-game");
  const sentEvents = [];
  const fakeEvent = {
    sender: {
      isDestroyed: () => false,
      send: (channel, payload) => sentEvents.push({ channel, payload }),
    },
  };
  const launched = await playGameHandler(fakeEvent, "TestGame", false);
  assert.equal(launched, false);
  assert.equal(infoReadCount, 1);
  assert.equal(getGameUmuIdCalls, 0);
  assert.equal(modLoaderScanCalls, 1);
  assert.ok(capturedBuildLaunchArgs);
  assert.equal(capturedBuildLaunchArgs[2], "/opt/proton-custom");
  assert.equal(capturedBuildLaunchArgs[3], "umu-4242");
  assert.equal(capturedBuildLaunchArgs[6], "version=n,b");
});
