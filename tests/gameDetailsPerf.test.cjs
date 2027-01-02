const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

let instance = 0;

function createMockLocalStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  let getCalls = 0;
  let setCalls = 0;
  return {
    get length() {
      return store.size;
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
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
    get getCalls() {
      return getCalls;
    },
    get setCalls() {
      return setCalls;
    },
    resetCounters() {
      getCalls = 0;
      setCalls = 0;
    },
    _store: store,
  };
}

async function loadCacheService() {
  const source = fs.readFileSync(
    path.resolve(__dirname, "../src/services/games/gameInfoCacheService.js"),
    "utf8"
  );
  const url = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}#cache-${instance++}`;
  return (await import(url)).default;
}

async function loadGameInfoService(cacheImpl, langRef = { language: "en" }) {
  const source = fs
    .readFileSync(
      path.resolve(__dirname, "../src/services/games/gameInfoService.js"),
      "utf8"
    )
    .replace(
      /^import gameApiCache.*$/m,
      "const gameApiCache = globalThis.__perfGameApiCache;"
    )
    .replace(/^import \{ API_URL \}.*$/m, 'const API_URL = "https://api.test";')
    .replace(/^import i18n.*$/m, "const i18n = globalThis.__perfI18n;")
    .replace(/import\.meta\.env\.DEV/g, "false");
  globalThis.__perfGameApiCache = cacheImpl;
  globalThis.__perfI18n = langRef;
  const url = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}#info-${instance++}`;
  return import(url);
}

async function loadGamePagePreparer(stubs, { prepareTimeoutMs } = {}) {
  let source = fs
    .readFileSync(
      path.resolve(__dirname, "../src/services/games/gamePagePreparer.js"),
      "utf8"
    )
    .replace(
      /^import artworkOverrideService.*$/m,
      "const artworkOverrideService = globalThis.__prepStubs.artworkOverrideService;"
    )
    .replace(
      /^import steamGridImageService.*$/m,
      "const steamGridImageService = globalThis.__prepStubs.steamGridImageService;"
    )
    .replace(
      /^import imageCacheService.*$/m,
      "const imageCacheService = globalThis.__prepStubs.imageCacheService;"
    )
    .replace(
      /^import steamService.*$/m,
      "const steamService = globalThis.__prepStubs.steamService;"
    )
    .replace(
      /^import \{ findGameDetails \}.*$/m,
      "const findGameDetails = globalThis.__prepStubs.findGameDetails;"
    );
  if (typeof prepareTimeoutMs === "number") {
    source = source.replace(
      /const PREPARE_TIMEOUT_MS = \d+;/,
      `const PREPARE_TIMEOUT_MS = ${prepareTimeoutMs};`
    );
  }
  globalThis.__prepStubs = stubs;
  const url = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}#prep-${instance++}`;
  return (await import(url)).default;
}

const jsonResponse = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  json: async () => body,
});

test("gameInfoCacheService uses L1 memory cache, tracks negative misses, and defers startup sweep", async () => {
  const prevStorage = globalThis.localStorage;
  const prevRic = globalThis.requestIdleCallback;
  let scheduledIdle = false;

  const now = Date.now();
  const storage = createMockLocalStorage({
    "image-cache-purge-v1": "done",
    steam_cache_preexisting: JSON.stringify({
      data: { id: 1, name: "Preexisting" },
      timestamp: now,
      lang: "en",
    }),
    steam_cache_corrupted: "{not-json",
  });

  globalThis.localStorage = storage;
  globalThis.requestIdleCallback = cb => {
    scheduledIdle = typeof cb === "function";
    return 1;
  };

  try {
    const cache = await loadCacheService();

    // Startup cleanup is deferred rather than parsing localStorage synchronously on import
    assert.equal(scheduledIdle, true);
    assert.equal(storage.getCalls, 0);

    // First read hits localStorage once; subsequent reads serve from L1 memory cache
    const first = cache.getCachedGame("Preexisting", "steam", "en");
    assert.equal(first.name, "Preexisting");
    assert.equal(storage.getCalls, 1);

    const second = cache.getCachedGame("Preexisting", "steam", "en");
    assert.equal(second.name, "Preexisting");
    assert.equal(storage.getCalls, 1);

    // Corrupted entry is cleaned up and returns undefined
    assert.equal(cache.getCachedLookup("corrupted", "steam", "en"), undefined);
    assert.equal(storage._store.has("steam_cache_corrupted"), false);

    // Negative miss caching distinguishes uncached (undefined) from cached miss (null)
    assert.equal(cache.getCachedLookup("Not On Steam", "steam", "en"), undefined);
    cache.cacheMiss("Not On Steam", "steam", "en");
    assert.equal(cache.getCachedLookup("Not On Steam", "steam", "en"), null);
    assert.equal(cache.getCachedGame("Not On Steam", "steam", "en"), null);

    // Different language misses
    assert.equal(cache.getCachedLookup("Not On Steam", "steam", "de"), undefined);

    // clearAllCache clears both localStorage and L1 memory cache
    cache.clearAllCache("steam");
    assert.equal(cache.getCachedLookup("Preexisting", "steam", "en"), undefined);
    assert.equal(cache.getCachedLookup("Not On Steam", "steam", "en"), undefined);
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.requestIdleCallback = prevRic;
  }
});

