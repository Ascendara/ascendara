"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const fse = require("fs-extra");
const { JSDOM } = require("jsdom");
const esbuild = require("esbuild");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { act } = React;

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeGameFolder(root, folderName, info, { withFilemap = false } = {}) {
  const dir = path.join(root, folderName);
  fs.mkdirSync(dir, { recursive: true });
  const infoPath = path.join(dir, `${folderName}.ascendara.json`);
  fs.writeFileSync(infoPath, JSON.stringify(info, null, 2), "utf8");
  if (withFilemap) {
    fs.writeFileSync(path.join(dir, "filemap.ascendara.json"), "[]", "utf8");
  }
  return { dir, infoPath };
}

function loadGamesHandler(getSettings) {
  const handlers = new Map();
  const realLoad = Module._load;
  const modulePath = require.resolve("../electron/modules/library/games.js");
  delete require.cache[modulePath];

  Module._load = function (request, parent, isMain) {
    if (request === "electron") {
      return {
        app: { getPath: () => os.tmpdir() },
        ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
        shell: {},
        dialog: {},
        BrowserWindow: { getAllWindows: () => [] },
      };
    }
    if (request === "../core/settings") {
      return { getSettingsManager: () => ({ getSettings }) };
    }
    if (request === "../app/discord-rpc") {
      return { setPlayingActivity: () => {}, updateDiscordRPCToLibrary: () => {} };
    }
    if (request === "../app/window") {
      return { hideWindow: () => {}, showWindow: () => {} };
    }
    if (request === "./installSize") {
      return { ensureInstallSize: () => {} };
    }
    if (request === "./gameMove") {
      return { registerGameMoveHandlers: () => {} };
    }
    return realLoad.call(this, request, parent, isMain);
  };

  try {
    const { registerGameHandlers } = require(modulePath);
    registerGameHandlers();
  } finally {
    Module._load = realLoad;
  }

  return (channel, ...args) => handlers.get(channel)({}, ...args);
}

function loadDownloadsHandlers(getSettings, { onRecoverLibrary } = {}) {
  const handlers = new Map();
  const realLoad = Module._load;
  const modulePath = require.resolve("../electron/modules/downloads/downloads.js");
  const realBackup = require("../electron/modules/downloads/gameUpdateBackup");
  delete require.cache[modulePath];

  Module._load = function (request, parent, isMain) {
    if (request === "electron") {
      return {
        app: { getPath: () => os.tmpdir() },
        ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
        BrowserWindow: { getAllWindows: () => [] },
      };
    }
    if (request === "../core/settings") {
      return { getSettingsManager: () => ({ getSettings, filePath: "" }) };
    }
    if (request === "./gameUpdateBackup" && onRecoverLibrary) {
      return {
        ...realBackup,
        recoverLibrary: async (...args) => {
          onRecoverLibrary(...args);
          return realBackup.recoverLibrary(...args);
        },
      };
    }
    return realLoad.call(this, request, parent, isMain);
  };

  try {
    const { registerDownloadHandlers } = require(modulePath);
    registerDownloadHandlers();
  } finally {
    Module._load = realLoad;
  }

  return (channel, ...args) => handlers.get(channel)({}, ...args);
}

function loadIpcHandlers(appDataDir) {
  const handlers = new Map();
  const realLoad = Module._load;
  const modulePath = require.resolve("../electron/modules/app/ipc-handlers.js");
  delete require.cache[modulePath];

  Module._load = function (request, parent, isMain) {
    if (request === "electron") {
      return {
        app: { getPath: () => appDataDir },
        ipcMain: {
          handle: (channel, fn) => handlers.set(channel, fn),
          on: () => {},
        },
        shell: {},
        dialog: {},
        BrowserWindow: { getAllWindows: () => [] },
        Notification: function () {},
      };
    }
    if (request === "../core/settings") {
      return { getSettingsManager: () => ({ getSettings: () => ({}) }) };
    }
    if (request === "./discord-rpc") {
      return {
        initializeDiscordRPC: () => {},
        destroyDiscordRPC: () => {},
        setRPCState: () => {},
      };
    }
    return realLoad.call(this, request, parent, isMain);
  };

  let readLastLines;
  try {
    const mod = require(modulePath);
    readLastLines = mod.readLastLines;
    mod.registerMiscHandlers();
  } finally {
    Module._load = realLoad;
  }

  return {
    readLastLines,
    invoke: (channel, ...args) => handlers.get(channel)({}, ...args),
  };
}

