"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const ROOT = path.resolve(__dirname, "..");

let hookInstance = 0;
async function loadHookModule(relPath) {
  globalThis.__testReact = React;
  const source = fs
    .readFileSync(path.join(ROOT, relPath), "utf8")
    .replace(
      /^import\s+\{([^}]+)\}\s+from\s+["']react["'];?/m,
      "const {$1} = globalThis.__testReact;"
    );
  const url = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}#hook-${hookInstance++}`;
  return import(url);
}

function createMockLocalStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(String(key), String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
    _store: store,
  };
}

function loadGamesModuleWithMocks(t, settingsObj) {
  const handlers = new Map();
  const sentEvents = [];
  const electronMock = {
    app: {
      getPath: () => os.tmpdir(),
      isPackaged: false,
      getVersion: () => "12.5.0",
    },
    ipcMain: {
      handle: (channel, fn) => handlers.set(channel, fn),
      on: () => {},
      removeHandler: channel => handlers.delete(channel),
    },
    shell: { openPath: async () => "" },
    dialog: { showOpenDialog: async () => ({ canceled: true }) },
    BrowserWindow: {
      getAllWindows: () => [
        {
          isDestroyed: () => false,
          webContents: {
            send: (channel, payload) => sentEvents.push({ channel, payload }),
          },
        },
      ],
    },
  };
  const settingsMock = {
    getSettingsManager: () => ({
      getSettings: () => settingsObj,
    }),
  };
  const steamgridMock = {
    getHeaderUrl: async () => null,
    fetchGameAssets: async () => false,
  };

  const gamesModulePath = path.join(ROOT, "electron/modules/library/games.js");
  const prevLoad = Module._load;
  delete require.cache[gamesModulePath];

  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === "electron") return electronMock;
    if (request === "../core/settings" && parent?.filename === gamesModulePath) {
      return settingsMock;
    }
    if (request === "./steamgrid" && parent?.filename === gamesModulePath) {
      return steamgridMock;
    }
    if (request === "./gameMove" && parent?.filename === gamesModulePath) {
      return { registerGameMoveHandlers: () => {} };
    }
    if (request === "../app/discord-rpc" && parent?.filename === gamesModulePath) {
      return {
        setPlayingActivity: () => {},
        updateDiscordRPCToLibrary: () => {},
      };
    }
    if (request === "../app/window" && parent?.filename === gamesModulePath) {
      return { hideWindow: () => {}, showWindow: () => {} };
    }
    return prevLoad.call(this, request, parent, isMain);
  };

  const gamesMod = require(gamesModulePath);
  gamesMod.clearArtworkCaches();
  gamesMod.registerGameHandlers();

  t.after(() => {
    gamesMod.clearArtworkCaches();
    Module._load = prevLoad;
    delete require.cache[gamesModulePath];
  });

  return { gamesMod, handlers, sentEvents };
}

function setupDom(t) {
  const dom = new JSDOM(
    "<!doctype html><html><body><div id='root'></div></body></html>",
    {
      url: "http://localhost/",
    }
  );
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    CustomEvent: globalThis.CustomEvent,
    Event: globalThis.Event,
    Image: globalThis.Image,
    IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
  };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.CustomEvent = dom.window.CustomEvent;
  globalThis.Event = dom.window.Event;
  globalThis.Image = dom.window.Image;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  t.after(() => {
    globalThis.window = prev.window;
    globalThis.document = prev.document;
    globalThis.CustomEvent = prev.CustomEvent;
    globalThis.Event = prev.Event;
    globalThis.Image = prev.Image;
    globalThis.IS_REACT_ACT_ENVIRONMENT = prev.IS_REACT_ACT_ENVIRONMENT;
    dom.window.close();
  });

  return dom;
}