test("gameInfoService deduplicates concurrent calls, caches once, and negative-caches confirmed misses", async () => {
  const prevStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const prevRic = globalThis.requestIdleCallback;

  const storage = createMockLocalStorage({ "image-cache-purge-v1": "done" });
  globalThis.localStorage = storage;
  globalThis.requestIdleCallback = () => 1;

  try {
    const realCache = await loadCacheService();
    let cacheGameCalls = 0;
    const wrappedCache = {
      ...realCache,
      cacheGame(...args) {
        cacheGameCalls += 1;
        return realCache.cacheGame(...args);
      },
    };
    const { default: service, SteamLookupError } =
      await loadGameInfoService(wrappedCache);

    const fetchUrls = [];
    let releaseSearch;
    const searchGate = new Promise(resolve => {
      releaseSearch = resolve;
    });

    globalThis.fetch = async url => {
      fetchUrls.push(url);
      if (url.includes("/search?term=Hollow%20Knight")) {
        await searchGate;
        return jsonResponse({ items: [{ id: 367520, name: "Hollow Knight" }] });
      }
      if (url.includes("/appdetails?appids=367520")) {
        return jsonResponse({
          367520: {
            success: true,
            data: { steam_appid: 367520, name: "Hollow Knight" },
          },
        });
      }
      if (url.includes("/search?term=Bloodborne")) {
        return jsonResponse({ items: [] });
      }
      if (url.includes("/search?term=Outage%20Game")) {
        return jsonResponse(null, 503);
      }
      return jsonResponse({ items: [] });
    };

    // Two concurrent getGameDetails calls share one search + one appdetails request
    const p1 = service.getGameDetails("Hollow Knight");
    const p2 = service.getGameDetails("Hollow Knight");
    releaseSearch();
    const [r1, r2] = await Promise.all([p1, p2]);

    assert.equal(r1.appid, 367520);
    assert.equal(r2.appid, 367520);
    assert.equal(
      fetchUrls.length,
      2,
      "only 1 search + 1 appdetails for concurrent calls"
    );
    assert.equal(cacheGameCalls, 1, "cacheGame written once, not twice");

    // Repeated getGameDetailByIdSteam serves from L1 appDetailsCache without another fetch
    const rawById = await service.getGameDetailByIdSteam(367520);
    assert.equal(rawById.steam_appid, 367520);
    assert.equal(fetchUrls.length, 2);

    // Confirmed Steam miss is negative-cached so repeat calls make 0 fetches
    const beforeMiss = fetchUrls.length;
    assert.equal(await service.getGameDetails("Bloodborne"), null);
    const afterFirstMiss = fetchUrls.length;
    assert.ok(afterFirstMiss > beforeMiss);
    assert.equal(await service.getGameDetails("Bloodborne"), null);
    assert.equal(fetchUrls.length, afterFirstMiss, "repeat miss makes 0 fetches");

    // Transient proxy failures throw SteamLookupError and are NOT negative-cached
    await assert.rejects(service.getGameDetails("Outage Game"), SteamLookupError);
    assert.equal(realCache.getCachedLookup("Outage Game", "steam", "en"), undefined);
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.fetch = prevFetch;
    globalThis.requestIdleCallback = prevRic;
  }
});

