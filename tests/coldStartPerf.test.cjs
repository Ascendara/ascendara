const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { loadModule } = require("./helpers/loadModule.cjs");

const ROOT = path.resolve(__dirname, "..");
const UPDATES_PATH = require.resolve("../electron/modules/system/updates.js");

function readSource(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8");
}

function loadUpdatesHarness({ axiosGet, appVersion = "12.5.0" } = {}) {
  const handlers = {};
  const sentEvents = [];
  const fsExtra = {
    ...fs,
    remove: target => fs.promises.rm(target, { recursive: true, force: true }),
  };

  const axios = async () => {
    throw new Error("unexpected axios() call");
  };
  axios.get = axiosGet;

  const installUpdate = async () => {};
  installUpdate.cleanupStaleUpdates = async () => {};

  const realLoad = Module._load;
  Module._load = function (request, ...rest) {
    if (request === "fs-extra") return fsExtra;
    if (request === "axios") return axios;
    if (request === "electron") {
      return {
        ipcMain: {
          handle(channel, handler) {
            handlers[channel] = handler;
          },
        },
        BrowserWindow: {
          getAllWindows: () => [
            {
              isDestroyed: () => false,
              webContents: {
                send(channel, payload) {
                  sentEvents.push({ channel, payload });
                },
              },
            },
          ],
        },
        app: { getPath: () => os.tmpdir() },
        powerSaveBlocker: { start: () => 1, stop() {} },
        shell: { openExternal: async () => {} },
      };
    }
    if (request === "../core/config") {
      return {
        API_URL: "https://api.ascendara.test",
        appVersion,
        appBranch: "live",
        testingVersion: "",
        isDev: false,
        isWindows: false,
        isPortable: false,
        isLinux: true,
        TIMESTAMP_FILE: "",
        TESTING_BRANCH_FILE: "",
        testingReleaseTag: branch => branch,
        LANG_DIR: "",
        appDirectory: "",
      };
    }
    if (request === "../core/utils") return { updateTimestampFile() {} };
    if (request === "../core/settings") {
      return {
        getSettingsManager: () => ({
          getSettings: () => ({}),
          hasSettingsLoadError: () => false,
        }),
      };
    }
    if (request === "../app/translations") {
      return { runTranslation: async () => {}, isTranslationRunning: () => false };
    }
    if (request === "./install-update") return installUpdate;
    if (request === "./differential-update") {
      return { downloadDifferentialUpdate: async () => {} };
    }
    if (request === "./mac-updates") {
      return {
        resolveMacUpdate: async () => {
          throw new Error("unexpected");
        },
        downloadMacDelta: async () => {},
        cacheMacBuild: async () => {},
        pruneMacCache: async () => {},
        sha256File: async () => "",
      };
    }
    return realLoad.call(this, request, ...rest);
  };

  delete require.cache[UPDATES_PATH];
  try {
    const updates = require(UPDATES_PATH);
    updates.registerUpdateHandlers();
    return { updates, handlers, sentEvents };
  } finally {
    Module._load = realLoad;
    delete require.cache[UPDATES_PATH];
  }
}

// ---------------------------------------------------------------------------
// 1. Non-blocking checkBrokenVersion() + is-broken-version IPC contract
// ---------------------------------------------------------------------------