const flushMicrotasks = async (rounds = 6) => {
  for (let i = 0; i < rounds; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
};

// ---------------------------------------------------------------------------
// 1. Main-process async & cached artwork serving (electron/modules/library/games.js)
// ---------------------------------------------------------------------------

test("findCustomGameAsync caches games.json index by mtime/size, deduplicates concurrent reads, and invalidates on update", async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ascendara-art-idx-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const gamesJsonPath = path.join(tmpDir, "games.json");
  const customGames = Array.from({ length: 80 }, (_, i) => ({
    game: `Custom Game ${i}`,
    executable: path.join(tmpDir, `custom-${i}`, "game.exe"),
  }));
  customGames.push({
    game: "Deleted Game",
    executable: path.join(tmpDir, "deleted", "game.exe"),
    _isDeleted: true,
  });
  customGames.push({
    game: "Custom Game 0",
    executable: path.join(tmpDir, "custom-0-alt", "alt.exe"),
  });
  fs.writeFileSync(gamesJsonPath, JSON.stringify({ games: customGames }));

  const settings = { downloadDirectory: tmpDir, additionalDirectories: [] };
  const { gamesMod } = loadGamesModuleWithMocks(t, settings);

  const fsExtra = require("fs-extra");
  let syncReads = 0;
  let asyncGamesJsonReads = 0;
  const origReadFileSync = fsExtra.readFileSync;
  const origAsyncReadFile = fsExtra.promises.readFile;

  fsExtra.readFileSync = function spySync(target, ...rest) {
    if (String(target) === gamesJsonPath) syncReads += 1;
    return origReadFileSync.call(this, target, ...rest);
  };
  fsExtra.promises.readFile = function spyAsync(target, ...rest) {
    if (String(target) === gamesJsonPath) asyncGamesJsonReads += 1;
    return origAsyncReadFile.call(this, target, ...rest);
  };
  t.after(() => {
    fsExtra.readFileSync = origReadFileSync;
    fsExtra.promises.readFile = origAsyncReadFile;
  });

  // 50 concurrent lookups on cold cache -> parsed once asynchronously, 0 sync reads
  const burstResults = await Promise.all(
    Array.from({ length: 50 }, (_, i) =>
      gamesMod.findCustomGameAsync(`Custom Game ${i}`, settings)
    )
  );
  assert.equal(syncReads, 0);
  assert.equal(asyncGamesJsonReads, 1);
  assert.equal(burstResults[0].executable, customGames[0].executable);
  assert.equal(burstResults[49].executable, customGames[49].executable);

  // Warm cache hits do not re-read games.json
  const altMatch = await gamesMod.findCustomGameAsync(
    "Custom Game 0",
    settings,
    path.join(tmpDir, "custom-0-alt", "alt.exe")
  );
  assert.equal(altMatch.executable, path.join(tmpDir, "custom-0-alt", "alt.exe"));
  assert.equal(await gamesMod.findCustomGameAsync("Deleted Game", settings), null);
  assert.equal(asyncGamesJsonReads, 1);

  // Updating games.json changes size/mtime -> automatically re-indexes
  customGames.push({
    game: "Brand New Custom Game",
    executable: path.join(tmpDir, "brand-new", "run.exe"),
  });
  fs.writeFileSync(gamesJsonPath, JSON.stringify({ games: customGames }));
  const foundNew = await gamesMod.findCustomGameAsync("Brand New Custom Game", settings);
  assert.equal(foundNew.executable, path.join(tmpDir, "brand-new", "run.exe"));
  assert.equal(asyncGamesJsonReads, 2);
});