test("gameInfoService runs fallback search variations concurrently without 300ms sleeps", async () => {
  const prevFetch = globalThis.fetch;
  const cacheStub = {
    getCachedLookup: () => undefined,
    getCachedGame: () => null,
    cacheGame: () => {},
    cacheMiss: () => {},
  };

  try {
    const { default: service } = await loadGameInfoService(cacheStub);
    const seenTerms = [];

    globalThis.fetch = async url => {
      if (url.includes("/search")) {
        const term = new URL(url).searchParams.get("term");
        seenTerms.push(term);
        // Primary dirty title misses; stripped-dash variation hits after a small delay
        if (term === "Grand Theft Auto V") {
          await new Promise(resolve => setTimeout(resolve, 15));
          return jsonResponse({ items: [{ id: 271590, name: "Grand Theft Auto V" }] });
        }
        await new Promise(resolve => setTimeout(resolve, 15));
        return jsonResponse({ items: [] });
      }
      return jsonResponse({
        271590: {
          success: true,
          data: { steam_appid: 271590, name: "Grand Theft Auto V" },
        },
      });
    };

    const start = Date.now();
    const result = await service.getGameDetails("Grand Theft Auto V - GTA 5");
    const elapsed = Date.now() - start;

    assert.equal(result.appid, 271590);
    assert.equal(seenTerms[0], "Grand Theft Auto V - GTA 5");
    assert.ok(seenTerms.includes("Grand Theft Auto V"));
    // Without the 300ms sleeps between 4 variations (900ms+), this completes well under 250ms
    assert.ok(elapsed < 250, `expected <250ms without 300ms sleeps, took ${elapsed}ms`);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("gamePagePreparer fetches SteamGrid cover in parallel with artwork override", async () => {
  let overrideResolved = false;
  let coverStartedBeforeOverride = false;
  let coverCalls = 0;

  const preparer = await loadGamePagePreparer({
    artworkOverrideService: {
      peek: () => undefined,
      fetch: async () => {
        await new Promise(resolve => setTimeout(resolve, 30));
        overrideResolved = true;
        return { gridUrl: "https://override.test/grid.jpg" };
      },
    },
    steamGridImageService: {
      getCover: async () => {
        coverCalls += 1;
        coverStartedBeforeOverride = !overrideResolved;
        return "https://sgdb.test/grid.jpg";
      },
      peek: () => null,
      getAssets: async () => null,
      pickUrl: () => null,
    },
    imageCacheService: {
      getImage: async () => null,
    },
    steamService: {
      getDetailsLanguage: () => "en",
      getGameDetails: async () => null,
      formatImageUrl: url => url,
    },
    findGameDetails: async () => null,
  });

  // Stub global Image so preloadImage resolves immediately in Node
  const prevImage = globalThis.Image;
  globalThis.Image = class {
    set src(_val) {
      queueMicrotask(() => this.onload?.());
    }
    decode() {
      return Promise.resolve();
    }
  };

  try {
    const result = await preparer.prepare({ gameID: "abc123", game: "Hades" });
    assert.equal(coverCalls, 1);
    assert.equal(
      coverStartedBeforeOverride,
      true,
      "cover fetch should start in parallel, not wait for override API"
    );
    assert.equal(
      result.coverGridUrl,
      "https://override.test/grid.jpg",
      "override gridUrl must still take precedence"
    );
  } finally {
    globalThis.Image = prevImage;
  }
});

test("hltb module stops chunk scanning once search endpoint is found and deduplicates concurrent lookups", async () => {
  const hltbPath = path.resolve(__dirname, "../electron/modules/library/hltb.js");
  delete require.cache[hltbPath];

  const getUrls = [];
  const postCalls = [];

  // Build 18 chunks; chunk #2 already contains the search endpoint + /init
  const chunkScripts = Array.from(
    { length: 18 },
    (_, i) => `<script src="/_next/static/chunks/chunk-${i}.js"></script>`
  ).join("");

  const fakeAxios = {
    create: () => ({
      get: async url => {
        getUrls.push(url);
        if (url === "/") return { data: `<html>${chunkScripts}</html>` };
        if (url === "/_next/static/chunks/chunk-2.js") {
          return { data: '"/api/search" "/api/search/init"' };
        }
        if (url === "/api/search/init") {
          return { data: { token: "tok123", hpKey: "k", hpVal: "v" } };
        }
        return { data: "" };
      },
      post: async (url, payload) => {
        postCalls.push({ url, payload });
        return {
          data: {
            data: [
              {
                game_id: 99,
                game_name: "Portal 2",
                comp_main: 30000,
                comp_plus: 40000,
                comp_100: 60000,
              },
            ],
          },
        };
      },
    }),
  };

  const fakeElectron = { ipcMain: { handle: () => {} } };
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "axios") return fakeAxios;
    if (request === "electron") return fakeElectron;
    return origLoad.call(this, request, parent, isMain);
  };

  try {
    const hltb = require(hltbPath);
    const [a, b] = await Promise.all([
      hltb.getGameTimes("Portal 2"),
      hltb.getGameTimes("Portal 2"),
    ]);

    assert.equal(a.id, 99);
    assert.equal(b.id, 99);
    // Only 1 homepage, 1 batch of 6 chunks (stopped early before chunks 6..17), 1 init, 1 post
    const fetchedChunks = getUrls.filter(u => u.includes("/chunks/"));
    assert.equal(fetchedChunks.length, 6, "stopped after first parallel batch found API");
    assert.equal(
      getUrls.filter(u => u === "/").length,
      1,
      "homepage fetched once for concurrent calls"
    );
    assert.equal(
      getUrls.filter(u => u === "/api/search/init").length,
      1,
      "init fetched once for concurrent calls"
    );
    assert.equal(postCalls.length, 1, "search POST deduplicated for concurrent calls");
  } finally {
    Module._load = origLoad;
    delete require.cache[hltbPath];
  }
});

test("non-ASCII and punctuation-only titles do not collide in cache or in-flight deduplication", async () => {
  const prevStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const prevRic = globalThis.requestIdleCallback;

  const storage = createMockLocalStorage({ "image-cache-purge-v1": "done" });
  globalThis.localStorage = storage;
  globalThis.requestIdleCallback = () => 1;

  try {
    const realCache = await loadCacheService();
    const { default: service } = await loadGameInfoService(realCache);

    globalThis.fetch = async url => {
      if (url.includes("/search")) {
        const term = new URL(url).searchParams.get("term");
        if (term === "黒神話：悟空") {
          return jsonResponse({ items: [{ id: 2358720, name: "黒神話：悟空" }] });
        }
        return jsonResponse({ items: [] });
      }
      if (url.includes("/appdetails?appids=2358720")) {
        return jsonResponse({
          2358720: {
            success: true,
            data: { steam_appid: 2358720, name: "黒神話：悟空" },
          },
        });
      }
      return jsonResponse({ items: [] });
    };

    // Negative miss on one CJK title must not poison another CJK title
    assert.equal(await service.getGameDetails("原神"), null);
    const wukong = await service.getGameDetails("黒神話：悟空");
    assert.equal(wukong?.appid, 2358720);

    // Distinct two-word Cyrillic titles have distinct normalized keys
    assert.notEqual(
      realCache.normalizeGameName("Атомное сердце"),
      realCache.normalizeGameName("Море воров")
    );
    assert.equal(realCache.normalizeGameName(" Hades "), "hades");

    // Punctuation-only titles (even with spaces) are never written under an empty/underscore key
    assert.equal(realCache.normalizeGameName("Hades !"), "hades");
    assert.equal(realCache.normalizeGameName("??? !!!"), "");
    realCache.cacheMiss("???", "steam", "en");
    realCache.cacheMiss("??? !!!", "steam", "en");
    assert.equal(realCache.getCachedLookup("???", "steam", "en"), undefined);
    assert.equal(realCache.getCachedLookup("...", "steam", "en"), undefined);
    assert.equal(realCache.getCachedLookup(". -", "steam", "en"), undefined);
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.fetch = prevFetch;
    globalThis.requestIdleCallback = prevRic;
  }
});

test("4xx responses and malformed JSON from Steam search are not negative-cached", async () => {
  const prevStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const prevRic = globalThis.requestIdleCallback;

  const storage = createMockLocalStorage({ "image-cache-purge-v1": "done" });
  globalThis.localStorage = storage;
  globalThis.requestIdleCallback = () => 1;

  try {
    const realCache = await loadCacheService();
    const { default: service } = await loadGameInfoService(realCache);

    globalThis.fetch = async url => {
      if (url.includes("Blocked")) {
        return jsonResponse({ error: "forbidden" }, 403);
      }
      if (url.includes("BrokenJson")) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => {
            throw new SyntaxError("Unexpected token <");
          },
        };
      }
      return jsonResponse({ items: [] });
    };

    assert.equal(await service.getGameDetails("Blocked"), null);
    assert.equal(realCache.getCachedLookup("Blocked", "steam", "en"), undefined);

    assert.equal(await service.getGameDetails("BrokenJson"), null);
    assert.equal(realCache.getCachedLookup("BrokenJson", "steam", "en"), undefined);
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.fetch = prevFetch;
    globalThis.requestIdleCallback = prevRic;
  }
});

