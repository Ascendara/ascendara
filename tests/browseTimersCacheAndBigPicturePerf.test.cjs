const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const esbuild = require("esbuild");

const ROOT = path.resolve(__dirname, "..");
let moduleCounter = 0;

globalThis.__testReact = React;

function rewriteReactImports(source) {
  return source
    .replace(
      /^import\s+React\s*,\s*\{([\s\S]*?)\}\s*from\s*["']react["'];?$/gm,
      (_, names) =>
        `const React = globalThis.__testReact;\nconst {${names}} = globalThis.__testReact;`
    )
    .replace(
      /^import\s+React\s+from\s*["']react["'];?$/gm,
      "const React = globalThis.__testReact;"
    )
    .replace(
      /^import\s*\{([\s\S]*?)\}\s*from\s*["']react["'];?$/gm,
      (_, names) => `const {${names}} = globalThis.__testReact;`
    );
}

function toDataUrl(code, tag) {
  return `data:text/javascript;base64,${Buffer.from(rewriteReactImports(code)).toString("base64")}#${tag}-${moduleCounter++}`;
}

function transformJsx(source, loader = "jsx") {
  return esbuild.transformSync(rewriteReactImports(source), {
    loader,
    jsx: "transform",
    jsxFactory: "globalThis.__testReact.createElement",
    jsxFragment: "globalThis.__testReact.Fragment",
    format: "esm",
  }).code;
}

function createMockLocalStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  let setCalls = 0;
  let getCalls = 0;
  return {
    get length() {
      return store.size;
    },
    getItem(key) {
      getCalls += 1;
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      setCalls += 1;
      store.set(String(key), String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
    get setCalls() {
      return setCalls;
    },
    get getCalls() {
      return getCalls;
    },
    resetCounters() {
      setCalls = 0;
      getCalls = 0;
    },
    _store: store,
  };
}

function withDom(fn) {
  return async () => {
    const dom = new JSDOM(
      "<!doctype html><html><body><div id='root'></div></body></html>",
      {
        url: "http://localhost/",
      }
    );
    const prev = {
      window: globalThis.window,
      document: globalThis.document,
      HTMLElement: globalThis.HTMLElement,
      CustomEvent: globalThis.CustomEvent,
      IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
      IntersectionObserver: globalThis.IntersectionObserver,
    };

    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;

    try {
      await fn(dom);
    } finally {
      dom.window.close();
      for (const [key, value] of Object.entries(prev)) {
        if (value === undefined) delete globalThis[key];
        else globalThis[key] = value;
      }
    }
  };
}

async function flushMicrotasks(ticks = 6) {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

async function loadUseDebridHosts(debridServiceStub) {
  globalThis.__testDebridStub = debridServiceStub;
  const source = fs
    .readFileSync(path.join(ROOT, "src/hooks/useDebridHosts.js"), "utf8")
    .replace(
      /^import \{ getConfiguredProviders, getProvider \} from "@\/services\/downloads\/debridService";$/m,
      "const { getConfiguredProviders, getProvider } = globalThis.__testDebridStub;"
    );
  return import(toDataUrl(source, "useDebridHosts"));
}

async function loadRatingQueueServiceClass() {
  const source = fs
    .readFileSync(path.join(ROOT, "src/services/games/ratingQueueService.js"), "utf8")
    .replace(
      /^import \{ API_URL \} from "@\/config\/api";$/m,
      'const API_URL = "https://api.test";'
    );
  return import(toDataUrl(source, "ratingQueue"));
}

async function loadInstalledGamesServiceClass() {
  const otherFilesSrc = fs.readFileSync(path.join(ROOT, "src/lib/otherFiles.js"), "utf8");
  const otherFilesUrl = toDataUrl(otherFilesSrc, "otherFiles");
  const source = fs
    .readFileSync(
      path.join(ROOT, "src/services/library/installedGamesService.js"),
      "utf8"
    )
    .replace(
      /^import \{ offersVersion \} from "@\/lib\/otherFiles";$/m,
      `import { offersVersion } from ${JSON.stringify(otherFilesUrl)};`
    );
  return import(toDataUrl(source, "installedGames"));
}

async function loadFirebaseServiceWithStubs(stubs) {
  globalThis.__testFirebaseStubs = stubs;
  let source = fs.readFileSync(
    path.join(ROOT, "src/services/firebase/firebaseService.js"),
    "utf8"
  );
  source = source
    .replace(
      /^import \{ getClientVersionHeaders, userAuthenticatedFetch \} from "@\/utils\/authHelper";$/m,
      "const { getClientVersionHeaders, userAuthenticatedFetch } = globalThis.__testFirebaseStubs.authHelper;"
    )
    .replace(
      /^import \{ initializeApp \} from "firebase\/app";$/m,
      "const { initializeApp } = globalThis.__testFirebaseStubs.app;"
    )
    .replace(
      /^import \{([^}]*)\} from "firebase\/auth";$/m,
      (_, names) => `const {${names}} = globalThis.__testFirebaseStubs.auth;`
    )
    .replace(
      /^import \{([^}]*)\} from "firebase\/firestore";$/m,
      (_, names) => `const {${names}} = globalThis.__testFirebaseStubs.firestore;`
    )
    .replace(
      /^import \{ API_URL \} from "@\/config\/api";$/m,
      'const API_URL = "https://api.test";'
    )
    .replace(/import\.meta\.env\.VITE_FIREBASE_API_KEY/g, '"test-key"')
    .replace(/import\.meta\.env\.VITE_FIREBASE_AUTH_DOMAIN/g, '"test.firebaseapp.com"')
    .replace(/import\.meta\.env\.VITE_FIREBASE_PROJECT_ID/g, '"test-project"')
    .replace(/import\.meta\.env\.VITE_FIREBASE_STORAGE_BUCKET/g, '"test.appspot.com"')
    .replace(/import\.meta\.env\.VITE_FIREBASE_MESSAGING_SENDER_ID/g, '"123"')
    .replace(/import\.meta\.env\.VITE_FIREBASE_APP_ID/g, '"1:123:web:abc"')
    .replace(/import\.meta\.env\.VITE_FIREBASE_MEASUREMENT_ID/g, '"G-TEST"');

  return import(toDataUrl(source, "firebaseService"));
}

async function loadAuthContext(stubs) {
  globalThis.__testAuthCtxStubs = stubs;
  let source = fs.readFileSync(path.join(ROOT, "src/context/AuthContext.jsx"), "utf8");
  source = source
    .replace(
      /^import \{([^}]*)\} from "@\/services\/firebase\/firebaseService";$/m,
      (_, names) => `const {${names}} = globalThis.__testAuthCtxStubs.firebase;`
    )
    .replace(
      /^import \{ track \} from "@\/services\/app\/analyticsService";$/m,
      "const { track } = globalThis.__testAuthCtxStubs.analytics;"
    );
  return import(toDataUrl(transformJsx(source), "authContext"));
}

async function loadSearchContext() {
  const source = fs.readFileSync(
    path.join(ROOT, "src/context/SearchContext.jsx"),
    "utf8"
  );
  return import(toDataUrl(transformJsx(source), "searchContext"));
}

async function loadUseGameImage(stubs) {
  globalThis.__testGameImageStubs = stubs;
  const source = fs
    .readFileSync(path.join(ROOT, "src/hooks/useGameImage.js"), "utf8")
    .replace(
      /^import \{ useImageLoader \} from "\.\/useImageLoader";$/m,
      "const { useImageLoader } = globalThis.__testGameImageStubs;"
    )
    .replace(
      /^import \{ headerImageCache, clearGameImageCaches \} from "@\/lib\/gameImageCache";$/m,
      "const { headerImageCache, clearGameImageCaches } = globalThis.__testGameImageStubs;"
    );
  return import(toDataUrl(source, "useGameImage"));
}

async function loadBigPictureGameCard(stubs) {
  globalThis.__testBpCardStubs = stubs;
  const source = fs
    .readFileSync(path.join(ROOT, "src/pages/big-picture/GameCard.jsx"), "utf8")
    .replace(
      /^import \{ Grid \} from "lucide-react";$/m,
      "const { Grid } = globalThis.__testBpCardStubs;"
    )
    .replace(
      /^import \{ displayPlayTime \} from "@\/lib\/playTime";$/m,
      "const { displayPlayTime } = globalThis.__testBpCardStubs;"
    )
    .replace(
      /^import \{ gameImageCache, headerImageCache \} from "@\/lib\/gameImageCache";$/m,
      "const { gameImageCache, headerImageCache } = globalThis.__testBpCardStubs;"
    );
  return import(toDataUrl(transformJsx(source), "bpGameCard"));
}

async function loadBigPictureSurface(stubs) {
  globalThis.__testBpSurfaceStubs = stubs;
  const source = fs
    .readFileSync(path.join(ROOT, "src/pages/big-picture/Surface.jsx"), "utf8")
    .replace(
      /^import \{ PageNavigationContext, availablePageFocusIds, pageFocusIds \} from "\.\/PageHeader";$/m,
      "const { PageNavigationContext, availablePageFocusIds, pageFocusIds } = globalThis.__testBpSurfaceStubs;"
    )
    .replace(
      /^import \{ Database, Gamepad2, Globe \} from "lucide-react";$/m,
      "const { Database, Gamepad2, Globe } = globalThis.__testBpSurfaceStubs;"
    )
    .replace(
      /^import \{ useImageLoader \} from "@\/hooks\/useImageLoader";$/m,
      "const { useImageLoader } = globalThis.__testBpSurfaceStubs;"
    )
    .replace(
      /^import \{ useLanguage \} from "@\/context\/LanguageContext";$/m,
      "const { useLanguage } = globalThis.__testBpSurfaceStubs;"
    )
    .replace(
      /^import \{ useSettings \} from "@\/context\/SettingsContext";$/m,
      "const { useSettings } = globalThis.__testBpSurfaceStubs;"
    )
    .replace(
      /^import \{ gamePagesDisabled \} from "@\/lib\/gamePageAccess";$/m,
      "const { gamePagesDisabled } = globalThis.__testBpSurfaceStubs;"
    )
    .replace(
      /^import \{ gameSource \} from "@\/lib\/combinedSources";$/m,
      "const { gameSource } = globalThis.__testBpSurfaceStubs;"
    )
    .replace(
      /^import \{ gameImageCache \} from "@\/lib\/gameImageCache";$/m,
      "const { gameImageCache } = globalThis.__testBpSurfaceStubs;"
    )
    .replace(
      /^import \{ moveFocus, gameName \} from "\.\/surfaceNavigation";$/m,
      "const { moveFocus, gameName } = globalThis.__testBpSurfaceStubs;"
    )
    .replace(
      /^import \{ scrollSurfaceFocus, cancelSurfaceScroll \} from "\.\/controllerNavigation";$/m,
      "const { scrollSurfaceFocus, cancelSurfaceScroll } = globalThis.__testBpSurfaceStubs;"
    )
    .replace(
      /^import \{ CrossfadeImage \} from "\.\/CrossfadeImage";$/m,
      "const { CrossfadeImage } = globalThis.__testBpSurfaceStubs;"
    );
  return import(toDataUrl(transformJsx(source), "bpSurface"));
}

test(
  "useDebridHosts shares 1 timer and 1 in-flight fetch across 200 cards, reacts to settings changes, and cleans up at 0 subscribers",
  withDom(async () => {
    const activeTimers = new Map();
    let timerSeq = 0;
    let totalTimersCreated = 0;
    const origSetInterval = globalThis.setInterval;
    const origClearInterval = globalThis.clearInterval;

    globalThis.setInterval = (cb, ms) => {
      totalTimersCreated += 1;
      const id = ++timerSeq;
      activeTimers.set(id, { cb, ms });
      return id;
    };
    globalThis.clearInterval = id => {
      activeTimers.delete(id);
    };

    try {
      let torboxFetches = 0;
      let rdFetches = 0;
      let resolveTorbox;
      let resolveRd;

      const providers = {
        torbox: {
          id: "torbox",
          getCachedSupportedHosts: () => ["cached-tb.com"],
          getSupportedHosts: () => {
            torboxFetches += 1;
            return new Promise(resolve => {
              resolveTorbox = resolve;
            });
          },
        },
        realDebrid: {
          id: "realDebrid",
          getCachedSupportedHosts: () => ["cached-rd.com"],
          getSupportedHosts: () => {
            rdFetches += 1;
            return new Promise(resolve => {
              resolveRd = resolve;
            });
          },
        },
      };

      const stub = {
        getProvider: id => providers[id] || null,
        getConfiguredProviders: settings => {
          if (!settings?.debridEnabled) return [];
          return (settings.activeIds || []).map(id => providers[id]).filter(Boolean);
        },
      };

      const { default: useDebridHosts } = await loadUseDebridHosts(stub);

      const snapshots = new Map();
      function Card({ id, settings }) {
        const hosts = useDebridHosts(settings);
        snapshots.set(id, hosts);
        return null;
      }
      function Grid({ count, settings }) {
        return React.createElement(
          React.Fragment,
          null,
          Array.from({ length: count }, (_, i) =>
            React.createElement(Card, { key: i, id: i, settings })
          )
        );
      }

      const container = globalThis.document.getElementById("root");
      const root = createRoot(container);

      // 1. Debrid disabled: 200 cards create 0 timers and 0 fetches
      await React.act(async () => {
        root.render(
          React.createElement(Grid, { count: 200, settings: { debridEnabled: false } })
        );
      });
      assert.equal(activeTimers.size, 0);
      assert.equal(torboxFetches, 0);

      // 2. Enable TorBox across 200 mounted cards: exactly 1 timer and 1 fetch
      const tbSettings = { debridEnabled: true, activeIds: ["torbox"] };
      await React.act(async () => {
        root.render(React.createElement(Grid, { count: 200, settings: tbSettings }));
      });
      assert.equal(activeTimers.size, 1);
      assert.equal(torboxFetches, 1);
      assert.deepEqual(snapshots.get(0), { torbox: ["cached-tb.com"] });
      assert.equal(snapshots.get(0), snapshots.get(199));

      // Trigger interval while first fetch is still in-flight -> deduplicated, still 1 fetch
      const [firstTimer] = activeTimers.values();
      firstTimer.cb();
      assert.equal(torboxFetches, 1);

      // Resolve fetch -> all 200 cards update to fresh domains
      await React.act(async () => {
        resolveTorbox(["fresh-tb.com", "mirror.com"]);
        await flushMicrotasks();
      });
      assert.deepEqual(snapshots.get(0), { torbox: ["fresh-tb.com", "mirror.com"] });
      assert.deepEqual(snapshots.get(199), { torbox: ["fresh-tb.com", "mirror.com"] });

      // 3. Switch settings to Real-Debrid -> old timer cleared, 1 new timer + 1 immediate fetch
      const rdSettings = { debridEnabled: true, activeIds: ["realDebrid"] };
      await React.act(async () => {
        root.render(React.createElement(Grid, { count: 200, settings: rdSettings }));
      });
      assert.equal(activeTimers.size, 1);
      assert.equal(rdFetches, 1);
      await React.act(async () => {
        resolveRd(["fresh-rd.com"]);
        await flushMicrotasks();
      });
      assert.deepEqual(snapshots.get(42), { realDebrid: ["fresh-rd.com"] });

      // 4. Reordering providers keeps the exact same canonical key (0 extra timers/fetches)
      const bothA = { debridEnabled: true, activeIds: ["torbox", "realDebrid"] };
      const bothB = { debridEnabled: true, activeIds: ["realDebrid", "torbox"] };
      await React.act(async () => {
        root.render(React.createElement(Grid, { count: 10, settings: bothA }));
      });
      const timersBeforeReorder = totalTimersCreated;
      const tbBeforeReorder = torboxFetches;
      await React.act(async () => {
        root.render(React.createElement(Grid, { count: 10, settings: bothB }));
      });
      assert.equal(totalTimersCreated, timersBeforeReorder);
      assert.equal(torboxFetches, tbBeforeReorder);

      // 5. Unmount all cards -> 0 active timers
      await React.act(async () => {
        root.unmount();
      });
      assert.equal(activeTimers.size, 0);
    } finally {
      globalThis.setInterval = origSetInterval;
      globalThis.clearInterval = origClearInterval;
      delete globalThis.__testDebridStub;
    }
  })
);

test("ratingQueueService debounces localStorage writes across bursts and flushes on drain and pagehide", async () => {
  const prevStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const prevWindow = globalThis.window;

  const storage = createMockLocalStorage();
  const listeners = new Map();
  globalThis.localStorage = storage;
  globalThis.window = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(type) {
      listeners.get(type)?.forEach(fn => fn());
    },
  };

  let fetchedCount = 0;
  globalThis.fetch = async url => {
    fetchedCount += 1;
    const id = url.split("/").pop();
    return {
      ok: true,
      json: async () => ({ rating: id === "zero-game" ? 0 : 80 + (fetchedCount % 20) }),
    };
  };

  try {
    const { RatingQueueService } = await loadRatingQueueServiceClass();
    const svc = new RatingQueueService();
    svc.delayBetweenRequests = 1;
    svc.saveDebounceMs = 500;

    storage.resetCounters();
    const received = new Map();
    const donePromises = [];

    for (let i = 0; i < 20; i += 1) {
      const id = `game-${i}`;
      donePromises.push(
        new Promise(resolve => {
          svc.subscribe(id, rating => {
            received.set(id, rating);
            resolve(rating);
          });
        })
      );
    }

    await Promise.all(donePromises);
    await flushMicrotasks();

    // 20 ratings fetched in a burst -> flushed once on queue drain (not 20 writes!)
    assert.equal(received.size, 20);
    assert.equal(storage.setCalls, 1);
    const saved = JSON.parse(storage.getItem(svc.storageKey));
    assert.equal(Object.keys(saved).length, 20);

    // pagehide flushes a pending debounced write immediately before the timer expires
    storage.resetCounters();
    svc.cache.set("game-pagehide", { rating: 92, timestamp: Date.now() });
    svc.scheduleSaveToStorage();
    assert.equal(storage.setCalls, 0);
    globalThis.window.dispatchEvent("pagehide");
    assert.equal(storage.setCalls, 1);
    assert.equal(JSON.parse(storage.getItem(svc.storageKey))["game-pagehide"].rating, 92);

    // beforeunload also flushes dirty pending writes, and skips when clean
    storage.resetCounters();
    globalThis.window.dispatchEvent("beforeunload");
    assert.equal(storage.setCalls, 0);
    svc.cache.set("game-unload", { rating: 88, timestamp: Date.now() });
    svc.scheduleSaveToStorage();
    globalThis.window.dispatchEvent("beforeunload");
    assert.equal(storage.setCalls, 1);

    // Zero rating does not schedule a pointless write
    storage.resetCounters();
    await new Promise(resolve => {
      svc.subscribe("zero-game", resolve);
    });
    await flushMicrotasks();
    assert.equal(storage.setCalls, 0);

    svc.dispose();
  } finally {
    if (prevStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevStorage;
    if (prevFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = prevFetch;
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test("installedGamesService O(1) index matches .find() semantics and handles cache invalidation races", async () => {
  const prevWindow = globalThis.window;
  let installed = [
    { game: "Cyberpunk 2077", version: "2.1" },
    { game: "Halo: Combat Evolved", version: "1.0" },
    { game: "Halo Combat Evolved", version: "2.0" }, // duplicate sanitized key -> first must win
    { game: "  Star Wars: Jedi?  ", version: "1.5" },
    { game: "Witcher 3 / Wild Hunt", version: "4.0" },
  ];
  let getGamesCalls = 0;
  let deferredLoad = null;

  globalThis.window = {
    electron: {
      getGames: () => {
        getGamesCalls += 1;
        if (deferredLoad) return deferredLoad;
        return Promise.resolve(installed);
      },
    },
  };

  try {
    const { InstalledGamesService } = await loadInstalledGamesServiceClass();
    const svc = new InstalledGamesService();

    // Sanitized matching with special characters and whitespace
    const r1 = await svc.checkGameStatus("Halo: Combat Evolved");
    assert.equal(r1.isInstalled, true);
    assert.equal(r1.installedGame.version, "1.0"); // exact first-match .find() semantics

    const r2 = await svc.checkGameStatus("Star Wars Jedi", "1.5");
    assert.equal(r2.isInstalled, true);
    assert.equal(r2.needsUpdate, false);

    const r3 = await svc.checkGameStatus("Witcher 3  Wild Hunt", "4.1");
    assert.equal(r3.isInstalled, false);
    assert.equal(r3.needsUpdate, true);

    const r3Exact = await svc.checkGameStatus("Witcher 3 / Wild Hunt", "4.1");
    assert.equal(r3Exact.isInstalled, false);
    assert.equal(r3Exact.needsUpdate, true);

    const r4 = await svc.checkGameStatus("Missing Game");
    assert.equal(r4.isInstalled, false);
    assert.equal(r4.installedGame, null);

    // Only 1 IPC call across all 4 lookups
    assert.equal(getGamesCalls, 1);

    // Invalidation while a load is in-flight must not poison subsequent cache
    svc.invalidateCache();
    let resolveStale;
    deferredLoad = new Promise(resolve => {
      resolveStale = resolve;
    });
    const stalePromise = svc.getInstalledGames();
    // Invalidate mid-flight and update list
    svc.invalidateCache();
    deferredLoad = null;
    installed = [{ game: "Elden Ring", version: "1.12" }];

    const freshStatus = await svc.checkGameStatus("Elden Ring");
    assert.equal(freshStatus.isInstalled, true);

    // Resolve the stale load after fresh cache is populated
    resolveStale([{ game: "Old Stale Game", version: "0.1" }]);
    await stalePromise;

    // Cache must still reflect Elden Ring, not Old Stale Game
    const afterStale = await svc.checkGameStatus("Elden Ring");
    assert.equal(afterStale.isInstalled, true);
    const oldMissing = await svc.checkGameStatus("Old Stale Game");
    assert.equal(oldMissing.isInstalled, false);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test("verifyAscendAccess caches with TTL, deduplicates in-flight calls, enforces hardwareId checks, and invalidates on auth/subscription changes", async () => {
  const prevWindow = globalThis.window;
  const listeners = new Map();
  globalThis.window = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(type) {
      listeners.get(type)?.forEach(fn => fn());
    },
  };

  const origNow = Date.now;
  let now = origNow();
  Date.now = () => now;

  let getDocCalls = 0;
  let docDataByPath = new Map();
  let getDocDelay = null;
  let getDocError = null;
  let authStateCb = null;
  let snapshotCb = null;

  const mockAuth = {
    currentUser: {
      uid: "user-1",
      metadata: { creationTime: new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString() },
    },
  };

  docDataByPath.set("users/user-1", {
    ascendSubscription: { active: true, lifetime: true },
  });

  const noop = () => {};
  const firebaseStubs = {
    authHelper: {
      getClientVersionHeaders: () => ({}),
      userAuthenticatedFetch: async () => ({ ok: true, json: async () => ({}) }),
    },
    app: { initializeApp: () => ({}) },
    auth: {
      getAuth: () => mockAuth,
      createUserWithEmailAndPassword: noop,
      signInWithEmailAndPassword: noop,
      signOut: async () => {
        mockAuth.currentUser = null;
      },
      onAuthStateChanged: (_a, cb) => {
        authStateCb = cb;
        return () => {};
      },
      onIdTokenChanged: () => () => {},
      sendPasswordResetEmail: noop,
      updateProfile: noop,
      sendEmailVerification: noop,
      deleteUser: noop,
      reauthenticateWithCredential: noop,
      EmailAuthProvider: {},
      updatePassword: noop,
      GoogleAuthProvider: class {
        setCustomParameters() {}
      },
      signInWithPopup: noop,
      signInWithRedirect: noop,
      getRedirectResult: noop,
    },
    firestore: {
      getFirestore: () => ({}),
      doc: (_db, ...segments) => ({ path: segments.join("/") }),
      setDoc: async () => {},
      getDoc: async ref => {
        getDocCalls += 1;
        if (getDocDelay) await getDocDelay();
        if (getDocError) throw getDocError;
        const data = docDataByPath.get(ref.path);
        return {
          exists: () => data !== undefined,
          data: () => data,
        };
      },
      updateDoc: async () => {},
      deleteDoc: async () => {},
      serverTimestamp: () => now,
      Timestamp: {},
      collection: noop,
      query: noop,
      where: noop,
      getDocs: async () => ({ empty: true, docs: [] }),
      arrayUnion: noop,
      arrayRemove: noop,
      addDoc: noop,
      orderBy: noop,
      limit: noop,
      writeBatch: noop,
      onSnapshot: (_ref, cb) => {
        snapshotCb = cb;
        return () => {};
      },
      increment: noop,
      startAfter: noop,
      runTransaction: noop,
    },
  };

  try {
    const fb = await loadFirebaseServiceWithStubs(firebaseStubs);

    // 1. 14 concurrent callers share 1 single Firestore getDoc read
    let releaseRead;
    getDocDelay = () =>
      new Promise(resolve => {
        releaseRead = resolve;
      });
    const concurrent = Array.from({ length: 14 }, () => fb.verifyAscendAccess());
    await flushMicrotasks();
    assert.equal(getDocCalls, 1);
    releaseRead();
    getDocDelay = null;
    const results = await Promise.all(concurrent);
    assert.equal(results.length, 14);
    assert.equal(results[0].isSubscribed, true);
    assert.equal(results[13].hasAccess, true);

    // Mutating returned object does not corrupt cache
    results[0].isSubscribed = false;
    const cachedFollowUp = await fb.verifyAscendAccess("hw-any");
    assert.equal(cachedFollowUp.isSubscribed, true);
    assert.equal(getDocCalls, 1); // Subscribed user hits cache even with hardwareId!

    // 2. TTL expiry (45s) triggers a fresh read
    now += 46_000;
    const afterTtl = await fb.verifyAscendAccess();
    assert.equal(afterTtl.isSubscribed, true);
    assert.equal(getDocCalls, 2);

    // 3. forceRefresh bypasses cache
    const forced = await fb.verifyAscendAccess(null, { forceRefresh: true });
    assert.equal(forced.isSubscribed, true);
    assert.equal(getDocCalls, 3);

    // 4. Live snapshot with unrelated field change (bio) does NOT invalidate cache,
    //    whereas subscription cancellation DOES invalidate immediately!
    fb.subscribeToUserData("user-1", () => {});
    snapshotCb({
      exists: () => true,
      data: () => ({ ascendSubscription: { active: true, lifetime: true }, bio: "a" }),
    });
    await fb.verifyAscendAccess();
    assert.equal(getDocCalls, 3);

    snapshotCb({
      exists: () => true,
      data: () => ({ ascendSubscription: { active: true, lifetime: true }, bio: "b" }),
    });
    await fb.verifyAscendAccess();
    assert.equal(getDocCalls, 3);

    // Stripe webhook cancels subscription
    docDataByPath.set("users/user-1", {
      ascendSubscription: { active: false },
      noTrial: true,
      noTrialReason: "cancelled",
    });
    snapshotCb({
      exists: () => true,
      data: () => docDataByPath.get("users/user-1"),
    });
    const afterCancel = await fb.verifyAscendAccess();
    assert.equal(getDocCalls, 4);
    assert.equal(afterCancel.isSubscribed, false);
    assert.equal(afterCancel.noTrial, true);

    // 5. Checkout verified event invalidates cache immediately
    docDataByPath.set("users/user-1", {
      ascendSubscription: { active: true, lifetime: false },
    });
    globalThis.window.dispatchEvent("ascendara:checkout-verified");
    const afterCheckout = await fb.verifyAscendAccess();
    assert.equal(getDocCalls, 5);
    assert.equal(afterCheckout.isSubscribed, true);

    // 6. Trial user cached without hardwareId must NOT skip hardwareId abuse check
    fb.invalidateAscendAccessCache();
    docDataByPath.set("users/user-1", {}); // plain trial user
    docDataByPath.set("users/user-1/private/hardware", undefined);
    docDataByPath.set("hardwareIds/hw-abused", {
      userId: "other-user",
      trialEndDate: { toDate: () => new Date(now - 86_400_000) },
    });
    const withoutHw = await fb.verifyAscendAccess();
    assert.equal(withoutHw.hasAccess, true);
    const readsAfterNoHw = getDocCalls;
    const withHw = await fb.verifyAscendAccess("hw-abused");
    assert.ok(
      getDocCalls > readsAfterNoHw,
      "Expected hardwareId check to bypass no-hw cache"
    );
    assert.equal(withHw.trialBlocked, true);
    assert.equal(withHw.hasAccess, false);

    // 7. User switch via subscribeToAuthChanges invalidates cache
    fb.subscribeToAuthChanges(() => {});
    authStateCb(mockAuth.currentUser);
    mockAuth.currentUser = {
      uid: "user-2",
      metadata: { creationTime: new Date(now).toISOString() },
    };
    docDataByPath.set("users/user-2", { verified: true });
    authStateCb(mockAuth.currentUser);
    const user2Access = await fb.verifyAscendAccess();
    assert.equal(user2Access.isVerified, true);

    // 8. Transient errors are NEVER cached
    fb.invalidateAscendAccessCache();
    getDocError = new Error("network down");
    const errRes = await fb.verifyAscendAccess();
    assert.equal(errRes.error, "network down");
    getDocError = null;
    const recovered = await fb.verifyAscendAccess();
    assert.equal(recovered.isVerified, true);

    // 9. logoutUser invalidates cache
    await fb.logoutUser();
    const afterLogout = await fb.verifyAscendAccess();
    assert.equal(afterLogout.error, "Not authenticated");
  } finally {
    Date.now = origNow;
    delete globalThis.__testFirebaseStubs;
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test(
  "AuthContext memoizes value/callbacks and SearchContext avoids churning consumers when closed",
  withDom(async () => {
    const noopUnsub = () => {};
    let updateDataCalledWith = null;
    const authStubs = {
      firebase: {
        subscribeToAuthChanges: cb => {
          cb({ uid: "u-1", emailVerified: true });
          return noopUnsub;
        },
        subscribeToIdTokenChanges: () => noopUnsub,
        loginUser: async () => ({ success: true }),
        logoutUser: async () => ({ success: true }),
        registerUser: async () => ({ success: true }),
        resetPassword: async () => ({ success: true }),
        updateUserProfile: async () => ({ success: true }),
        changePassword: async () => ({ success: true }),
        deleteAccount: async () => ({ success: true }),
        getUserData: async () => ({ data: { displayName: "Tester" }, error: null }),
        subscribeToUserData: () => noopUnsub,
        updateUserData: async (uid, data) => {
          updateDataCalledWith = { uid, data };
          return { success: true };
        },
        resendVerificationEmail: async () => ({ success: true }),
        reloadCurrentUser: async () => ({ success: true }),
        signInWithGoogle: async () => ({ success: true }),
        getCurrentUser: () => ({ uid: "u-1" }),
        getTwoFactorStatus: async () => ({ pending: false }),
      },
      analytics: { track: () => {} },
    };

    try {
      const { AuthProvider, useAuth } = await loadAuthContext(authStubs);
      const { SearchProvider, useSearch } = await loadSearchContext();

      const authValues = [];
      let authConsumerRenders = 0;
      const AuthConsumer = React.memo(function AuthConsumer() {
        authConsumerRenders += 1;
        authValues.push(useAuth());
        return null;
      });

      let searchConsumerRenders = 0;
      let latestSearch = null;
      const MenuBarLikeConsumer = React.memo(function MenuBarLikeConsumer() {
        searchConsumerRenders += 1;
        latestSearch = useSearch();
        return null;
      });

      let triggerParentRender;
      function Harness() {
        const [, setTick] = React.useState(0);
        triggerParentRender = () => setTick(t => t + 1);
        return React.createElement(
          AuthProvider,
          null,
          React.createElement(AuthConsumer),
          React.createElement(
            SearchProvider,
            null,
            React.createElement(MenuBarLikeConsumer)
          )
        );
      }

      const root = createRoot(globalThis.document.getElementById("root"));
      await React.act(async () => {
        root.render(React.createElement(Harness));
        await flushMicrotasks();
      });

      const rendersBeforeParent = authConsumerRenders;
      const valueBeforeParent = authValues[authValues.length - 1];
      const updateDataFn = valueBeforeParent.updateData;

      // Re-rendering parent without auth state changes must keep AuthContext value stable
      await React.act(async () => {
        triggerParentRender();
      });
      assert.equal(authConsumerRenders, rendersBeforeParent);
      assert.equal(authValues[authValues.length - 1], valueBeforeParent);

      // Stable updateData still uses latest user via userRef
      await React.act(async () => {
        await updateDataFn({ bio: "hello" });
      });
      assert.deepEqual(updateDataCalledWith, { uid: "u-1", data: { bio: "hello" } });

      // SearchContext: registering/unregistering while closed causes 0 consumer re-renders
      const searchRendersClosed = searchConsumerRenders;
      const getItemsBefore = latestSearch.getSearchableItems;
      await React.act(async () => {
        latestSearch.registerSearchable("commands", [{ id: "c1", label: "Cmd" }]);
        latestSearch.registerSearchable("settings", [{ id: "s1", label: "Set" }]);
        latestSearch.registerSearchable("index", [{ id: "i1", label: "Game" }]);
        latestSearch.unregisterSearchable("settings");
      });
      assert.equal(searchConsumerRenders, searchRendersClosed);

      // Opening search syncs registryVersion so GlobalSearch's useMemo recomputes
      await React.act(async () => {
        latestSearch.openSearch("global");
      });
      assert.notEqual(latestSearch.getSearchableItems, getItemsBefore);
      assert.equal(latestSearch.getSearchableItems("commands").length, 1);
      assert.equal(latestSearch.getSearchableItems("index").length, 1);
      assert.equal(latestSearch.getSearchableItems("settings").length, 0);

      // Updating registry while open DOES update getSearchableItems immediately
      const getItemsWhileOpen = latestSearch.getSearchableItems;
      await React.act(async () => {
        latestSearch.registerSearchable("library", [{ id: "l1", label: "Installed" }]);
      });
      assert.notEqual(latestSearch.getSearchableItems, getItemsWhileOpen);
      assert.equal(latestSearch.getSearchableItems("library").length, 1);

      await React.act(async () => {
        root.unmount();
      });
    } finally {
      delete globalThis.__testAuthCtxStubs;
    }
  })
);

test(
  "useGameImage eliminates double IPC when apiImage resolves, reuses headerImageCache without poisoning grid cache, and switches cached games synchronously",
  withDom(async () => {
    const headerImageCache = new Map();
    const clearGameImageCaches = id => headerImageCache.delete(id);

    let ipcCalls = 0;
    const ipcResults = new Map([
      ["Installed Game", "SU5TVEFMTEVE"],
      ["Cached Second Game", "U0VDT05E"],
    ]);
    globalThis.window.electron = {
      getGameImage: async name => {
        ipcCalls += 1;
        return ipcResults.get(name) || null;
      },
    };

    let setApiImageExternal = null;
    const loaderEnabledHistory = [];
    const stubs = {
      headerImageCache,
      clearGameImageCaches,
      useImageLoader: (imgID, opts) => {
        loaderEnabledHistory.push({ imgID, enabled: opts.enabled });
        const [img, setImg] = React.useState(null);
        setApiImageExternal = setImg;
        return {
          cachedImage: opts.enabled ? img : null,
          loading: false,
        };
      },
    };

    try {
      const { useGameImage } = await loadUseGameImage(stubs);
      let latest;
      const renderSnapshots = [];
      function Probe({ game }) {
        latest = useGameImage(game);
        renderSnapshots.push({ game: game?.game, ...latest });
        return null;
      }

      const root = createRoot(globalThis.document.getElementById("root"));

      // 1. Store game (not installed): apiImage resolves -> getGameImage fires ONLY ONCE
      await React.act(async () => {
        root.render(
          React.createElement(Probe, { game: { game: "Store Game", imgID: "img-1" } })
        );
        await flushMicrotasks();
      });
      assert.equal(ipcCalls, 1);
      assert.equal(headerImageCache.has("Store Game"), false); // never poisons cache with null

      await React.act(async () => {
        setApiImageExternal("blob:store-cover");
        await flushMicrotasks();
      });
      assert.equal(ipcCalls, 1, "apiImage resolving must not re-fire getGameImage IPC");
      assert.equal(latest.imageData, "blob:store-cover");

      // 2. Installed game: 1 IPC call populates headerImageCache
      await React.act(async () => {
        root.render(
          React.createElement(Probe, { game: { game: "Installed Game", imgID: "img-2" } })
        );
        await flushMicrotasks();
      });
      assert.equal(ipcCalls, 2);
      assert.equal(latest.imageData, "data:image/jpeg;base64,SU5TVEFMTEVE");
      assert.equal(
        headerImageCache.get("Installed Game"),
        "data:image/jpeg;base64,SU5TVEFMTEVE"
      );

      // 3. Switching to another already-cached game returns cached artwork on first render
      //    and keeps useImageLoader disabled (no 1-render flicker or wasted fetch)
      headerImageCache.set("Cached Second Game", "data:image/jpeg;base64,U0VDT05E");
      loaderEnabledHistory.length = 0;
      renderSnapshots.length = 0;
      await React.act(async () => {
        root.render(
          React.createElement(Probe, {
            game: { game: "Cached Second Game", imgID: "img-3" },
          })
        );
        await flushMicrotasks();
      });
      assert.equal(ipcCalls, 2);
      assert.equal(renderSnapshots[0].imageData, "data:image/jpeg;base64,U0VDT05E");
      assert.equal(renderSnapshots[0].loading, false);
      assert.equal(
        loaderEnabledHistory.some(entry => entry.imgID === "img-3" && entry.enabled),
        false
      );

      // 4. Remounting after view change hits headerImageCache with 0 IPC calls
      await React.act(async () => {
        root.render(null);
      });
      await React.act(async () => {
        root.render(
          React.createElement(Probe, { game: { game: "Installed Game", imgID: "img-2" } })
        );
        await flushMicrotasks();
      });
      assert.equal(ipcCalls, 2);
      assert.equal(latest.imageData, "data:image/jpeg;base64,SU5TVEFMTEVE");

      // 5. game-assets-updated clears cache and reloads once
      ipcResults.set("Installed Game", "VVBEQVRFRA==");
      await React.act(async () => {
        globalThis.window.dispatchEvent(
          new globalThis.CustomEvent("game-assets-updated", {
            detail: { gameName: "Installed Game" },
          })
        );
        await flushMicrotasks();
      });
      assert.equal(ipcCalls, 3);
      assert.equal(latest.imageData, "data:image/jpeg;base64,VVBEQVRFRA==");

      await React.act(async () => {
        root.unmount();
      });
    } finally {
      delete globalThis.__testGameImageStubs;
    }
  })
);

test(
  "Big Picture GameCard and SurfaceGame reuse cover caches and share a single IntersectionObserver",
  withDom(async () => {
    const gameImageCache = new Map();
    const headerImageCache = new Map();

    let observerInstances = 0;
    const observedElements = new Map();
    globalThis.IntersectionObserver = class FakeIntersectionObserver {
      constructor(cb) {
        observerInstances += 1;
        this.cb = cb;
      }
      observe(el) {
        observedElements.set(el, this);
      }
      unobserve(el) {
        observedElements.delete(el);
      }
      disconnect() {
        observedElements.clear();
      }
      triggerAll() {
        const entries = Array.from(observedElements.keys()).map(target => ({
          target,
          isIntersecting: true,
        }));
        this.cb(entries);
      }
    };

    const ipcCalls = [];
    globalThis.window.electron = {
      getGameImage: async (name, type) => {
        ipcCalls.push(`${name}:${type}`);
        return Buffer.from(`${name}-${type}`).toString("base64");
      },
    };

    const cardStubs = {
      Grid: () => null,
      displayPlayTime: () => 120,
      gameImageCache,
      headerImageCache,
    };

    const surfaceStubs = {
      PageNavigationContext: React.createContext(null),
      availablePageFocusIds: () => [],
      pageFocusIds: [],
      Database: () => null,
      Gamepad2: () => null,
      Globe: () => null,
      useImageLoader: () => ({ cachedImage: null }),
      useLanguage: () => ({ t: k => k }),
      useSettings: () => ({ settings: {} }),
      gamePagesDisabled: () => false,
      gameSource: () => null,
      gameImageCache,
      moveFocus: () => null,
      gameName: g => g.game || g.name,
      scrollSurfaceFocus: () => {},
      cancelSurfaceScroll: () => {},
      CrossfadeImage: () => null,
    };

    try {
      const { GameCard } = await loadBigPictureGameCard(cardStubs);
      const { SurfaceGame } = await loadBigPictureSurface(surfaceStubs);

      const root = createRoot(globalThis.document.getElementById("root"));
      const games = Array.from({ length: 10 }, (_, i) => ({ game: `BP Game ${i}` }));

      // 1. Mount 10 SurfaceGame cards -> only 1 shared IntersectionObserver instance
      await React.act(async () => {
        root.render(
          React.createElement(
            React.Fragment,
            null,
            games.map(g =>
              React.createElement(SurfaceGame, {
                key: g.game,
                game: g,
                focus: {},
                onClick: () => {},
              })
            )
          )
        );
      });
      assert.equal(observerInstances, 1);
      assert.equal(ipcCalls.length, 0); // lazy until intersecting

      // Intersect all 10 cards -> 10 grid IPC calls populate gameImageCache
      const observer = observedElements.values().next().value;
      await React.act(async () => {
        observer.triggerAll();
        await flushMicrotasks();
      });
      assert.equal(ipcCalls.length, 10);
      assert.equal(gameImageCache.size, 10);

      // Flipping views (unmount & remount SurfaceGame) -> 0 new IPC calls!
      await React.act(async () => {
        root.render(null);
      });
      await React.act(async () => {
        root.render(
          React.createElement(
            React.Fragment,
            null,
            games.map(g =>
              React.createElement(SurfaceGame, {
                key: g.game,
                game: g,
                focus: {},
                onClick: () => {},
              })
            )
          )
        );
        await flushMicrotasks();
      });
      const observer2 = observedElements.values().next().value;
      await React.act(async () => {
        observer2?.triggerAll();
        await flushMicrotasks();
      });
      assert.equal(observerInstances, 1); // still the exact same shared observer
      assert.equal(ipcCalls.length, 10); // 0 new IPC reads!

      // 2. Big Picture GameCard: hero uses headerImageCache, grid reuses gameImageCache
      await React.act(async () => {
        root.render(
          React.createElement(
            React.Fragment,
            null,
            React.createElement(GameCard, {
              game: games[0],
              index: 0,
              isSelected: false,
              onClick: () => {},
              isGridMode: false,
              t: k => k,
            }),
            React.createElement(GameCard, {
              game: games[1],
              index: 1,
              isSelected: false,
              onClick: () => {},
              isGridMode: false,
              t: k => k,
            })
          )
        );
        await flushMicrotasks();
      });
      // Hero card fetched "header" once; index 1 reused gameImageCache ("grid") with 0 IPC!
      assert.equal(ipcCalls.length, 11);
      assert.equal(ipcCalls[10], "BP Game 0:header");
      assert.equal(headerImageCache.has("BP Game 0"), true);
      assert.notEqual(headerImageCache.get("BP Game 0"), gameImageCache.get("BP Game 0"));

      // Remounting Hero + Grid cards -> 0 new IPC calls!
      await React.act(async () => {
        root.render(null);
      });
      await React.act(async () => {
        root.render(
          React.createElement(
            React.Fragment,
            null,
            React.createElement(GameCard, {
              game: games[0],
              index: 0,
              isSelected: false,
              onClick: () => {},
              isGridMode: false,
              t: k => k,
            }),
            React.createElement(GameCard, {
              game: games[1],
              index: 1,
              isSelected: false,
              onClick: () => {},
              isGridMode: false,
              t: k => k,
            })
          )
        );
        await flushMicrotasks();
      });
      assert.equal(ipcCalls.length, 11);

      // 3. Stale in-flight SurfaceGame IPC must not overwrite a recycled card's artwork
      let resolveSlowA;
      globalThis.window.electron.getGameImage = name => {
        if (name === "Slow Game A") {
          return new Promise(resolve => {
            resolveSlowA = resolve;
          });
        }
        return Promise.resolve(Buffer.from("Fast Game B").toString("base64"));
      };

      await React.act(async () => {
        root.render(
          React.createElement(SurfaceGame, {
            game: { game: "Slow Game A" },
            focus: {},
            onClick: () => {},
          })
        );
        await flushMicrotasks();
      });
      const obsA = observedElements.values().next().value;
      await React.act(async () => {
        obsA?.triggerAll();
        await flushMicrotasks();
      });

      // Switch recycled SurfaceGame to Fast Game B before Slow Game A resolves
      await React.act(async () => {
        root.render(
          React.createElement(SurfaceGame, {
            game: { game: "Fast Game B" },
            focus: {},
            onClick: () => {},
          })
        );
        await flushMicrotasks();
      });
      const obsB = observedElements.values().next().value;
      await React.act(async () => {
        obsB?.triggerAll();
        await flushMicrotasks();
      });
      const expectedB = `data:image/jpeg;base64,${Buffer.from("Fast Game B").toString("base64")}`;
      assert.equal(
        globalThis.document.querySelector("img")?.getAttribute("src"),
        expectedB
      );

      // Now resolve Slow Game A: must NOT clobber Fast Game B's rendered img
      await React.act(async () => {
        resolveSlowA(Buffer.from("Slow Game A").toString("base64"));
        await flushMicrotasks();
      });
      assert.equal(
        globalThis.document.querySelector("img")?.getAttribute("src"),
        expectedB
      );

      await React.act(async () => {
        root.unmount();
      });
    } finally {
      delete globalThis.__testBpCardStubs;
      delete globalThis.__testBpSurfaceStubs;
    }
  })
);