test("get-game-image serves asynchronously, caches resolved paths, invalidates on save-game-asset, and evicts on ENOENT", async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ascendara-art-img-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const gameDir = path.join(tmpDir, "Hades");
  fs.mkdirSync(gameDir, { recursive: true });
  const jpgBytes = Buffer.from("initial-grid-jpg-bytes");
  const headerBytes = Buffer.from("fallback-header-bytes");
  const gridJpgPath = path.join(gameDir, "grid.ascendara.jpg");
  const headerPath = path.join(gameDir, "header.ascendara.jpg");
  fs.writeFileSync(gridJpgPath, jpgBytes);
  fs.writeFileSync(headerPath, headerBytes);

  // Imported custom game with symlink escape attempt must still be blocked
  const importedRoot = path.join(tmpDir, "games", "imported");
  fs.mkdirSync(importedRoot, { recursive: true });
  const outsideDir = path.join(tmpDir, "outside");
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, "header.ascendara.jpg"), Buffer.from("secret"));
  const symlinkAssetDir = path.join(importedRoot, "evilLink");
  fs.symlinkSync(outsideDir, symlinkAssetDir);
  fs.writeFileSync(
    path.join(tmpDir, "games.json"),
    JSON.stringify({
      games: [
        {
          game: "SymlinkGame",
          launcher: "steam",
          assetDirectory: symlinkAssetDir,
        },
      ],
    })
  );

  const settings = { downloadDirectory: tmpDir, additionalDirectories: [] };
  const { handlers } = loadGamesModuleWithMocks(t, settings);
  const getGameImage = handlers.get("get-game-image");
  const saveGameAsset = handlers.get("save-game-asset");

  const fsExtra = require("fs-extra");
  let syncOps = 0;
  let accessCalls = 0;
  const origExistsSync = fsExtra.existsSync;
  const origReadFileSync = fsExtra.readFileSync;
  const origAccess = fsExtra.promises.access;

  fsExtra.existsSync = function spyExists(...args) {
    syncOps += 1;
    return origExistsSync.apply(this, args);
  };
  fsExtra.readFileSync = function spyRead(...args) {
    syncOps += 1;
    return origReadFileSync.apply(this, args);
  };
  fsExtra.promises.access = function spyAccess(...args) {
    accessCalls += 1;
    return origAccess.apply(this, args);
  };
  t.after(() => {
    fsExtra.existsSync = origExistsSync;
    fsExtra.readFileSync = origReadFileSync;
    fsExtra.promises.access = origAccess;
  });

  // Symlink escape is rejected asynchronously
  assert.equal(await getGameImage({}, "SymlinkGame", "header"), null);
  assert.equal(syncOps, 0);

  // First read resolves grid.ascendara.jpg asynchronously
  const first = await getGameImage({}, "Hades", "grid");
  assert.equal(first, jpgBytes.toString("base64"));
  assert.equal(syncOps, 0);

  // Second read hits resolved-path cache directly (no directory access scan)
  const accessBeforeWarm = accessCalls;
  const second = await getGameImage({}, "Hades", "grid");
  assert.equal(second, jpgBytes.toString("base64"));
  assert.equal(accessCalls, accessBeforeWarm);

  // save-game-asset replaces grid with PNG and invalidates cached JPG path
  const pngBytes = Buffer.from("updated-grid-png-bytes");
  const saveRes = await saveGameAsset(
    {},
    "Hades",
    "grid.ascendara.png",
    `data:image/png;base64,${pngBytes.toString("base64")}`
  );
  assert.equal(saveRes.success, true);

  const afterSave = await getGameImage({}, "Hades", "grid");
  assert.equal(afterSave, pngBytes.toString("base64"));

  // Deleting cached PNG directly on disk triggers ENOENT eviction and falls back to header
  fs.unlinkSync(path.join(gameDir, "grid.ascendara.png"));
  const afterDelete = await getGameImage({}, "Hades", "grid");
  assert.equal(afterDelete, headerBytes.toString("base64"));
});

test("repair-game-image runs asynchronously and parses ascendara_games.json once across concurrent repairs", async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ascendara-repair-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const indexDir = path.join(tmpDir, "local-index");
  const imgsDir = path.join(indexDir, "imgs");
  fs.mkdirSync(imgsDir, { recursive: true });
  const imgA = Buffer.from("img-a-content");
  const imgB = Buffer.from("img-b-content");
  fs.writeFileSync(path.join(imgsDir, "imgA.jpg"), imgA);
  fs.writeFileSync(path.join(imgsDir, "imgB.jpg"), imgB);

  const indexJsonPath = path.join(indexDir, "ascendara_games.json");
  fs.writeFileSync(
    indexJsonPath,
    JSON.stringify({
      games: [
        { game: "Alpha Game", gameID: "gid-alpha", imgID: "imgA" },
        { game: "Beta Game", gameID: "gid-beta", imgID: "imgB" },
      ],
    })
  );

  // Create two installed game dirs missing header images
  const dirA = path.join(tmpDir, "Alpha Game");
  const dirB = path.join(tmpDir, "Beta Game");
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });
  fs.writeFileSync(
    path.join(dirA, "Alpha Game.ascendara.json"),
    JSON.stringify({ game: "Alpha Game", gameID: "gid-alpha" })
  );
  // Beta has no gameID so it tests case-insensitive name lookup fallback
  fs.writeFileSync(
    path.join(dirB, "Beta Game.ascendara.json"),
    JSON.stringify({ game: "Beta Game" })
  );

  const settings = {
    downloadDirectory: tmpDir,
    additionalDirectories: [],
    localIndex: indexDir,
  };
  const { handlers } = loadGamesModuleWithMocks(t, settings);
  const repairGameImage = handlers.get("repair-game-image");

  const fsExtra = require("fs-extra");
  let syncReads = 0;
  let asyncIndexReads = 0;
  const origReadFileSync = fsExtra.readFileSync;
  const origAsyncReadFile = fsExtra.promises.readFile;

  fsExtra.readFileSync = function spySync(...args) {
    syncReads += 1;
    return origReadFileSync.apply(this, args);
  };
  fsExtra.promises.readFile = function spyAsync(target, ...rest) {
    if (String(target) === indexJsonPath) asyncIndexReads += 1;
    return origAsyncReadFile.call(this, target, ...rest);
  };
  t.after(() => {
    fsExtra.readFileSync = origReadFileSync;
    fsExtra.promises.readFile = origAsyncReadFile;
  });

  const [resA, resB] = await Promise.all([
    repairGameImage({}, "Alpha Game"),
    repairGameImage({}, "Beta Game"),
  ]);

  assert.equal(syncReads, 0);
  assert.equal(asyncIndexReads, 1);
  assert.equal(resA, imgA.toString("base64"));
  assert.equal(resB, imgB.toString("base64"));
  assert.equal(fs.existsSync(path.join(dirA, "header.ascendara.jpg")), true);
  assert.equal(fs.existsSync(path.join(dirB, "header.ascendara.jpg")), true);
});