test("gameInfoService threads lang across search and appdetails despite mid-flight language change", async () => {
  const prevStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const prevRic = globalThis.requestIdleCallback;

  const storage = createMockLocalStorage({ "image-cache-purge-v1": "done" });
  globalThis.localStorage = storage;
  globalThis.requestIdleCallback = () => 1;

  try {
    const realCache = await loadCacheService();
    const langRef = { language: "en" };
    const { default: service } = await loadGameInfoService(realCache, langRef);

    let detailsLangSeen = null;
    globalThis.fetch = async url => {
      if (url.includes("/search")) {
        // Simulate UI language changing while search is in flight
        langRef.language = "de";
        return jsonResponse({ items: [{ id: 1091500, name: "Cyberpunk 2077" }] });
      }
      detailsLangSeen = new URL(url).searchParams.get("lang");
      return jsonResponse({
        1091500: {
          success: true,
          data: { steam_appid: 1091500, name: "Cyberpunk 2077" },
        },
      });
    };

    const result = await service.getGameDetails("Cyberpunk 2077");
    assert.equal(result.appid, 1091500);
    assert.equal(
      detailsLangSeen,
      "en",
      "appdetails uses the captured lang, not drifted lang"
    );
    assert.equal(
      realCache.getCachedLookup("Cyberpunk 2077", "steam", "en")?.appid,
      1091500
    );
    assert.equal(realCache.getCachedLookup("Cyberpunk 2077", "steam", "de"), undefined);
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.fetch = prevFetch;
    globalThis.requestIdleCallback = prevRic;
  }
});

test("gameInfoCacheService evicts malformed null-data entries and preserves L1 across quota eviction", async () => {
  const prevStorage = globalThis.localStorage;
  const prevRic = globalThis.requestIdleCallback;

  const now = Date.now();
  const baseStorage = createMockLocalStorage({
    "image-cache-purge-v1": "done",
    steam_cache_legacy_null: JSON.stringify({
      data: null,
      timestamp: now,
      lang: "en",
    }),
    steam_cache_quota_game: JSON.stringify({
      data: { id: 1, name: "Old" },
      timestamp: now - 1000,
      lang: "en",
    }),
  });

  // Trigger QuotaExceededError on first setItem for quota_game so evictForSpace runs
  let failOnce = true;
  const origSetItem = baseStorage.setItem.bind(baseStorage);
  baseStorage.setItem = (key, value) => {
    if (key === "steam_cache_quota_game" && failOnce) {
      failOnce = false;
      const err = new Error("Quota exceeded");
      err.name = "QuotaExceededError";
      throw err;
    }
    return origSetItem(key, value);
  };

  globalThis.localStorage = baseStorage;
  globalThis.requestIdleCallback = () => 1;

  try {
    const cache = await loadCacheService();

    // Legacy entry with data: null (no miss: true) is treated as invalid, not a negative miss
    assert.equal(cache.getCachedLookup("legacy null", "steam", "en"), undefined);
    assert.equal(baseStorage._store.has("steam_cache_legacy_null"), false);

    // Fresh L1 entry survives evictForSpace during QuotaExceededError retry
    cache.cacheGame("quota game", { id: 2, name: "Fresh" }, "steam", "en");
    assert.equal(cache.getCachedLookup("quota game", "steam", "en")?.name, "Fresh");
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.requestIdleCallback = prevRic;
  }
});

test("gamePagePreparer skips cover fetch on cached override and does not stall on slow cover when override resolves", async () => {
  let cachedCoverCalls = 0;
  const prevImage = globalThis.Image;
  globalThis.Image = class {
    set src(_val) {
      queueMicrotask(() => this.onload?.());
    }
    decode() {
      return Promise.resolve();
    }
  };

  try {
    // Case 1: Cached override already provides gridUrl -> SteamGridDB is not called at all
    const preparerCached = await loadGamePagePreparer({
      artworkOverrideService: {
        peek: () => ({ gridUrl: "https://override.test/cached-grid.jpg" }),
        fetch: async () => ({ gridUrl: "https://override.test/cached-grid.jpg" }),
      },
      steamGridImageService: {
        getCover: async () => {
          cachedCoverCalls += 1;
          return "https://sgdb.test/grid.jpg";
        },
        peek: () => null,
        getAssets: async () => null,
        pickUrl: () => null,
      },
      imageCacheService: { getImage: async () => null },
      steamService: {
        getDetailsLanguage: () => "en",
        getGameDetails: async () => null,
        formatImageUrl: url => url,
      },
      findGameDetails: async () => null,
    });

    const cachedRes = await preparerCached.prepare({ gameID: "g1", game: "Hades" });
    assert.equal(cachedCoverCalls, 0);
    assert.equal(cachedRes.coverGridUrl, "https://override.test/cached-grid.jpg");

    // Case 2: Uncached override resolves quickly while SteamGridDB is slow -> prepare does not wait
    const preparerFastOverride = await loadGamePagePreparer({
      artworkOverrideService: {
        peek: () => undefined,
        fetch: async () => ({ gridUrl: "https://override.test/fast-grid.jpg" }),
      },
      steamGridImageService: {
        getCover: () =>
          new Promise(resolve => {
            const t = setTimeout(() => resolve("https://sgdb.test/slow.jpg"), 2000);
            t.unref?.();
          }),
        peek: () => null,
        getAssets: async () => null,
        pickUrl: () => null,
      },
      imageCacheService: { getImage: async () => null },
      steamService: {
        getDetailsLanguage: () => "en",
        getGameDetails: async () => null,
        formatImageUrl: url => url,
      },
      findGameDetails: async () => null,
    });

    const start = Date.now();
    const fastRes = await preparerFastOverride.prepare({ gameID: "g2", game: "Hades" });
    const elapsed = Date.now() - start;
    assert.equal(fastRes.coverGridUrl, "https://override.test/fast-grid.jpg");
    assert.ok(
      elapsed < 500,
      `expected prepare not to wait on slow cover, took ${elapsed}ms`
    );
  } finally {
    globalThis.Image = prevImage;
  }
});