test("electron/app.js starts checkBrokenVersion without awaiting before app.whenReady", () => {
  const appSource = readSource("electron/app.js");
  assert.doesNotMatch(appSource, /\bawait\s+updates\.checkBrokenVersion\s*\(/);
  assert.match(appSource, /void\s+updates\.checkBrokenVersion\s*\(/);
  assert.ok(
    appSource.indexOf("void updates.checkBrokenVersion()") <
      appSource.indexOf("app.whenReady().then"),
    "checkBrokenVersion should launch in the background before app.whenReady"
  );
});

test("is-broken-version awaits in-flight checkBrokenVersion and notifies windows when broken", async () => {
  let resolveRequest;
  let calls = 0;
  const { updates, handlers, sentEvents } = loadUpdatesHarness({
    appVersion: "12.5.0",
    axiosGet: url => {
      calls++;
      assert.equal(url, "https://api.ascendara.test/app/brokenversions");
      return new Promise(resolve => {
        resolveRequest = resolve;
      });
    },
  });

  // Start background check without awaiting: control returns immediately.
  const firstCheck = updates.checkBrokenVersion();
  const duplicateCheck = updates.checkBrokenVersion();
  assert.equal(firstCheck, duplicateCheck, "concurrent calls should deduplicate");
  assert.equal(calls, 1);

  // Renderer invokes is-broken-version while the network call is still in flight.
  let settled = false;
  const ipcPromise = handlers["is-broken-version"]().then(val => {
    settled = true;
    return val;
  });

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, "IPC should wait for in-flight broken-version check");

  resolveRequest({ data: ["12.4.0", "12.5.0"] });
  const [checkResult, ipcResult] = await Promise.all([firstCheck, ipcPromise]);

  assert.equal(checkResult, true);
  assert.equal(ipcResult, true);
  assert.deepEqual(sentEvents, [{ channel: "broken-version-detected", payload: true }]);
  // Subsequent IPC calls resolve immediately from cached state.
  assert.equal(await handlers["is-broken-version"](), true);
});

test("is-broken-version returns false cleanly on bounded IPC timeout and late broken detection still broadcasts", async () => {
  let resolveStalled;
  const { updates, handlers, sentEvents } = loadUpdatesHarness({
    appVersion: "12.5.0",
    axiosGet: () =>
      new Promise(resolve => {
        resolveStalled = resolve;
      }),
  });

  // Intercept setTimeout to trigger the 10s IPC timeout immediately in-test.
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...args) =>
    realSetTimeout(fn, ms >= 10000 ? 10 : ms, ...args);

  try {
    const checkPromise = updates.checkBrokenVersion();
    const timedOutResult = await handlers["is-broken-version"]();
    assert.equal(timedOutResult, false);

    // Late arrival still marks broken and notifies open windows.
    resolveStalled({ data: ["12.5.0"] });
    assert.equal(await checkPromise, true);
    assert.deepEqual(sentEvents, [{ channel: "broken-version-detected", payload: true }]);
    assert.equal(await handlers["is-broken-version"](), true);
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
});

test("checkBrokenVersion resolves cleanly to false on offline error or malformed payload", async () => {
  const offline = loadUpdatesHarness({
    axiosGet: async () => {
      const err = new Error("connect ECONNREFUSED");
      err.code = "ECONNREFUSED";
      throw err;
    },
  });
  const offlineCheck = offline.updates.checkBrokenVersion();
  assert.equal(await offline.handlers["is-broken-version"](), false);
  assert.equal(await offlineCheck, false);
  assert.deepEqual(offline.sentEvents, []);

  const malformed = loadUpdatesHarness({
    axiosGet: async () => ({ data: { broken: true } }),
  });
  await malformed.updates.checkBrokenVersion();
  assert.equal(await malformed.handlers["is-broken-version"](), false);
  assert.deepEqual(malformed.sentEvents, []);
});

// ---------------------------------------------------------------------------
// 2. Lazy-loaded non-English bundled translation files
// ---------------------------------------------------------------------------

test("src/i18n.js statically imports only en.json and lazily imports all other bundled locales", async () => {
  const i18nSource = readSource("src/i18n.js");
  const { baseLanguages } = await loadModule("src/lib/languages.js");

  assert.match(i18nSource, /import\s+en\s+from\s+["']\.\/translations\/en\.json["']/);
  for (const code of Object.keys(baseLanguages)) {
    if (code === "en") continue;
    assert.doesNotMatch(
      i18nSource,
      new RegExp(`import\\s+\\w+\\s+from\\s+["']\\./translations/${code}\\.json["']`),
      `bundled locale ${code} must not be statically imported`
    );
    assert.match(
      i18nSource,
      new RegExp(`import\\(["']\\./translations/${code}\\.json["']\\)`),
      `bundled locale ${code} must have a Vite-splittable dynamic import loader`
    );
  }
});

test("lazy bundled locale loading keeps English sync, merges overlays on load, deduplicates, and preserves offline list", async () => {
  // Build an isolated in-memory ESM graph for src/i18n.js and languageService.js
  // with a real i18next instance and controlled dynamic imports.
  const i18next = require("i18next");
  const instance = i18next.createInstance();

  const enJson = JSON.parse(readSource("src/translations/en.json"));
  const ptJson = JSON.parse(readSource("src/translations/pt.json"));
  const deJson = JSON.parse(readSource("src/translations/de.json"));
  const { default: realDebridResources } = await loadModule(
    "src/i18n/realDebridResources.js"
  );
  const { default: featureCenterResources } = await loadModule(
    "src/i18n/featureCenterResources.js"
  );
  const { baseLanguages } = await loadModule("src/lib/languages.js");

  let deImportCount = 0;
  let ptImportCount = 0;
  let failFrOnce = true;

  const mockLoaders = {
    pt: async () => {
      ptImportCount++;
      return { default: ptJson };
    },
    de: async () => {
      deImportCount++;
      await new Promise(resolve => setTimeout(resolve, 15));
      return { default: deJson };
    },
    fr: async () => {
      if (failFrOnce) {
        failFrOnce = false;
        throw new Error("chunk load failed");
      }
      return { default: { common: { close: "Fermer" } } };
    },
  };

  // Transform src/i18n.js so its bare imports bind to our isolated i18next
  // instance and mock dynamic loaders while exercising the real module logic.
  let i18nSrc = readSource("src/i18n.js");
  i18nSrc = i18nSrc
    .replace(
      'import i18n from "i18next";',
      "const i18n = globalThis.__TEST_I18N_INSTANCE__;"
    )
    .replace(
      'import { initReactI18next } from "react-i18next";',
      "const initReactI18next = { type: '3rdParty', init() {} };"
    )
    .replace(
      'import en from "./translations/en.json";',
      "const en = globalThis.__TEST_EN_JSON__;"
    )
    .replace(
      'import realDebridResources from "./i18n/realDebridResources";',
      "const realDebridResources = globalThis.__TEST_RD_RES__;"
    )
    .replace(
      'import featureCenterResources from "./i18n/featureCenterResources";',
      "const featureCenterResources = globalThis.__TEST_FC_RES__;"
    )
    .replace(
      'import { baseLanguages } from "./lib/languages";',
      "const baseLanguages = globalThis.__TEST_BASE_LANGS__;"
    )
    .replace(
      /const bundledLocaleLoaders = \{[\s\S]*?\};/,
      "const bundledLocaleLoaders = globalThis.__TEST_LOCALE_LOADERS__;"
    );

  const i18nUrl = `data:text/javascript;base64,${Buffer.from(i18nSrc).toString("base64")}`;

  let langSvcSrc = readSource("src/services/app/languageService.js")
    .replace(
      'import i18n from "i18next";',
      "const i18n = globalThis.__TEST_I18N_INSTANCE__;"
    )
    .replace(/from\s+["']@\/i18n["']/, `from ${JSON.stringify(i18nUrl)}`)
    .replace(
      'import { baseLanguages, getLanguageInfo } from "@/lib/languages";',
      "const { baseLanguages, getLanguageInfo } = globalThis.__TEST_LANG_LIB__;"
    );
  const langSvcUrl = `data:text/javascript;base64,${Buffer.from(langSvcSrc).toString("base64")}`;

  const langLib = await loadModule("src/lib/languages.js");
  const getLanguageFileCalls = [];
  const startTranslationCalls = [];

  const prevWindow = globalThis.window;
  globalThis.__TEST_I18N_INSTANCE__ = instance;
  globalThis.__TEST_EN_JSON__ = enJson;
  globalThis.__TEST_RD_RES__ = realDebridResources;
  globalThis.__TEST_FC_RES__ = featureCenterResources;
  globalThis.__TEST_BASE_LANGS__ = baseLanguages;
  globalThis.__TEST_LOCALE_LOADERS__ = mockLoaders;
  globalThis.__TEST_LANG_LIB__ = langLib;
  globalThis.window = {
    electron: {
      onTranslationProgress: () => () => {},
      getTranslationProgress: async () => null,
      getLanguageFile: async code => {
        getLanguageFileCalls.push(code);
        if (code === "ko") return { common: { close: "닫기" } };
        return null;
      },
      startTranslation: async code => {
        startTranslationCalls.push(code);
        return false;
      },
      cancelTranslation: async () => {},
      getDownloadedLanguages: async () => [],
      languageFileExists: async () => false,
    },
  };

  try {
    const i18nMod = await import(i18nUrl);
    const langSvc = await import(langSvcUrl);

    // English is loaded synchronously with overlays applied.
    assert.equal(langSvc.isLanguageLoaded("en"), true);
    assert.equal(instance.t("realDebrid.title"), realDebridResources.title);
    assert.equal(
      instance.t("featureCenters.system.title"),
      featureCenterResources.en.featureCenters.system.title
    );

    // Non-English bundled locales (including pt which has featureCenterResources) are NOT loaded yet.
    assert.equal(langSvc.isLanguageLoaded("pt"), false);
    assert.equal(langSvc.isLanguageLoaded("de"), false);
    assert.equal(instance.hasResourceBundle("pt", "translation"), false);

    // Offline availability still includes all 12 bundled locales.
    const available = await langSvc.getAvailableLanguages();
    const availableIds = new Set(available.map(l => l.id));
    for (const code of Object.keys(baseLanguages)) {
      assert.equal(availableIds.has(code), true, `missing bundled language ${code}`);
    }

    // Switching to pt loads the bundled chunk + merges featureCenterResources.pt without hitting disk IPC.
    await langSvc.changeLanguage("pt");
    assert.equal(ptImportCount, 1);
    assert.deepEqual(getLanguageFileCalls, []);
    assert.deepEqual(startTranslationCalls, []);
    assert.equal(langSvc.isLanguageLoaded("pt"), true);
    assert.equal(instance.language, "pt");
    assert.equal(
      instance.t("featureCenters.system.title"),
      featureCenterResources.pt.featureCenters.system.title
    );

    // Concurrent loads for the same locale deduplicate to a single chunk import.
    const [r1, r2] = await Promise.all([
      i18nMod.loadBundledLanguage("de"),
      i18nMod.loadBundledLanguage("de"),
    ]);
    assert.equal(r1, true);
    assert.equal(r2, true);
    assert.equal(deImportCount, 1);
    assert.equal(langSvc.isLanguageLoaded("de"), true);

    // Failed chunk import rejects cleanly without locking out retries.
    await assert.rejects(() => langSvc.changeLanguage("fr"), /chunk load failed/);
    assert.equal(langSvc.isLanguageLoaded("fr"), false);
    await langSvc.changeLanguage("fr");
    assert.equal(langSvc.isLanguageLoaded("fr"), true);
    assert.equal(instance.t("common.close"), "Fermer");

    // External downloaded languages still load via electron.getLanguageFile().
    await langSvc.changeLanguage("ko");
    assert.deepEqual(getLanguageFileCalls, ["ko"]);
    assert.equal(langSvc.isLanguageLoaded("ko"), true);
    assert.equal(instance.t("common.close"), "닫기");
  } finally {
    globalThis.window = prevWindow;
    delete globalThis.__TEST_I18N_INSTANCE__;
    delete globalThis.__TEST_EN_JSON__;
    delete globalThis.__TEST_RD_RES__;
    delete globalThis.__TEST_FC_RES__;
    delete globalThis.__TEST_BASE_LANGS__;
    delete globalThis.__TEST_LOCALE_LOADERS__;
    delete globalThis.__TEST_LANG_LIB__;
  }
});

// ---------------------------------------------------------------------------
// 3. Deferred route-chunk preloading until after boot
// ---------------------------------------------------------------------------

test("src/app.jsx defers pagePreloads until splashDone and afterBoot instead of running at module load", () => {
  const appSource = readSource("src/app.jsx");
  assert.doesNotMatch(appSource, /pagePreloads\.forEach\s*\(/);
  assert.match(
    appSource,
    /if \(!splashDone\) return undefined;\s*return scheduleDeferredPagePreloads\s*\(\s*getRegisteredPagePreloads\(\)\s*,\s*afterBoot\s*\)/
  );
});

test("scheduleDeferredPagePreloads uses requestIdleCallback and cancelIdleCallback when available", async () => {
  const { scheduleDeferredPagePreloads } = await loadModule("src/lib/preloadPages.js", {
    fresh: true,
  });

  const prevRIC = globalThis.requestIdleCallback;
  const prevCIC = globalThis.cancelIdleCallback;
  const scheduled = new Map();
  let nextHandle = 1;
  const cancelledHandles = [];

  globalThis.requestIdleCallback = cb => {
    const id = nextHandle++;
    scheduled.set(id, cb);
    return id;
  };
  globalThis.cancelIdleCallback = id => {
    cancelledHandles.push(id);
    scheduled.delete(id);
  };

  try {
    const runs = [];
    const cancel = scheduleDeferredPagePreloads(
      [async () => runs.push("first"), async () => runs.push("second")],
      () => Promise.resolve()
    );
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(scheduled.size, 1);
    assert.deepEqual(runs, []);

    // Fire the first idle callback -> schedules the second one.
    const [[firstId, firstCb]] = [...scheduled.entries()];
    scheduled.delete(firstId);
    firstCb();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(runs, ["first"]);
    assert.equal(scheduled.size, 1);

    // Cancelling clears the pending idle callback so the second chunk never runs.
    const [[secondId]] = [...scheduled.entries()];
    cancel();
    assert.deepEqual(cancelledHandles, [secondId]);
    assert.equal(scheduled.size, 0);
  } finally {
    globalThis.requestIdleCallback = prevRIC;
    globalThis.cancelIdleCallback = prevCIC;
  }
});

test("scheduleDeferredPagePreloads waits for boot, staggers chunks, tolerates errors, and cancels cleanly", async () => {
  const { scheduleDeferredPagePreloads, memoizeChunkLoad } = await loadModule(
    "src/lib/preloadPages.js",
    { fresh: true }
  );

  let releaseBoot;
  const bootPromise = new Promise(resolve => {
    releaseBoot = resolve;
  });

  const executed = [];
  const preloads = [
    async () => executed.push("a"),
    async () => {
      executed.push("b-fail");
      throw new Error("network blip");
    },
    async () => executed.push("c"),
  ];

  const cancel = scheduleDeferredPagePreloads(preloads, () => bootPromise, {
    fallbackDelayMs: 5,
  });

  // Before boot completes, nothing should have preloaded.
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(executed, []);

  // Release boot -> all three run in order despite the middle failure.
  releaseBoot();
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual(executed, ["a", "b-fail", "c"]);
  cancel();

  // Cancellation prevents queued chunks from executing.
  const cancelledRuns = [];
  let releaseSecondBoot;
  const secondBoot = new Promise(resolve => {
    releaseSecondBoot = resolve;
  });
  const cancelEarly = scheduleDeferredPagePreloads(
    [async () => cancelledRuns.push("never")],
    () => secondBoot,
    { fallbackDelayMs: 5 }
  );
  cancelEarly();
  releaseSecondBoot();
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(cancelledRuns, []);

  // memoizeChunkLoad deduplicates concurrent calls and retries after failure.
  let attempts = 0;
  const flaky = memoizeChunkLoad(async () => {
    attempts++;
    if (attempts === 1) throw new Error("first failure");
    return { default: "ok" };
  });
  await assert.rejects(() => flaky(), /first failure/);
  const [m1, m2] = await Promise.all([flaky(), flaky()]);
  assert.equal(attempts, 2);
  assert.deepEqual(m1, { default: "ok" });
  assert.strictEqual(m1, m2);
});

// ---------------------------------------------------------------------------
// 4. Lazy persistent <Search /> mount & deferred useGameIndexSearch
// ---------------------------------------------------------------------------

test("Layout.jsx lazily mounts persistent Search with loading fallback and boot loadGate hold", () => {
  const layoutSource = readSource("src/components/Layout.jsx");
  assert.doesNotMatch(layoutSource, /import\s+Search\s+from\s+["']@\/pages\/Search["']/);
  assert.match(layoutSource, /import\(["']@\/pages\/Search["']\)/);
  assert.match(
    layoutSource,
    /const \[hasVisitedSearch, setHasVisitedSearch\] = useState\(isSearchPage\)/
  );
  assert.match(
    layoutSource,
    /const shouldMountSearch = hasVisitedSearch \|\| isSearchPage/
  );
  assert.match(layoutSource, /\{shouldMountSearch && \(\s*<PersistentSearch/);
  assert.doesNotMatch(layoutSource, /<Suspense\s+fallback=\{null\}/);
  assert.match(layoutSource, /<Suspense\s+fallback=\{<SearchLoadingFallback \/>\}/);
  assert.match(layoutSource, /useEffect\(\(\) => holdLoad\(\), \[\]\)/);
});

test("useGameIndexSearch defers catalog loading until search opens and invalidates on refresh/mature change", async () => {
  const hookSource = readSource("src/hooks/useGameIndexSearch.js");
  assert.match(
    hookSource,
    /const \{ isOpen, searchContext, registerSearchable, unregisterSearchable \} = useSearch\(\)/
  );
  assert.match(hookSource, /if \(!shouldLoadIndex\)/);

  // Execute the real hook with React + JSDOM to verify runtime deferral and invalidation.
  const { JSDOM } = require("jsdom");
  const React = require("react");
  const { createRoot } = require("react-dom/client");
  const { act } = React;
  const matureLib = await loadModule("src/lib/matureContent.js");

  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>");
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  let isOpenState = false;
  let searchContextState = "global";
  let showMatureState = false;
  let getAllGamesCalls = 0;
  let clearCacheCalls = 0;
  let latestLoading = false;
  let pendingGamesResolver = null;
  const registered = new Map();
  let gamesPayload = [
    { gameID: "1", game: "Safe Game", category: ["Action"], online: true },
    { gameID: "2", game: "Adult Game", category: ["NSFW"], online: false },
  ];

  const registerSearchable = (type, items) => registered.set(type, items);
  const unregisterSearchable = type => registered.delete(type);

  const rewritten = hookSource
    .replace(
      'import { useEffect, useRef, useState } from "react";',
      "const { useEffect, useRef, useState } = globalThis.__TEST_REACT__;"
    )
    .replace(
      'import { useSearch } from "@/context/SearchContext";',
      "const useSearch = () => globalThis.__TEST_SEARCH__();"
    )
    .replace(
      'import gameService from "@/services/games/gameService";',
      "const gameService = globalThis.__TEST_GAME_SERVICE__;"
    )
    .replace(
      'import { useSettings } from "@/context/SettingsContext";',
      "const useSettings = () => globalThis.__TEST_SETTINGS__();"
    )
    .replace(
      'import { filterMatureGames } from "@/lib/matureContent";',
      "const filterMatureGames = globalThis.__TEST_FILTER_MATURE__;"
    );

  globalThis.__TEST_REACT__ = React;
  globalThis.__TEST_SEARCH__ = () => ({
    isOpen: isOpenState,
    searchContext: searchContextState,
    registerSearchable,
    unregisterSearchable,
  });
  globalThis.__TEST_SETTINGS__ = () => ({
    settings: { seeInappropriateContent: showMatureState },
  });
  globalThis.__TEST_GAME_SERVICE__ = {
    getAllGames: async () => {
      getAllGamesCalls++;
      if (pendingGamesResolver === "defer") {
        return new Promise(resolve => {
          pendingGamesResolver = resolve;
        });
      }
      return { games: gamesPayload };
    },
    clearMemoryCache: () => {
      clearCacheCalls++;
    },
  };
  globalThis.__TEST_FILTER_MATURE__ = matureLib.filterMatureGames;

  const rootEl = dom.window.document.getElementById("root");
  const root = createRoot(rootEl);

  try {
    const { useGameIndexSearch } = await import(
      `data:text/javascript;base64,${Buffer.from(rewritten).toString("base64")}#hook`
    );

    function Harness() {
      const { isLoading } = useGameIndexSearch();
      latestLoading = isLoading;
      return null;
    }

    // Cold start with search closed: zero catalog loads.
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    assert.equal(getAllGamesCalls, 0);
    assert.equal(registered.has("index"), false);

    // Scoped library search does not trigger full catalog indexing.
    isOpenState = true;
    searchContextState = "library";
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    assert.equal(getAllGamesCalls, 0);
    assert.equal(registered.has("index"), false);

    // Opening global search loads once and filters mature games when showMature is false.
    searchContextState = "global";
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    assert.equal(getAllGamesCalls, 1);
    assert.equal(registered.get("index").length, 1);
    assert.equal(registered.get("index")[0].label, "Safe Game");

    // Closing and reopening without changes reuses loaded state without re-fetching.
    isOpenState = false;
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    isOpenState = true;
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    assert.equal(getAllGamesCalls, 1);

    // Closing + toggling showMature drops stale entries and reloads on next open.
    isOpenState = false;
    showMatureState = true;
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    assert.equal(registered.has("index"), false);
    assert.equal(getAllGamesCalls, 1);

    isOpenState = true;
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    assert.equal(getAllGamesCalls, 2);
    assert.equal(registered.get("index").length, 2);

    // index-refreshed while open reloads immediately.
    gamesPayload = [{ gameID: "4", game: "Open Refresh Game", category: ["RPG"] }];
    await act(async () => {
      dom.window.dispatchEvent(new dom.window.Event("index-refreshed"));
    });
    assert.equal(clearCacheCalls, 1);
    assert.equal(getAllGamesCalls, 3);
    assert.equal(registered.get("index")[0].label, "Open Refresh Game");

    // index-refreshed while closed clears cache, unregisters stale entries, and reloads on next open.
    isOpenState = false;
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    gamesPayload = [{ gameID: "3", game: "Fresh Game", category: ["Indie"] }];
    await act(async () => {
      dom.window.dispatchEvent(new dom.window.Event("index-refreshed"));
    });
    assert.equal(clearCacheCalls, 2);
    assert.equal(registered.has("index"), false);
    assert.equal(getAllGamesCalls, 3);

    // Closing while a load is still in flight resets isLoading cleanly.
    pendingGamesResolver = "defer";
    isOpenState = true;
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    assert.equal(latestLoading, true);
    isOpenState = false;
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    assert.equal(latestLoading, false);
    const finishDeferred = pendingGamesResolver;
    pendingGamesResolver = null;
    if (typeof finishDeferred === "function") {
      await act(async () => {
        finishDeferred({ games: gamesPayload });
      });
    }
    assert.equal(registered.has("index"), false);

    // Reopening completes cleanly.
    isOpenState = true;
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    assert.equal(registered.get("index").length, 1);
    assert.equal(registered.get("index")[0].label, "Fresh Game");

    await act(async () => {
      root.unmount();
    });
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    delete globalThis.__TEST_REACT__;
    delete globalThis.__TEST_SEARCH__;
    delete globalThis.__TEST_SETTINGS__;
    delete globalThis.__TEST_GAME_SERVICE__;
    delete globalThis.__TEST_FILTER_MATURE__;
  }
});

test("buildSearchableIndexGames filters mature content and maps searchable fields", async () => {
  const hookSource = readSource("src/hooks/useGameIndexSearch.js");
  const matureLib = await loadModule("src/lib/matureContent.js");
  const fnMatch = hookSource.match(
    /export function buildSearchableIndexGames[\s\S]*?\n\}/
  );
  assert.ok(fnMatch, "buildSearchableIndexGames should be exported");
  const modSrc = `const filterMatureGames = globalThis.__TEST_FILTER_MATURE__;\n${fnMatch[0]}`;
  globalThis.__TEST_FILTER_MATURE__ = matureLib.filterMatureGames;
  try {
    const { buildSearchableIndexGames } = await import(
      `data:text/javascript;base64,${Buffer.from(modSrc).toString("base64")}`
    );
    const sample = [
      {
        gameID: "g1",
        game: "Safe Adventure",
        description: "Family friendly",
        tags: ["RPG"],
        online: true,
        singlePlayer: true,
        category: ["Action"],
      },
      {
        gameID: "g2",
        game: "Mature Title",
        category: ["NSFW"],
        online: false,
      },
    ];
    const filtered = buildSearchableIndexGames(sample, false);
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].id, "g1");
    assert.equal(filtered[0].badge, "Online");
    assert.ok(filtered[0].keywords.includes("online"));
    assert.ok(filtered[0].keywords.includes("singleplayer"));

    const all = buildSearchableIndexGames(sample, true);
    assert.equal(all.length, 2);
  } finally {
    delete globalThis.__TEST_FILTER_MATURE__;
  }
});

// ---------------------------------------------------------------------------
// 5. Parallelized boot/Home loads & non-blocking syncIndexDuringBoot
// ---------------------------------------------------------------------------

test("has-local-index-file IPC checks non-empty ascendara_games.json without trusting progress.json", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ascendara-local-idx-"));
  const handlers = {};
  let currentSettings = { localIndex: tmpDir, customSourcesMode: false };
  const LOCAL_REFRESH_PATH =
    require.resolve("../electron/modules/sources/local-refresh.js");

  const realLoad = Module._load;
  Module._load = function (request, ...rest) {
    if (request === "fs-extra") return fs;
    if (request === "electron") {
      return {
        ipcMain: {
          handle(name, fn) {
            handlers[name] = fn;
          },
        },
        BrowserWindow: { getAllWindows: () => [] },
        app: { getPath: () => tmpDir },
        protocol: { handle() {} },
        net: { fetch: async () => new Response() },
      };
    }
    if (request === "../core/settings") {
      return {
        getSettingsManager: () => ({
          getSettings: () => currentSettings,
          updateSetting: () => true,
        }),
      };
    }
    if (request === "./community-index") {
      return {
        COVER_SCHEME: "ascendara-cover",
        IMG_ID_PATTERN: /^[A-Za-z0-9_-]{1,64}$/,
        syncCommunityIndex: async () => ({ updated: false }),
        ensureIndexCover: async () => null,
        getIndexCover: async () => null,
        prefetchCovers: () => {},
      };
    }
    if (request === "./index-relay") {
      return { getIndexStatus: async () => ({}), runIndexRelay: async () => ({}) };
    }
    return realLoad.call(this, request, ...rest);
  };

  delete require.cache[LOCAL_REFRESH_PATH];
  try {
    const { registerLocalRefreshHandlers } = require(LOCAL_REFRESH_PATH);
    registerLocalRefreshHandlers();

    // Even if progress.json claims completed, missing ascendara_games.json returns false.
    fs.writeFileSync(
      path.join(tmpDir, "progress.json"),
      JSON.stringify({ status: "completed", lastSuccessfulTimestamp: 1700000000 })
    );
    assert.equal(await handlers["has-local-index-file"](), false);

    // 0-byte ascendara_games.json also returns false.
    fs.writeFileSync(path.join(tmpDir, "ascendara_games.json"), "");
    assert.equal(await handlers["has-local-index-file"](), false);

    // Non-empty ascendara_games.json returns true even without JSON parsing.
    fs.writeFileSync(
      path.join(tmpDir, "ascendara_games.json"),
      '{"games":[{"game":"A"}]}'
    );
    assert.equal(await handlers["has-local-index-file"](), true);

    // Custom-only mode returns false.
    currentSettings = {
      localIndex: tmpDir,
      customSourcesMode: true,
      combineSources: false,
    };
    assert.equal(await handlers["has-local-index-file"](), false);
  } finally {
    Module._load = realLoad;
    delete require.cache[LOCAL_REFRESH_PATH];
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("syncIndexDuringBoot does not block boot when a local index file exists, but waits when missing", async () => {
  const prevWindow = globalThis.window;

  // Case A: non-empty local index file exists on disk -> sync starts in background without blocking boot.
  let resolveSlowSync;
  let syncCalls = 0;
  globalThis.window = {
    electron: {
      hasLocalIndexFile: async () => true,
      syncCommunityIndex: () => {
        syncCalls++;
        return new Promise(resolve => {
          resolveSlowSync = resolve;
        });
      },
    },
  };

  try {
    const loadGate = await loadModule("src/lib/loadGate.js", { fresh: true });
    const t0 = Date.now();
    const res = await loadGate.syncIndexDuringBoot({
      localIndex: "/mock/localindex",
      backgroundIndexSync: true,
    });
    const elapsed = Date.now() - t0;

    assert.equal(res, null);
    assert.equal(syncCalls, 1);
    assert.ok(elapsed < 200, `expected immediate return, took ${elapsed}ms`);

    const inFlight = loadGate.takeBootIndexSync();
    assert.ok(inFlight instanceof Promise, "boot sync promise handed off to refresher");
    assert.equal(loadGate.takeBootIndexSync(), null, "handed off only once");

    resolveSlowSync({ success: true, updated: true });
    assert.deepEqual(await inFlight, { success: true, updated: true });

    // Case B: local index file missing -> waits for initial sync to finish.
    globalThis.window.electron.hasLocalIndexFile = async () => false;
    globalThis.window.electron.syncCommunityIndex = async () => ({
      success: true,
      updated: true,
    });
    const initialRes = await loadGate.syncIndexDuringBoot({
      localIndex: "/mock/localindex",
      backgroundIndexSync: true,
    });
    assert.deepEqual(initialRes, { success: true, updated: true });

    // Case C: backgroundIndexSync disabled -> skips entirely.
    let skippedCalled = false;
    globalThis.window.electron.syncCommunityIndex = async () => {
      skippedCalled = true;
      return { success: true };
    };
    const skippedRes = await loadGate.syncIndexDuringBoot({
      localIndex: "/mock/localindex",
      backgroundIndexSync: false,
    });
    assert.equal(skippedRes, null);
    assert.equal(skippedCalled, false);
  } finally {
    globalThis.window = prevWindow;
  }
});

test("LanguageContext holds loadGate for bundled locales without waiting on downloaded-language disk scan", () => {
  const ctxSource = readSource("src/context/LanguageContext.jsx");
  assert.match(ctxSource, /const releaseLoad = holdLoad\(\)/);
  assert.match(ctxSource, /isBundledLanguage\(requestedLang\)/);
  assert.match(ctxSource, /userChangedRef\.current = true/);
  assert.match(ctxSource, /if \(!hasLocalFile\)\s*\{\s*releaseLoad\(\);/);
  assert.match(ctxSource, /if \(cancelled \|\| userChangedRef\.current\) return;/);
});

test("Home.jsx guards concurrent cold-start and index-refreshed loads with monotonic request ID and disposal flag", () => {
  const homeSource = readSource("src/pages/Home.jsx");
  const loadStart = homeSource.indexOf("let disposed = false;");
  const loadEnd = homeSource.indexOf("loadGames();", loadStart);
  assert.ok(loadStart !== -1 && loadEnd !== -1);
  const loadBody = homeSource.slice(loadStart, loadEnd);

  assert.match(loadBody, /const requestId = \+\+latestRequestId;/);
  assert.match(
    loadBody,
    /const isStale = \(\) => disposed \|\| requestId !== latestRequestId;/
  );
  assert.match(loadBody, /if \(isStale\(\)\) return;/);
  assert.match(loadBody, /if \(!isStale\(\)\)\s*\{\s*setLoading\(false\);/);
  assert.match(loadBody, /Promise\.all\(\[\s*window\.electron\.getSettings\(\)/);
  assert.match(loadBody, /gameService\.getAllGames\(\)/);
  assert.match(loadBody, /window\.electron\.getGames\(\)/);
  assert.match(loadBody, /window\.electron\.getCustomGames\(\)/);
});

test("AppRoutes.initializeApp parallelizes boot IPC, eliminates duplicate isV7, and drops 1s floor outside forceLoading", () => {
  const appSource = readSource("src/app.jsx");
  const initStart = appSource.indexOf("const initializeApp = async () => {");
  const initEnd = appSource.indexOf("initializeApp();", initStart);
  assert.ok(initStart !== -1 && initEnd !== -1);
  const initBody = appSource.slice(initStart, initEnd);

  // Parallel read-only boot IPC batch
  assert.match(
    initBody,
    /await Promise\.all\(\[\s*Promise\.resolve\(window\.electron\.getPendingPlayGames/
  );
  // isV7() is queried once in initializeApp (not twice)
  const isV7Matches = initBody.match(/window\.electron\.isV7\(\)/g) || [];
  assert.equal(isV7Matches.length, 1, "initializeApp should query isV7() only once");
  // ensureMinLoadingTime() is only kept for explicit forceLoading
  const minTimeMatches = initBody.match(/ensureMinLoadingTime\(\)/g) || [];
  assert.equal(
    minTimeMatches.length,
    1,
    "ensureMinLoadingTime should only remain on the explicit forceLoading branch"
  );
  assert.match(initBody, /if \(forceLoading\)[\s\S]{0,160}ensureMinLoadingTime\(\)/);
});

test("Home.jsx fetches catalog and installed/custom games concurrently via Promise.all", () => {
  const homeSource = readSource("src/pages/Home.jsx");
  const loadStart = homeSource.indexOf("const loadGames = async");
  const loadEnd = homeSource.indexOf("loadGames();", loadStart);
  assert.ok(loadStart !== -1 && loadEnd !== -1);
  const loadBody = homeSource.slice(loadStart, loadEnd);

  // Cold-start parallel fetch includes getAllGames, getGames, and getCustomGames
  assert.match(
    loadBody,
    /Promise\.all\(\[\s*window\.electron\.getSettings\(\)[\s\S]*?gameService\.getAllGames\(\),\s*window\.electron\.getGames\(\),\s*window\.electron\.getCustomGames\(\),/
  );
  // Fresh-refresh path also parallelizes all three
  assert.match(
    loadBody,
    /Promise\.all\(\[\s*gameService\.getAllGames\(\),\s*window\.electron\.getGames\(\),\s*window\.electron\.getCustomGames\(\),/
  );
  // Warm-cache path parallelizes getGames and getCustomGames
  assert.match(
    loadBody,
    /Promise\.all\(\[\s*window\.electron\.getGames\(\),\s*window\.electron\.getCustomGames\(\),/
  );
});