// ---------------------------------------------------------------------------
// 2. folderManager snapshot caching (src/lib/folderManager.js)
// ---------------------------------------------------------------------------

test("folderManager caches parsed library-folders snapshot by raw localStorage string", async t => {
  const prevStorage = globalThis.localStorage;
  const storage = createMockLocalStorage({
    "library-folders": JSON.stringify([
      {
        game: "RPGs",
        isFolder: true,
        items: [
          { game: "Elden Ring", executable: "er.exe" },
          { game: "Hollow Knight", _missing: true },
        ],
      },
    ]),
  });
  globalThis.localStorage = storage;

  const origJsonParse = JSON.parse;
  let parseCalls = 0;
  JSON.parse = function spyParse(...args) {
    parseCalls += 1;
    return origJsonParse.apply(this, args);
  };
  t.after(() => {
    JSON.parse = origJsonParse;
    globalThis.localStorage = prevStorage;
  });

  const folders = await loadModule("src/lib/folderManager.js", { fresh: true });

  for (let i = 0; i < 10; i++) {
    const loaded = folders.loadFolders();
    loaded.push({ game: "Mutated" }); // caller mutation must not corrupt cache
    assert.equal(folders.getGamesInFolders().length, 1);
    assert.equal(folders.getFolderMembers().length, 2);
    const notInFolders = folders.filterGamesNotInFolders([
      { game: "Elden Ring" },
      { game: "Celeste" },
    ]);
    assert.deepEqual(
      notInFolders.map(g => g.game),
      ["Celeste"]
    );
  }
  assert.equal(parseCalls, 1, "unchanged localStorage string should parse once");

  // External localStorage write invalidates cache immediately
  storage.setItem(
    "library-folders",
    JSON.stringify([
      {
        game: "RPGs",
        isFolder: true,
        items: [
          { game: "Elden Ring", executable: "er.exe" },
          { game: "Celeste", executable: "celeste.exe" },
        ],
      },
    ])
  );
  assert.equal(folders.getGamesInFolders().length, 2);
  assert.equal(parseCalls, 2);
});

// ---------------------------------------------------------------------------
// 3. gameImageCache LRU bounds, concurrency limit & shared event hubs
// ---------------------------------------------------------------------------