test("hltb module does not let a stale pre-invalidation auth overwrite fresh cache", async () => {
  const hltbPath = path.resolve(__dirname, "../electron/modules/library/hltb.js");
  delete require.cache[hltbPath];

  const origNow = Date.now;
  let fakeNow = 1_000_000;
  Date.now = () => fakeNow;

  let initCount = 0;
  let releaseStaleInit;
  const staleInitGate = new Promise(resolve => {
    releaseStaleInit = resolve;
  });
  let releaseFirstPost;
  const firstPostGate = new Promise(resolve => {
    releaseFirstPost = resolve;
  });

  const postTokens = [];
  const fakeAxios = {
    create: () => ({
      get: async url => {
        if (url === "/") {
          return {
            data: '<script src="/_next/static/build/_buildManifest.js"></script>',
          };
        }
        if (url.includes("_buildManifest.js")) {
          return { data: '"/api/search" "/api/search/init"' };
        }
        if (url === "/api/search/init") {
          initCount += 1;
          if (initCount === 1) {
            return { data: { token: "token-1", hpKey: "k", hpVal: "v" } };
          }
          if (initCount === 2) {
            await staleInitGate;
            return { data: { token: "stale-token-2", hpKey: "k", hpVal: "v" } };
          }
          return { data: { token: "fresh-token-3", hpKey: "k", hpVal: "v" } };
        }
        return { data: "" };
      },
      post: async (_url, payload, { headers }) => {
        const token = headers["x-auth-token"];
        postTokens.push({ terms: payload.searchTerms.join(" "), token });
        if (token === "token-1") {
          await firstPostGate;
          throw new Error("403 expired");
        }
        return {
          data: {
            data: [
              {
                game_id: 7,
                game_name: payload.searchTerms.join(" "),
                comp_main: 28800,
                comp_plus: 43200,
                comp_100: 144000,
              },
            ],
          },
        };
      },
    }),
  };

  const fakeElectron = { ipcMain: { handle: () => {} } };
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "axios") return fakeAxios;
    if (request === "electron") return fakeElectron;
    return origLoad.call(this, request, parent, isMain);
  };

  try {
    const hltb = require(hltbPath);

    // 1. GameA gets token-1 and pauses in POST
    const pA = hltb.getGameTimes("Celeste");
    await new Promise(resolve => setTimeout(resolve, 10));

    // 2. Token expires; GameB starts slow init #2 (will return stale-token-2 later)
    fakeNow += 10 * 60 * 1000;
    const pB = hltb.getGameTimes("Hollow Knight");
    await new Promise(resolve => setTimeout(resolve, 10));

    // 3. GameA's POST fails -> calls invalidate() -> runs init #3 -> caches fresh-token-3
    releaseFirstPost();
    const resA = await pA;
    assert.equal(resA?.id, 7);

    // 4. Now slow pre-invalidation init #2 resolves with stale-token-2
    releaseStaleInit();
    await pB;

    // 5. GameC must still use fresh-token-3, NOT overwritten by stale-token-2
    const resC = await hltb.getGameTimes("Portal 2");
    assert.equal(resC?.id, 7);
    const portalCall = postTokens.find(c => c.terms === "portal 2");
    assert.equal(portalCall?.token, "fresh-token-3");
  } finally {
    Date.now = origNow;
    Module._load = origLoad;
    delete require.cache[hltbPath];
  }
});

test("hltbService deduplicates concurrent renderer IPC calls", async () => {
  const prevWindow = globalThis.window;
  let ipcCalls = 0;
  let releaseIpc;
  const gate = new Promise(resolve => {
    releaseIpc = resolve;
  });

  globalThis.window = {
    electron: {
      getHltbGameTimes: async name => {
        ipcCalls += 1;
        await gate;
        return { id: 1, name, main: 3600, plus: 7200, full: 10800, url: "https://hltb" };
      },
    },
  };

  const cachedMap = new Map();
  globalThis.__perfHltbCache = {
    getCachedGame: name => cachedMap.get(name) ?? null,
    cacheGame: (name, data) => cachedMap.set(name, data),
  };

  const source = fs
    .readFileSync(
      path.resolve(__dirname, "../src/services/integrations/hltbService.js"),
      "utf8"
    )
    .replace(
      /^import gameApiCache.*$/m,
      "const gameApiCache = globalThis.__perfHltbCache;"
    );

  try {
    const url = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}#hltb-${instance++}`;
    const hltbService = (await import(url)).default;

    const p1 = hltbService.getGameTimes("Hades");
    const p2 = hltbService.getGameTimes(" hades ");
    releaseIpc();
    const [r1, r2] = await Promise.all([p1, p2]);

    assert.equal(r1.id, 1);
    assert.equal(r2.id, 1);
    assert.equal(ipcCalls, 1, "concurrent renderer calls share one IPC request");
  } finally {
    globalThis.window = prevWindow;
  }
});