test("get-games caches metadata, installedAt, and games.json stubs asynchronously and invalidates cleanly", async () => {
  const root = makeTempDir("ascendara-games-cache-");
  try {
    let currentSettings = { downloadDirectory: root, additionalDirectories: [] };
    const invoke = loadGamesHandler(() => currentSettings);

    const g1 = writeGameFolder(
      root,
      "Alpha",
      { game: "Alpha", size: "5 GB" },
      { withFilemap: true }
    );
    writeGameFolder(root, "Beta", { game: "Beta", size: "12 GB" });
    const gamesJsonPath = path.join(root, "games.json");
    fs.writeFileSync(
      gamesJsonPath,
      JSON.stringify({ games: [{ game: "Alpha", _isDeleted: true, playTime: 42 }] }),
      "utf8"
    );

    const readFileCounts = new Map();
    let syncReadCount = 0;
    const origReadFile = fse.promises.readFile;
    const origReadFileSync = fse.readFileSync;
    fse.promises.readFile = async (filePath, ...rest) => {
      readFileCounts.set(filePath, (readFileCounts.get(filePath) || 0) + 1);
      return origReadFile.call(fse.promises, filePath, ...rest);
    };
    fse.readFileSync = (...args) => {
      syncReadCount++;
      return origReadFileSync.apply(fse, args);
    };

    try {
      // First poll: cold read of both games and games.json (no sync reads!)
      const first = await invoke("get-games");
      assert.equal(first.length, 2);
      assert.equal(syncReadCount, 0, "get-games must not use fs.readFileSync");
      const alpha1 = first.find(g => g.game === "Alpha");
      assert.equal(alpha1._deletedStub?.playTime, 42);
      assert.equal(typeof alpha1.installedAt, "number");
      assert.equal(readFileCounts.get(g1.infoPath), 1);
      assert.equal(readFileCounts.get(gamesJsonPath), 1);

      // Second poll: all unchanged -> 0 readFile calls!
      readFileCounts.clear();
      const second = await invoke("get-games");
      assert.equal(second.length, 2);
      assert.equal(
        readFileCounts.size,
        0,
        "unchanged poll should perform zero readFile calls"
      );
      assert.equal(second.find(g => g.game === "Alpha").installedAt, alpha1.installedAt);
      assert.equal(second.find(g => g.game === "Alpha")._deletedStub?.playTime, 42);

      // Edit only Alpha's metadata -> only Alpha is re-read
      const nextTime = new Date(Date.now() + 5000);
      fs.writeFileSync(
        g1.infoPath,
        JSON.stringify({ game: "Alpha", size: "6 GB", version: "2.0" }, null, 2),
        "utf8"
      );
      fs.utimesSync(g1.infoPath, nextTime, nextTime);

      readFileCounts.clear();
      const third = await invoke("get-games");
      assert.equal(readFileCounts.size, 1);
      assert.equal(readFileCounts.get(g1.infoPath), 1);
      assert.equal(third.find(g => g.game === "Alpha").version, "2.0");

      // Edit games.json -> stub cache invalidates and updates
      fs.writeFileSync(
        gamesJsonPath,
        JSON.stringify({ games: [{ game: "Beta", _isDeleted: true, playTime: 99 }] }),
        "utf8"
      );
      fs.utimesSync(
        gamesJsonPath,
        new Date(Date.now() + 10000),
        new Date(Date.now() + 10000)
      );

      readFileCounts.clear();
      const fourth = await invoke("get-games");
      assert.equal(readFileCounts.size, 1);
      assert.equal(readFileCounts.get(gamesJsonPath), 1);
      assert.equal(fourth.find(g => g.game === "Alpha")._deletedStub, undefined);
      assert.equal(fourth.find(g => g.game === "Beta")._deletedStub?.playTime, 99);

      // Delete Beta -> evicted cleanly
      fs.rmSync(path.join(root, "Beta"), { recursive: true, force: true });
      const fifth = await invoke("get-games");
      assert.deepEqual(
        fifth.map(g => g.game),
        ["Alpha"]
      );

      // Empty downloadDirectory clears cache cleanly
      currentSettings = { downloadDirectory: "", additionalDirectories: [] };
      assert.deepEqual(await invoke("get-games"), []);
    } finally {
      fse.promises.readFile = origReadFile;
      fse.readFileSync = origReadFileSync;
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("get-downloads caches idle game metadata, avoids redundant recoverLibrary, and fixes is-downloader-running", async () => {
  const root = makeTempDir("ascendara-downloads-cache-");
  const extraRoot = makeTempDir("ascendara-downloads-extra-");
  try {
    let recoverCalls = 0;
    const settings = { downloadDirectory: root, additionalDirectories: [extraRoot] };
    const invoke = loadDownloadsHandlers(() => settings, {
      onRecoverLibrary: () => {
        recoverCalls++;
      },
    });

    // Seed 15 idle games + 1 active download
    for (let i = 0; i < 15; i++) {
      writeGameFolder(root, `IdleGame${i}`, { game: `IdleGame${i}`, size: "10 GB" });
    }
    const active = writeGameFolder(extraRoot, "ActiveGame", {
      game: "ActiveGame",
      size: "20 GB",
      downloadingData: {
        downloading: true,
        progressCompleted: "25.00",
        progressDownloadSpeeds: "15.0 MB/s",
        timeUntilComplete: "10m",
      },
    });

    const readFileCounts = new Map();
    const origReadFile = fse.promises.readFile;
    fse.promises.readFile = async (filePath, ...rest) => {
      readFileCounts.set(filePath, (readFileCounts.get(filePath) || 0) + 1);
      return origReadFile.call(fse.promises, filePath, ...rest);
    };

    try {
      // Cold poll: reads all 16 files, 0 recoverLibrary calls (no .ascendara-updates folder)
      const first = await invoke("get-downloads");
      assert.equal(first.length, 1);
      assert.equal(first[0].name, "ActiveGame");
      assert.equal(first[0].progress, 25);
      assert.equal(readFileCounts.size, 16);
      assert.equal(recoverCalls, 0);

      // Second poll: unchanged -> 0 readFile calls, 0 recoverLibrary calls
      readFileCounts.clear();
      const second = await invoke("get-downloads");
      assert.equal(second.length, 1);
      assert.equal(readFileCounts.size, 0);
      assert.equal(recoverCalls, 0);

      // is-downloader-running works without games.json and detects active download in additionalDirectories
      assert.equal(await invoke("is-downloader-running"), true);
      assert.equal(
        readFileCounts.size,
        0,
        "is-downloader-running should reuse download metadata cache"
      );

      // Update only ActiveGame -> only 1 file re-read
      const bumped = new Date(Date.now() + 5000);
      fs.writeFileSync(
        active.infoPath,
        JSON.stringify({
          game: "ActiveGame",
          size: "20 GB",
          downloadingData: {
            downloading: true,
            progressCompleted: "60.50",
            progressDownloadSpeeds: "22.5 MB/s",
            timeUntilComplete: "4m",
          },
        }),
        "utf8"
      );
      fs.utimesSync(active.infoPath, bumped, bumped);

      readFileCounts.clear();
      const third = await invoke("get-downloads");
      assert.equal(readFileCounts.size, 1);
      assert.equal(readFileCounts.get(active.infoPath), 1);
      assert.equal(third[0].progress, 60.5);

      // Finish download -> is-downloader-running becomes false
      const finishedTime = new Date(Date.now() + 10000);
      fs.writeFileSync(
        active.infoPath,
        JSON.stringify({ game: "ActiveGame", size: "20 GB" }),
        "utf8"
      );
      fs.utimesSync(active.infoPath, finishedTime, finishedTime);
      assert.deepEqual(await invoke("get-downloads"), []);
      assert.equal(await invoke("is-downloader-running"), false);

      // Creating .ascendara-updates runs recoverLibrary ONCE, not on subsequent polls
      const updatesDir = path.join(root, ".ascendara-updates");
      fs.mkdirSync(updatesDir, { recursive: true });
      await invoke("get-downloads");
      assert.equal(recoverCalls, 1);
      await invoke("get-downloads");
      await invoke("get-downloads");
      assert.equal(
        recoverCalls,
        1,
        "recoverLibrary must not re-run while .ascendara-updates is unchanged"
      );

      // Modifying .ascendara-updates triggers recovery again
      const later = new Date(Date.now() + 15000);
      fs.utimesSync(updatesDir, later, later);
      await invoke("get-downloads");
      assert.equal(recoverCalls, 2);
    } finally {
      fse.promises.readFile = origReadFile;
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(extraRoot, { recursive: true, force: true });
  }
});

test("get-download-log / readLastLines tail-seeks large files and preserves multi-byte UTF-8 across chunk boundaries", async () => {
  const appData = makeTempDir("ascendara-log-tail-");
  try {
    const logDir = path.join(appData, "Ascendara by tagoWorks");
    fs.mkdirSync(logDir, { recursive: true });
    const logPath = path.join(logDir, "downloadmanager.log");
    const { readLastLines, invoke } = loadIpcHandlers(appData);

    // Missing file -> empty string
    assert.equal(await invoke("get-download-log", 200), "");

    // Empty file -> empty string
    fs.writeFileSync(logPath, "", "utf8");
    assert.equal(await readLastLines(logPath, 200), "");
    assert.equal(await readLastLines(logPath, 0), "");

    // Small file with and without trailing newline matches split/slice/join exactly
    for (const sample of [
      "line1\nline2\nline3\n",
      "line1\nline2\nline3",
      "single-line",
    ]) {
      fs.writeFileSync(logPath, sample, "utf8");
      for (const n of [1, 2, 3, 10]) {
        const expected = sample.split("\n").slice(-n).join("\n");
        assert.equal(await readLastLines(logPath, n), expected);
      }
    }

    // Large ~4.5 MB log file with multi-byte UTF-8 (Japanese + emojis + umlauts) across 64KB chunk boundaries
    const chunks = [];
    for (let i = 0; i < 45000; i++) {
      chunks.push(
        `[2027-01-02] line=${i} status=ok padding=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\n`
      );
    }
    // Add 350 multi-byte lines (~90 KB) so tail-seek must expand past the 64 KB initial chunk
    // and cross a chunk boundary inside multi-byte UTF-8 text.
    for (let i = 0; i < 350; i++) {
      chunks.push(
        `[UTF8-${i}] ゲーム🎮🔥 Überblick café naïve — ${"あいうえお🚀".repeat(12)}\n`
      );
    }
    const fullContent = chunks.join("");
    fs.writeFileSync(logPath, fullContent, "utf8");

    // Verify full parity for both 200 lines (single/two chunks) and 320 lines (multi-chunk expansion)
    for (const n of [200, 320]) {
      const result = await invoke("get-download-log", n);
      const expected = fullContent.split("\n").slice(-n).join("\n");
      assert.equal(
        result,
        expected,
        `tail ${n} lines must match full split/slice/join exactly`
      );
      assert.ok(
        !result.includes("\uFFFD"),
        "must not contain broken UTF-8 replacement chars"
      );
    }

    // Verify bytes actually read from disk are far smaller than the ~4.5 MB file
    let bytesReadTotal = 0;
    const origOpen = fse.promises.open;
    fse.promises.open = async (...args) => {
      const handle = await origOpen.apply(fse.promises, args);
      const origRead = handle.read.bind(handle);
      handle.read = async (...readArgs) => {
        const res = await origRead(...readArgs);
        bytesReadTotal += res.bytesRead;
        return res;
      };
      return handle;
    };
    try {
      await readLastLines(logPath, 200);
      assert.ok(
        bytesReadTotal < 256 * 1024,
        `expected tail read < 256 KB on 4.5 MB file, read ${bytesReadTotal} bytes`
      );
    } finally {
      fse.promises.open = origOpen;
    }
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
  }
});

function loadJsxComponent(relPath, mocks = {}) {
  const fullPath = path.resolve(__dirname, "..", relPath);
  const built = esbuild.buildSync({
    entryPoints: [fullPath],
    bundle: false,
    format: "cjs",
    jsx: "automatic",
    loader: { ".jsx": "jsx", ".js": "jsx" },
    write: false,
  });
  const code = built.outputFiles[0].text;
  const mod = { exports: {} };
  const customRequire = specifier => {
    if (Object.prototype.hasOwnProperty.call(mocks, specifier)) {
      return mocks[specifier];
    }
    return require(specifier);
  };
  const fn = new Function("require", "module", "exports", code);
  fn(customRequire, mod, mod.exports);
  return mod.exports;
}

test("SpeedGraph stops rAF when quiescent or paused, resumes on activity, and never reads offsetWidth in rAF", async () => {
  const dom = new JSDOM(
    "<!doctype html><html><body><div id='root'></div></body></html>",
    {
      pretendToBeVisual: true,
      url: "http://localhost/",
    }
  );
  const prevGlobals = {
    window: global.window,
    document: global.document,
    HTMLElement: global.HTMLElement,
    ResizeObserver: global.ResizeObserver,
    requestAnimationFrame: global.requestAnimationFrame,
    cancelAnimationFrame: global.cancelAnimationFrame,
    IS_REACT_ACT_ENVIRONMENT: global.IS_REACT_ACT_ENVIRONMENT,
  };

  let rafId = 0;
  const pendingRafs = new Map();
  let totalRafScheduled = 0;
  let offsetWidthReads = 0;
  let nowMs = 1000;
  const resizeObservers = [];

  class MockResizeObserver {
    constructor(cb) {
      this.cb = cb;
      this.targets = new Set();
      resizeObservers.push(this);
    }
    observe(el) {
      this.targets.add(el);
    }
    disconnect() {
      this.targets.clear();
    }
  }

  Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get() {
      return 600;
    },
  });
  Object.defineProperty(dom.window.HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get() {
      return 160;
    },
  });
  Object.defineProperty(dom.window.HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get() {
      offsetWidthReads++;
      return 84;
    },
  });

  global.window = dom.window;
  global.document = dom.window.document;
  global.HTMLElement = dom.window.HTMLElement;
  global.ResizeObserver = MockResizeObserver;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  global.requestAnimationFrame = cb => {
    totalRafScheduled++;
    const id = ++rafId;
    pendingRafs.set(id, cb);
    return id;
  };
  global.cancelAnimationFrame = id => {
    pendingRafs.delete(id);
  };
  dom.window.requestAnimationFrame = global.requestAnimationFrame;
  dom.window.cancelAnimationFrame = global.cancelAnimationFrame;

  const flushFrame = (deltaMs = 16) => {
    nowMs += deltaMs;
    const entries = [...pendingRafs.entries()];
    pendingRafs.clear();
    for (const [, cb] of entries) cb(nowMs);
    return entries.length;
  };

  try {
    const SpeedGraphMod = loadJsxComponent("src/components/SpeedGraph.jsx", {
      "lucide-react": { Pause: () => React.createElement("span", null, "pause") },
      "@/lib/utils": { cn: (...args) => args.filter(Boolean).join(" ") },
    });
    const SpeedGraph = SpeedGraphMod.default;
    const speedRef = { current: 0 };
    const diskRef = { current: { extract: 0, read: 0, write: 0 } };
    const container = dom.window.document.getElementById("root");
    const root = createRoot(container);

    try {
      // 1. Mount quiescent (all zeros): draws 1 frame and stops scheduling rAF!
      await act(async () => {
        root.render(
          React.createElement(SpeedGraph, {
            speedRef,
            diskRef,
            peak: 0,
            paused: false,
          })
        );
      });
      assert.equal(pendingRafs.size, 1, "initial render schedules 1 frame");
      flushFrame(16);
      assert.equal(pendingRafs.size, 0, "quiescent SpeedGraph must stop rAF (0 FPS)");

      // 2. Activity arrives: updating speedRef + peak wakes rAF and keeps animating
      speedRef.current = 25;
      await act(async () => {
        root.render(
          React.createElement(SpeedGraph, {
            speedRef,
            diskRef,
            peak: 25,
            paused: false,
          })
        );
      });
      assert.equal(pendingRafs.size, 1);
      flushFrame(16);
      assert.equal(pendingRafs.size, 1, "active SpeedGraph continues animating");
      flushFrame(16);
      assert.equal(pendingRafs.size, 1);

      // Add a marker and hover to verify ZERO offsetWidth reads during active rAF
      SpeedGraphMod.markDownloadStart("Game A");
      const graphRoot = container.firstElementChild;
      graphRoot.getBoundingClientRect = () => ({
        left: 0,
        top: 0,
        width: 600,
        height: 160,
      });
      await act(async () => {
        graphRoot.dispatchEvent(
          new dom.window.MouseEvent("mousemove", { bubbles: true, clientX: 300 })
        );
      });
      offsetWidthReads = 0;
      flushFrame(16);
      flushFrame(16);
      assert.equal(offsetWidthReads, 0, "SpeedGraph rAF must never read offsetWidth");

      // 3. Pause graph: draws 1 frame and stops scheduling rAF (0 FPS while paused!)
      await act(async () => {
        root.render(
          React.createElement(SpeedGraph, {
            speedRef,
            diskRef,
            peak: 25,
            paused: true,
          })
        );
      });
      flushFrame(16);
      assert.equal(pendingRafs.size, 0, "paused SpeedGraph must stop rAF (0 FPS)");

      // Hover while paused triggers 1 single frame and stops again, still 0 offsetWidth reads
      const countBeforeHover = totalRafScheduled;
      await act(async () => {
        graphRoot.dispatchEvent(
          new dom.window.MouseEvent("mousemove", { bubbles: true, clientX: 220 })
        );
      });
      assert.equal(totalRafScheduled, countBeforeHover + 1);
      flushFrame(16);
      assert.equal(pendingRafs.size, 0, "hover on paused graph draws 1 frame then stops");
      assert.equal(offsetWidthReads, 0);

      // 4. Unpause resumes rAF cleanly
      await act(async () => {
        root.render(
          React.createElement(SpeedGraph, {
            speedRef,
            diskRef,
            peak: 25,
            paused: false,
          })
        );
      });
      assert.equal(pendingRafs.size, 1);
      flushFrame(16);
      assert.equal(pendingRafs.size, 1, "unpausing resumes rAF");
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  } finally {
    global.window = prevGlobals.window;
    global.document = prevGlobals.document;
    global.HTMLElement = prevGlobals.HTMLElement;
    global.ResizeObserver = prevGlobals.ResizeObserver;
    global.requestAnimationFrame = prevGlobals.requestAnimationFrame;
    global.cancelAnimationFrame = prevGlobals.cancelAnimationFrame;
    global.IS_REACT_ACT_ENVIRONMENT = prevGlobals.IS_REACT_ACT_ENVIRONMENT;
    dom.window.close();
  }
});

test("Navigation does not fire getGames or re-poll getDownloads on route transitions, and reacts to download-count events", async () => {
  const dom = new JSDOM(
    "<!doctype html><html><body><div id='root'></div></body></html>",
    {
      url: "http://localhost/",
    }
  );
  const prevGlobals = {
    window: global.window,
    document: global.document,
    HTMLElement: global.HTMLElement,
    localStorage: global.localStorage,
    CustomEvent: global.CustomEvent,
    IS_REACT_ACT_ENVIRONMENT: global.IS_REACT_ACT_ENVIRONMENT,
  };

  let getGamesCalls = 0;
  let getDownloadsCalls = 0;
  let currentPathname = "/";

  dom.window.electron = {
    getGames: async () => {
      getGamesCalls++;
      return [];
    },
    getDownloads: async () => {
      getDownloadsCalls++;
      return [];
    },
    onDownloadProgress: () => () => {},
    onDownloadComplete: () => () => {},
    onDownloadError: () => () => {},
  };

  global.window = dom.window;
  global.document = dom.window.document;
  global.HTMLElement = dom.window.HTMLElement;
  global.localStorage = dom.window.localStorage;
  global.CustomEvent = dom.window.CustomEvent;
  global.IS_REACT_ACT_ENVIRONMENT = true;

  const iconStub = () => React.createElement("span");
  const motionProxy = new Proxy(
    {},
    {
      get: (_t, tag) =>
        React.forwardRef(({ children, ...props }, ref) =>
          React.createElement(tag, { ref, className: props.className }, children)
        ),
    }
  );
  const stableSettings = { downloadDirectory: "/games" };

  try {
    const NavigationMod = loadJsxComponent("src/components/Navigation.jsx", {
      "react-router-dom": {
        Link: ({ children, to, ...props }) =>
          React.createElement("a", { href: to, className: props.className }, children),
        useLocation: () => ({ pathname: currentPathname }),
        useNavigate: () => () => {},
      },
      "framer-motion": {
        AnimatePresence: ({ children }) =>
          React.createElement(React.Fragment, null, children),
        motion: motionProxy,
      },
      "@/context/LanguageContext": { useLanguage: () => ({ t: k => k }) },
      "@/context/SettingsContext": { useSettings: () => ({ settings: stableSettings }) },
      "@/services/downloads/debridService": { getConfiguredProviders: () => [] },
      "lucide-react": new Proxy({}, { get: () => iconStub }),
      "@/services/ascend/ascendNotificationBadgeService": {
        useAscendNotificationCount: () => 0,
      },
      "@/services/ascend/newFeatureBadgeService": { useNewSecurityFeature: () => false },
      "@/services/ascend/ascendPrefetch": { prefetchAscendData: () => {} },
      "@/lib/navigationOrder": {
        normalizeNavigationOrder: () => [
          "/",
          "/search",
          "/library",
          "/downloads",
          "/settings",
        ],
      },
      "@/lib/navigationGeometry": {
        NAVIGATION_EDGE_PADDING_PX: 12,
        NAVIGATION_COMPACT_ITEM_HEIGHT_PX: 8,
        NAVIGATION_COMPACT_SEPARATOR_HEIGHT_PX: 10,
        NAVIGATION_COMPACT_PADDING_Y_PX: 6,
        NAVIGATION_EXPANDED_ITEM_HEIGHT_PX: 42,
        NAVIGATION_EXPANDED_SEPARATOR_HEIGHT_PX: 22,
        NAVIGATION_EXPANDED_PADDING_Y_PX: 8,
      },
    });

    const Navigation = NavigationMod.default;
    const container = dom.window.document.getElementById("root");
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(React.createElement(Navigation, { tick: 0 }));
      });
      assert.equal(getGamesCalls, 0, "Navigation must not call getGames()");
      assert.equal(getDownloadsCalls, 1, "Navigation calls getDownloads() once on mount");

      // Simulate 4 route transitions
      for (const [idx, route] of [
        "/search",
        "/library",
        "/settings",
        "/profile",
      ].entries()) {
        currentPathname = route;
        await act(async () => {
          root.render(React.createElement(Navigation, { tick: idx + 1 }));
        });
      }
      assert.equal(getGamesCalls, 0, "route transitions must never call getGames()");
      assert.equal(
        getDownloadsCalls,
        1,
        "route transitions must not trigger additional getDownloads() polls"
      );

      // Dispatching ascendara:download-count updates badge immediately with 0 extra IPC
      await act(async () => {
        dom.window.dispatchEvent(
          new dom.window.CustomEvent("ascendara:download-count", { detail: 2 })
        );
      });
      assert.equal(getDownloadsCalls, 1);
      assert.ok(
        container.textContent.includes("2"),
        "badge should reflect download count from ascendara:download-count event"
      );
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  } finally {
    global.window = prevGlobals.window;
    global.document = prevGlobals.document;
    global.HTMLElement = prevGlobals.HTMLElement;
    global.localStorage = prevGlobals.localStorage;
    global.CustomEvent = prevGlobals.CustomEvent;
    global.IS_REACT_ACT_ENVIRONMENT = prevGlobals.IS_REACT_ACT_ENVIRONMENT;
    dom.window.close();
  }
});