test("gameImageCache enforces LRU eviction, bounded concurrency, deduplication, and shared event hubs", async t => {
  const dom = setupDom(t);
  let assetSubCount = 0;
  let assetUnsubCount = 0;
  let electronAssetCallback = null;
  let inFlight = 0;
  let maxInFlight = 0;
  const ipcCounts = new Map();

  let coverAddListeners = 0;
  let coverRemoveListeners = 0;
  const origAdd = dom.window.addEventListener.bind(dom.window);
  const origRemove = dom.window.removeEventListener.bind(dom.window);
  dom.window.addEventListener = (type, fn, opts) => {
    if (type === "game-cover-updated") coverAddListeners += 1;
    return origAdd(type, fn, opts);
  };
  dom.window.removeEventListener = (type, fn, opts) => {
    if (type === "game-cover-updated") coverRemoveListeners += 1;
    return origRemove(type, fn, opts);
  };

  dom.window.electron = {
    onGameAssetsUpdated: cb => {
      assetSubCount += 1;
      electronAssetCallback = cb;
      return () => {
        assetUnsubCount += 1;
        electronAssetCallback = null;
      };
    },
    getGameImage: async (gameId, type) => {
      if (type !== "grid") return null;
      ipcCounts.set(gameId, (ipcCounts.get(gameId) || 0) + 1);
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise(resolve => setTimeout(resolve, 10));
      inFlight -= 1;
      return Buffer.from(`img-${gameId}`).toString("base64");
    },
    ensureGameAssets: async () => false,
    repairGameImage: async () => null,
  };

  const cacheMod = await loadModule("src/lib/gameImageCache.js", { fresh: true });

  // LRU eviction & recency refresh
  const lru = new cacheMod.LruMap(3);
  lru.set("a", 1);
  lru.set("b", 2);
  lru.set("c", 3);
  assert.equal(lru.get("a"), 1); // touch "a", so "b" is now oldest
  lru.set("d", 4);
  assert.equal(lru.has("b"), false);
  assert.equal(lru.has("a"), true);
  assert.equal(lru.size, 3);

  // Bounded concurrency + duplicate request deduplication
  const games = Array.from({ length: 24 }, (_, i) => ({ game: `Game-${i}` }));
  // Duplicate Game-0 request concurrently
  const promises = [
    ...games.map(g => cacheMod.loadGameCover(g)),
    cacheMod.loadGameCover(games[0]),
  ];
  const covers = await Promise.all(promises);
  assert.equal(covers[0], covers[24]);
  assert.equal(ipcCounts.get("Game-0"), 1, "concurrent duplicate requests share one IPC");
  assert.ok(
    maxInFlight <= cacheMod.MAX_CONCURRENT_IMAGE_LOADS,
    `expected maxInFlight (${maxInFlight}) <= ${cacheMod.MAX_CONCURRENT_IMAGE_LOADS}`
  );
  assert.ok(maxInFlight > 1, "loads run concurrently up to the cap");

  // Shared event hubs register 1 underlying listener for 40 subscribers and route O(1)
  const assetHits = [];
  const coverHits = [];
  const unsubs = [];
  for (let i = 0; i < 40; i++) {
    unsubs.push(
      cacheMod.subscribeGameAssetsUpdated(`Game-${i}`, () => assetHits.push(i))
    );
    unsubs.push(
      cacheMod.subscribeGameCoverUpdated(`Game-${i}`, detail =>
        coverHits.push({ i, dataUrl: detail.dataUrl })
      )
    );
  }
  assert.equal(assetSubCount, 1);
  assert.equal(coverAddListeners, 1);

  electronAssetCallback({ game: "Game-17", success: true });
  dom.window.dispatchEvent(
    new dom.window.CustomEvent("game-cover-updated", {
      detail: { gameName: "Game-23", dataUrl: "data:image/jpeg;base64,abc" },
    })
  );
  assert.deepEqual(assetHits, [17]);
  assert.deepEqual(coverHits, [{ i: 23, dataUrl: "data:image/jpeg;base64,abc" }]);

  unsubs.forEach(u => u());
  assert.equal(assetUnsubCount, 1);
  assert.equal(coverRemoveListeners, 1);
});

// ---------------------------------------------------------------------------
// 4. useGameRunning single getRunningGameSessions() fetch (src/hooks/useGameRunning.js)
// ---------------------------------------------------------------------------