test("direct steamAppId skips Steam search, honors explicit overrides over stale cache, and deduplicates callers", async () => {
  const prevStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const prevRic = globalThis.requestIdleCallback;

  globalThis.localStorage = createMockLocalStorage({ "image-cache-purge-v1": "done" });
  globalThis.requestIdleCallback = () => 1;

  try {
    const realCache = await loadCacheService();
    const langRef = { language: "en" };
    const { default: service, normalizeSteamAppId } = await loadGameInfoService(
      realCache,
      langRef
    );

    assert.equal(normalizeSteamAppId(1091500), "1091500");
    assert.equal(normalizeSteamAppId(" 367520 "), "367520");
    assert.equal(normalizeSteamAppId("0042"), "42");
    assert.equal(normalizeSteamAppId(0), null);
    assert.equal(normalizeSteamAppId(-5), null);
    assert.equal(normalizeSteamAppId(1.5), null);
    assert.equal(normalizeSteamAppId("abc"), null);
    assert.equal(normalizeSteamAppId(""), null);
    assert.equal(normalizeSteamAppId(null), null);
    assert.equal(normalizeSteamAppId(undefined), null);
    assert.equal(normalizeSteamAppId({}), null);

    const fetchUrls = [];
    let releaseAppDetails;
    const gate = new Promise(resolve => {
      releaseAppDetails = resolve;
    });

    globalThis.fetch = async url => {
      fetchUrls.push(url);
      if (url.includes("/appdetails?appids=1091500")) {
        await gate;
        const lang = new URL(url).searchParams.get("lang");
        return jsonResponse({
          1091500: {
            success: true,
            data: {
              steam_appid: 1091500,
              name: lang === "de" ? "Cyberpunk 2077 (DE)" : "Cyberpunk 2077",
              type: "game",
            },
          },
        });
      }
      if (url.includes("/appdetails?appids=222")) {
        return jsonResponse({
          222: {
            success: true,
            data: { steam_appid: 222, name: "Corrected Game", type: "game" },
          },
        });
      }
      if (url.includes("/appdetails?appids=777")) {
        return jsonResponse({
          777: {
            success: true,
            data: { steam_appid: 777, name: "Recovered Missed Game", type: "game" },
          },
        });
      }
      if (url.includes("/search?term=Invalid%20Id%20Game")) {
        return jsonResponse({ items: [{ id: 555, name: "Invalid Id Game" }] });
      }
      if (url.includes("/appdetails?appids=555")) {
        return jsonResponse({
          555: { success: true, data: { steam_appid: 555, name: "Invalid Id Game" } },
        });
      }
      return jsonResponse({ items: [] });
    };

    // Concurrent calls (one with steamAppId, one without) share one /appdetails request (0 /search)
    const p1 = service.getGameDetails("Cyberpunk 2077", { steamAppId: 1091500 });
    const p2 = service.getGameDetails("Cyberpunk 2077");
    releaseAppDetails();
    const [r1, r2] = await Promise.all([p1, p2]);

    assert.equal(r1.appid, 1091500);
    assert.equal(r2.appid, 1091500);
    assert.equal(fetchUrls.length, 1);
    assert.equal(
      fetchUrls.some(u => u.includes("/search")),
      false
    );

    // Subsequent lookup without steamAppId hits gameApiCache (0 fetches)
    const cachedHit = await service.getGameDetails("Cyberpunk 2077");
    assert.equal(cachedHit.appid, 1091500);
    assert.equal(fetchUrls.length, 1);

    // Different title with same steamAppId hits appDetailsCache L1 (0 fetches)
    const aliasHit = await service.getGameDetails("Cyberpunk 2077: Ultimate Edition", {
      steamAppId: "1091500",
    });
    assert.equal(aliasHit.appid, 1091500);
    assert.equal(fetchUrls.length, 1);

    // Language switch fetches /appdetails directly in the new language (still 0 /search)
    langRef.language = "de";
    const deResult = await service.getGameDetails("Cyberpunk 2077", {
      steamAppId: 1091500,
    });
    assert.equal(deResult.name, "Cyberpunk 2077 (DE)");
    assert.equal(fetchUrls.length, 2);
    assert.equal(fetchUrls[1].includes("lang=de"), true);

    // Prior negative miss does not block a subsequent explicit steamAppId lookup
    langRef.language = "en";
    realCache.cacheMiss("Recovered Missed Game", "steam", "en");
    const recovered = await service.getGameDetails("Recovered Missed Game", {
      steamAppId: 777,
    });
    assert.equal(recovered?.appid, 777);
    assert.equal(
      realCache.getCachedLookup("Recovered Missed Game", "steam", "en")?.appid,
      777
    );

    // Explicit steamAppId overrides a cached hit with a different appid (e.g. edited match)
    realCache.cacheGame(
      "Corrected Game",
      { id: 111, appid: 111, name: "Wrong Cached Match" },
      "steam",
      "en"
    );
    const corrected = await service.getGameDetails("Corrected Game", {
      steamAppId: 222,
    });
    assert.equal(corrected?.appid, 222);
    assert.equal(realCache.getCachedLookup("Corrected Game", "steam", "en")?.appid, 222);

    // Invalid steamAppId falls back cleanly to name search
    const fallback = await service.getGameDetails("Invalid Id Game", {
      steamAppId: "not-a-number",
    });
    assert.equal(fallback.appid, 555);
    assert.equal(
      fetchUrls.some(u => u.includes("/search?term=Invalid%20Id%20Game")),
      true
    );
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.fetch = prevFetch;
    globalThis.requestIdleCallback = prevRic;
  }
});

test("direct steamAppId falls back to search on null appdetails and propagates transient errors without negative caching", async () => {
  const prevStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const prevRic = globalThis.requestIdleCallback;
  const prevTimeout = globalThis.setTimeout;

  globalThis.localStorage = createMockLocalStorage({ "image-cache-purge-v1": "done" });
  globalThis.requestIdleCallback = () => 1;
  globalThis.setTimeout = (fn, _ms, ...args) => prevTimeout(fn, 0, ...args);

  try {
    const realCache = await loadCacheService();
    const { default: service, SteamLookupError } = await loadGameInfoService(realCache);
    const fetchUrls = [];

    globalThis.fetch = async url => {
      fetchUrls.push(url);
      if (url.includes("/appdetails?appids=999999")) {
        return jsonResponse({ 999999: { success: false } });
      }
      if (url.includes("/search?term=Delisted%20Remake")) {
        return jsonResponse({ items: [{ id: 777, name: "Delisted Remake" }] });
      }
      if (url.includes("/appdetails?appids=777")) {
        return jsonResponse({
          777: { success: true, data: { steam_appid: 777, name: "Delisted Remake" } },
        });
      }
      if (url.includes("/appdetails?appids=888888")) {
        return jsonResponse(null, 503);
      }
      if (url.includes("/appdetails?appids=444444")) {
        return jsonResponse({ 444444: { success: false } });
      }
      return jsonResponse({ items: [] });
    };

    // Stale/delisted steamAppId returning success: false falls back to name search
    const recovered = await service.getGameDetails("Delisted Remake", {
      steamAppId: 999999,
    });
    assert.equal(recovered.appid, 777);
    assert.equal(
      fetchUrls.some(u => u.includes("/appdetails?appids=999999")),
      true
    );
    assert.equal(
      fetchUrls.some(u => u.includes("/search?term=Delisted%20Remake")),
      true
    );

    // Transient 503 on direct appdetails throws SteamLookupError, skips /search, and does not negative-cache
    const beforeError = fetchUrls.length;
    await assert.rejects(
      service.getGameDetails("Outage Direct Game", { steamAppId: 888888 }),
      SteamLookupError
    );
    const errorUrls = fetchUrls.slice(beforeError);
    assert.equal(
      errorUrls.some(u => u.includes("/search")),
      false
    );
    assert.equal(
      realCache.getCachedLookup("Outage Direct Game", "steam", "en"),
      undefined
    );

    // Confirmed dead steamAppId + confirmed search miss negative-caches and makes 0 fetches on repeat
    assert.equal(
      await service.getGameDetails("Missing Everywhere", { steamAppId: 444444 }),
      null
    );
    assert.equal(realCache.getCachedLookup("Missing Everywhere", "steam", "en"), null);
    const afterMiss = fetchUrls.length;
    assert.equal(
      await service.getGameDetails("Missing Everywhere", { steamAppId: 444444 }),
      null
    );
    assert.equal(fetchUrls.length, afterMiss);
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.fetch = prevFetch;
    globalThis.requestIdleCallback = prevRic;
    globalThis.setTimeout = prevTimeout;
  }
});

test("gamePagePreparer eliminates double timeout and exposes in-flight state cleanly", async () => {
  const prevImage = globalThis.Image;
  globalThis.Image = class {
    set src(_val) {
      queueMicrotask(() => this.onload?.());
    }
    decode() {
      return Promise.resolve();
    }
  };

  let releaseSteam;
  const steamGate = new Promise(resolve => {
    releaseSteam = resolve;
  });

  try {
    const preparer = await loadGamePagePreparer(
      {
        artworkOverrideService: {
          peek: () => null,
          fetch: async () => null,
        },
        steamGridImageService: {
          peekCover: () => undefined,
          getCover: async () => null,
          peek: () => null,
          getAssets: async () => null,
          pickUrl: () => null,
        },
        imageCacheService: { getImage: async () => null },
        steamService: {
          getDetailsLanguage: () => "en",
          getGameDetails: async () => null,
          formatImageUrl: url => url,
          normalizeSteamAppId: v => (v ? String(v) : null),
        },
        findGameDetails: async () => {
          await steamGate;
          return { appid: 100, name: "Slow Game", type: "game" };
        },
      },
      { prepareTimeoutMs: 60 }
    );

    const game = { gameID: "slow-1", game: "Slow Game" };

    // First prepare() times out after PREPARE_TIMEOUT_MS
    const first = await preparer.prepare(game);
    assert.equal(first, null);
    assert.equal(preparer.peek(game), null);
    assert.equal(preparer.hasTimedOut(game), true);
    const inflight = preparer.pending(game);
    assert.ok(inflight instanceof Promise);

    // Second prepare() on the timed-out entry returns null immediately instead of waiting again
    const t0 = Date.now();
    const second = await preparer.prepare(game);
    const elapsed = Date.now() - t0;
    assert.equal(second, null);
    assert.ok(
      elapsed < 30,
      `second prepare() must not wait another timeout, took ${elapsed}ms`
    );

    // Once in-flight preparation resolves, peek() hits and hasTimedOut() clears
    releaseSteam();
    const resolved = await inflight;
    assert.equal(resolved.steamData.appid, 100);
    assert.equal(preparer.hasTimedOut(game), false);
    assert.equal(preparer.pending(game), null);
    assert.equal(preparer.peek(game)?.steamData?.appid, 100);

    const third = await preparer.prepare(game);
    assert.equal(third.steamData.appid, 100);
  } finally {
    globalThis.Image = prevImage;
  }
});