test("useGameRunning hydrates via one getRunningGameSessions() call and respects concurrent close events", async t => {
  const dom = setupDom(t);
  let sessionsCalls = 0;
  let isRunningCalls = 0;
  let resolveSessions;
  let onClosedCb = null;

  dom.window.electron = {
    onGameLaunchSuccess: () => () => {},
    onGameClosed: cb => {
      onClosedCb = cb;
      return () => {};
    },
    onGameLaunchError: () => () => {},
    storeAccounts: {
      onGameLaunched: () => () => {},
      onGameClosed: () => () => {},
    },
    getRunningGameSessions: () => {
      sessionsCalls += 1;
      return new Promise(resolve => {
        resolveSessions = resolve;
      });
    },
    isGameRunning: async () => {
      isRunningCalls += 1;
      return false;
    },
  };

  const { useGameRunning } = await loadHookModule("src/hooks/useGameRunning.js");

  const observed = new Map();
  function Probe({ name }) {
    const running = useGameRunning(name);
    observed.set(name, running);
    return null;
  }
  function Harness() {
    return React.createElement(
      React.Fragment,
      null,
      Array.from({ length: 25 }, (_, i) =>
        React.createElement(Probe, { key: i, name: `Game ${i}` })
      )
    );
  }

  const root = createRoot(dom.window.document.getElementById("root"));

  await React.act(async () => {
    root.render(React.createElement(Harness));
  });
  await flushMicrotasks();

  assert.equal(sessionsCalls, 1, "25 cards share a single getRunningGameSessions() IPC");
  assert.equal(isRunningCalls, 0, "no per-card isGameRunning() IPCs fired");

  // Simulate Game 3 closing while the initial snapshot is still in flight
  await React.act(async () => {
    onClosedCb(null, { game: "Game 3" });
    resolveSessions([{ name: "Game 3" }, { name: "Game 7" }]);
    await flushMicrotasks();
  });

  assert.equal(observed.get("Game 7"), true);
  assert.equal(
    observed.get("Game 3"),
    false,
    "live close event must not be overwritten by stale snapshot"
  );
  assert.equal(observed.get("Game 0"), false);

  await React.act(async () => {
    root.unmount();
  });
});

// ---------------------------------------------------------------------------
// 5. useStoreGame shared focus listener, bounded concurrency & 256-entry LRU
// ---------------------------------------------------------------------------