test("gamePagePreparer pipelines banner preload ahead of slow SteamGridDB and uses Steam portrait cover when steamAppId is present", async () => {
  const prevImage = globalThis.Image;
  const preloadStarts = [];
  let failSteamPortrait = false;
  const normalizeId = v =>
    Number.isSafeInteger(Number(v)) && Number(v) > 0 ? String(Number(v)) : null;

  globalThis.Image = class {
    set src(val) {
      preloadStarts.push({ url: val, at: Date.now() });
      setTimeout(() => {
        if (failSteamPortrait && val.includes("library_600x900.jpg")) {
          this.onerror?.();
        } else {
          this.onload?.();
        }
      }, 10);
    }
    decode() {
      return Promise.resolve();
    }
  };

  try {
    // 1. Without steamAppId: banner preloading starts before slow SteamGridDB finishes
    let sgdbFinishedAt = 0;
    const preparerPipelined = await loadGamePagePreparer({
      artworkOverrideService: {
        peek: () => undefined,
        fetch: async () => null,
      },
      steamGridImageService: {
        peekCover: () => undefined,
        getCover: async () => {
          await new Promise(resolve => setTimeout(resolve, 90));
          sgdbFinishedAt = Date.now();
          return "https://sgdb.test/portrait.jpg";
        },
        peek: () => null,
        getAssets: async () => null,
        pickUrl: () => null,
      },
      imageCacheService: { getImage: async () => null },
      steamService: {
        getDetailsLanguage: () => "en",
        getGameDetails: async () => null,
        formatImageUrl: url => url,
        normalizeSteamAppId: normalizeId,
      },
      findGameDetails: async () => ({
        appid: 42,
        name: "Pipelined Game",
        screenshots: [{ url: "https://steam.test/banner.jpg" }],
      }),
    });

    const pipeRes = await preparerPipelined.prepare({
      gameID: "pipe-1",
      game: "Pipelined Game",
    });
    const bannerStart = preloadStarts.find(
      e => e.url === "https://steam.test/banner.jpg"
    );
    assert.ok(bannerStart, "banner preload should have started");
    assert.ok(
      bannerStart.at < sgdbFinishedAt,
      `banner preload (${bannerStart.at}) should start before SteamGridDB finishes (${sgdbFinishedAt})`
    );
    assert.equal(pipeRes.coverGridUrl, "https://sgdb.test/portrait.jpg");

    // 2. With steamAppId: skips SteamGridDB, uses Steam 600x900 portrait cover, and threads steamAppId
    let sgdbCalls = 0;
    const receivedConfigs = [];
    const preparerDirect = await loadGamePagePreparer({
      artworkOverrideService: {
        peek: () => undefined,
        fetch: async () => null,
      },
      steamGridImageService: {
        peekCover: () => undefined,
        getCover: async () => {
          sgdbCalls += 1;
          return "https://sgdb.test/unused.jpg";
        },
        peek: () => null,
        getAssets: async () => null,
        pickUrl: () => null,
      },
      imageCacheService: { getImage: async () => null },
      steamService: {
        getDetailsLanguage: () => "en",
        getGameDetails: async (name, config) => {
          receivedConfigs.push({ name, config });
          return {
            appid: 1091500,
            name: "Cyberpunk 2077",
            type: "game",
            screenshots: [{ url: "https://steam.test/cp-banner.jpg" }],
          };
        },
        formatImageUrl: url => url,
        normalizeSteamAppId: normalizeId,
      },
      findGameDetails: async (title, lookup) => lookup(title),
    });

    const directRes = await preparerDirect.prepare({
      gameID: "cp-1",
      game: "Cyberpunk 2077",
      steamAppId: 1091500,
    });
    assert.equal(sgdbCalls, 0);
    assert.equal(
      directRes.coverGridUrl,
      "https://cdn.cloudflare.steamstatic.com/steam/apps/1091500/library_600x900.jpg"
    );
    assert.deepEqual(receivedConfigs, [
      { name: "Cyberpunk 2077", config: { steamAppId: "1091500" } },
    ]);

    // 3. Approved artwork override still wins over Steam portrait cover
    const preparerOverride = await loadGamePagePreparer({
      artworkOverrideService: {
        peek: () => undefined,
        fetch: async () => ({ gridUrl: "https://override.test/custom-grid.jpg" }),
      },
      steamGridImageService: {
        peekCover: () => undefined,
        getCover: async () => "https://sgdb.test/unused.jpg",
        peek: () => null,
        getAssets: async () => null,
        pickUrl: () => null,
      },
      imageCacheService: { getImage: async () => null },
      steamService: {
        getDetailsLanguage: () => "en",
        getGameDetails: async () => null,
        formatImageUrl: url => url,
        normalizeSteamAppId: normalizeId,
      },
      findGameDetails: async () => null,
    });

    const overrideRes = await preparerOverride.prepare({
      gameID: "ov-1",
      game: "Cyberpunk 2077",
      steamAppId: 1091500,
    });
    assert.equal(overrideRes.coverGridUrl, "https://override.test/custom-grid.jpg");

    // 4. Steam portrait 404 (onerror) automatically falls back to SteamGridDB
    failSteamPortrait = true;
    let fallbackSgdbCalls = 0;
    const preparerFallback = await loadGamePagePreparer({
      artworkOverrideService: {
        peek: () => undefined,
        fetch: async () => null,
      },
      steamGridImageService: {
        peekCover: () => undefined,
        getCover: async () => {
          fallbackSgdbCalls += 1;
          return "https://sgdb.test/fallback-portrait.jpg";
        },
        peek: () => null,
        getAssets: async () => null,
        pickUrl: () => null,
      },
      imageCacheService: { getImage: async () => null },
      steamService: {
        getDetailsLanguage: () => "en",
        getGameDetails: async () => null,
        formatImageUrl: url => url,
        normalizeSteamAppId: normalizeId,
      },
      findGameDetails: async () => null,
    });

    const fallbackRes = await preparerFallback.prepare({
      gameID: "old-1",
      game: "Old Classic",
      steamAppId: 220,
    });
    assert.equal(fallbackSgdbCalls, 1);
    assert.equal(fallbackRes.coverGridUrl, "https://sgdb.test/fallback-portrait.jpg");
  } finally {
    globalThis.Image = prevImage;
  }
});