test("useStoreGame uses one shared focus listener, bounds IPC concurrency, and supports >64 cached artworks", async t => {
  const dom = setupDom(t);
  let focusAdds = 0;
  let focusRemoves = 0;
  let artworkEventAdds = 0;
  let artworkEventRemoves = 0;

  const origAdd = dom.window.addEventListener.bind(dom.window);
  const origRemove = dom.window.removeEventListener.bind(dom.window);
  dom.window.addEventListener = (type, fn, opts) => {
    if (type === "focus") focusAdds += 1;
    if (type === "store-artwork-updated") artworkEventAdds += 1;
    return origAdd(type, fn, opts);
  };
  dom.window.removeEventListener = (type, fn, opts) => {
    if (type === "focus") focusRemoves += 1;
    if (type === "store-artwork-updated") artworkEventRemoves += 1;
    return origRemove(type, fn, opts);
  };

  const waitFor = async (predicate, timeoutMs = 2000) => {
    const start = Date.now();
    while (!predicate()) {
      if (Date.now() - start > timeoutMs) {
        throw new Error("Timed out waiting for condition");
      }
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  };

  let activeDetails = 0;
  let maxActiveDetails = 0;
  let totalDetailsCalls = 0;
  let completedDetailsCalls = 0;
  let totalArtworkCalls = 0;
  let completedArtworkCalls = 0;

  dom.window.electron = {
    storeAccounts: {
      gameDetails: async (store, id) => {
        totalDetailsCalls += 1;
        activeDetails += 1;
        if (activeDetails > maxActiveDetails) maxActiveDetails = activeDetails;
        await new Promise(resolve => setTimeout(resolve, 5));
        activeDetails -= 1;
        completedDetailsCalls += 1;
        return { success: true, data: { installed: id === "1", running: false } };
      },
      artwork: async (store, id) => {
        totalArtworkCalls += 1;
        await new Promise(resolve => setTimeout(resolve, 2));
        completedArtworkCalls += 1;
        return { success: true, data: { grid: `grid://${store}/${id}` } };
      },
    },
  };

  const storeMod = await loadHookModule("src/hooks/useStoreGame.js");
  const {
    useStoreGame,
    updateStoreArtwork,
    STORE_IPC_CONCURRENCY,
    STORE_ARTWORK_CACHE_MAX,
  } = storeMod;

  assert.ok(STORE_ARTWORK_CACHE_MAX >= 256);

  // Pre-populate 100 artworks via updateStoreArtwork — none evicted below 256 cap
  for (let i = 0; i < 100; i++) {
    updateStoreArtwork(`steam:pre-${i}`, { grid: `pre://${i}` });
  }

  function StoreProbe({ id }) {
    useStoreGame({ store: "steam", id }, true);
    return null;
  }
  function Harness({ ids }) {
    return React.createElement(
      React.Fragment,
      null,
      ids.map(id => React.createElement(StoreProbe, { key: id, id }))
    );
  }

  const root = createRoot(dom.window.document.getElementById("root"));
  const ids = Array.from({ length: 18 }, (_, i) => String(i));

  await React.act(async () => {
    root.render(React.createElement(Harness, { ids }));
  });
  await React.act(async () => {
    await waitFor(() => completedDetailsCalls >= 18 && completedArtworkCalls >= 18);
    await flushMicrotasks();
  });

  assert.equal(focusAdds, 1, "18 store cards share a single window focus listener");
  assert.equal(artworkEventAdds, 1, "18 store cards share one artwork update listener");
  assert.ok(
    maxActiveDetails <= STORE_IPC_CONCURRENCY,
    `initial mount maxActiveDetails (${maxActiveDetails}) <= ${STORE_IPC_CONCURRENCY}`
  );

  // Trigger window focus -> refreshes through bounded concurrency queue
  const beforeFocusCalls = totalDetailsCalls;
  maxActiveDetails = 0;
  await React.act(async () => {
    dom.window.dispatchEvent(new dom.window.Event("focus"));
    await waitFor(() => completedDetailsCalls >= beforeFocusCalls + 18);
    await flushMicrotasks();
  });
  assert.equal(totalDetailsCalls - beforeFocusCalls, 18);
  assert.ok(
    maxActiveDetails <= STORE_IPC_CONCURRENCY,
    `focus refresh maxActiveDetails (${maxActiveDetails}) <= ${STORE_IPC_CONCURRENCY}`
  );

  // Pre-populated entry #0 is still cached (>64 cap!)
  const beforePre0 = totalArtworkCalls;
  const beforePre0Details = completedDetailsCalls;
  await React.act(async () => {
    root.render(React.createElement(Harness, { ids: ["pre-0"] }));
  });
  await React.act(async () => {
    await waitFor(() => completedDetailsCalls >= beforePre0Details + 1);
    await flushMicrotasks();
  });
  assert.equal(
    totalArtworkCalls,
    beforePre0,
    "artwork #0 survived 100 inserts without evicting at old 64 cap"
  );

  // Unmounting cleans up all shared window listeners
  await React.act(async () => {
    root.unmount();
  });
  assert.equal(focusRemoves, focusAdds);
  assert.equal(artworkEventRemoves, artworkEventAdds);
});

// ---------------------------------------------------------------------------
// 6. Library & card structural regression guards
// ---------------------------------------------------------------------------

test("Library cards avoid dead checkFileExists IPC, hover React state, and per-card listener floods", () => {
  const librarySrc = fs.readFileSync(path.join(ROOT, "src/pages/Library.jsx"), "utf8");
  const storeCardSrc = fs.readFileSync(
    path.join(ROOT, "src/components/StoreOwnedGameCard.jsx"),
    "utf8"
  );
  const collectionCardSrc = fs.readFileSync(
    path.join(ROOT, "src/components/CollectionGameCard.jsx"),
    "utf8"
  );
  const folderCardSrc = fs.readFileSync(
    path.join(ROOT, "src/components/FolderCard.jsx"),
    "utf8"
  );

  // Dead executableExists / checkFileExists removed from InstalledGameCard
  assert.equal(librarySrc.includes("executableExists"), false);
  assert.equal(librarySrc.includes("checkFileExists"), false);

  // Hover React state removed from cards in favor of CSS group-hover
  assert.equal(librarySrc.includes("setIsHovered"), false);
  assert.equal(storeCardSrc.includes("setIsHovered"), false);
  assert.equal(folderCardSrc.includes("setIsHovered"), false);

  // Card components wrapped in React.memo
  assert.match(storeCardSrc, /export default memo\(StoreOwnedGameCard\);/);
  assert.match(collectionCardSrc, /export default memo\(CollectionGameCard\);/);
  assert.match(folderCardSrc, /export default memo\(FolderCard\);/);

  // InstalledGameCard receives boolean isFavorite rather than favorites array
  assert.match(librarySrc, /<InstalledGameCard[\s\S]*?isFavorite=\{favoritesSet\.has/);

  // Logo fetch in InstalledGameCard is gated on list view / context menu / edit dialog
  assert.match(
    librarySrc,
    /const shouldLoadLogo = viewMode === "list" \|\| contextMenuOpen \|\| showEditCoverDialog;/
  );

  // Cloud metadata effect does not depend on `games`
  assert.match(librarySrc, /\}, \[user, isCloudTab\]\);/);
});
