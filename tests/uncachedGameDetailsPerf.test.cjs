const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");

let instance = 0;

function createMockLocalStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    get length() {
      return store.size;
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
    },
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

async function loadCacheService() {
  const source = fs.readFileSync(
    path.resolve(__dirname, "../src/services/games/gameInfoCacheService.js"),
    "utf8"
  );
  const url = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}#uc-cache-${instance++}`;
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
      "const gameApiCache = globalThis.__ucGameApiCache;"
    )
    .replace(/^import \{ API_URL \}.*$/m, 'const API_URL = "https://api.test";')
    .replace(/^import i18n.*$/m, "const i18n = globalThis.__ucI18n;")
    .replace(/import\.meta\.env\.DEV/g, "false");
  globalThis.__ucGameApiCache = cacheImpl;
  globalThis.__ucI18n = langRef;
  const url = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}#uc-info-${instance++}`;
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
      "const artworkOverrideService = globalThis.__ucPrepStubs.artworkOverrideService;"
    )
    .replace(
      /^import steamGridImageService.*$/m,
      "const steamGridImageService = globalThis.__ucPrepStubs.steamGridImageService;"
    )
    .replace(
      /^import imageCacheService.*$/m,
      "const imageCacheService = globalThis.__ucPrepStubs.imageCacheService;"
    )
    .replace(
      /^import steamService.*$/m,
      "const steamService = globalThis.__ucPrepStubs.steamService;"
    )
    .replace(
      /^import \{ findGameDetails \}.*$/m,
      "const findGameDetails = globalThis.__ucPrepStubs.findGameDetails;"
    );
  if (typeof prepareTimeoutMs === "number") {
    source = source.replace(
      /const PREPARE_TIMEOUT_MS = \d+;/,
      `const PREPARE_TIMEOUT_MS = ${prepareTimeoutMs};`
    );
  }
  globalThis.__ucPrepStubs = stubs;
  const url = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}#uc-prep-${instance++}`;
  return (await import(url)).default;
}

const jsonResponse = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  json: async () => body,
});

test("direct steamAppId skips Steam search, maintains cache coherence, and deduplicates concurrent callers", async () => {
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

    // Validation of positive integers / numeric strings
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

    // Concurrent calls (one with steamAppId, one without) share a single /appdetails call and make 0 /search calls
    const p1 = service.getGameDetails("Cyberpunk 2077", { steamAppId: 1091500 });
    const p2 = service.getGameDetails("Cyberpunk 2077");
    releaseAppDetails();
    const [r1, r2] = await Promise.all([p1, p2]);

    assert.equal(r1.appid, 1091500);
    assert.equal(r2.appid, 1091500);
    assert.equal(fetchUrls.length, 1);
    assert.equal(
      fetchUrls.some(u => u.includes("/search")),
      false,
      "direct steamAppId lookup must not hit /search"
    );

    // Subsequent lookup without steamAppId hits gameApiCache with 0 fetches
    const cachedHit = await service.getGameDetails("Cyberpunk 2077");
    assert.equal(cachedHit.appid, 1091500);
    assert.equal(fetchUrls.length, 1);

    // Different title with same steamAppId hits appDetailsCache L1 with 0 fetches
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
    assert.equal(
      fetchUrls.some(u => u.includes("/search")),
      false
    );

    // Invalid steamAppId falls back cleanly to name search
    langRef.language = "en";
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

test("direct steamAppId falls back to name search on null appdetails and propagates transient errors without negative caching", async () => {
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

    // Transient 503 on direct appdetails throws SteamLookupError, does NOT fall back to /search, and does NOT negative-cache
    const beforeError = fetchUrls.length;
    await assert.rejects(
      service.getGameDetails("Outage Direct Game", { steamAppId: 888888 }),
      SteamLookupError
    );
    const errorUrls = fetchUrls.slice(beforeError);
    assert.equal(
      errorUrls.some(u => u.includes("/search")),
      false,
      "transient error on direct appdetails must not hammer /search"
    );
    assert.equal(
      realCache.getCachedLookup("Outage Direct Game", "steam", "en"),
      undefined
    );

    // Both direct appdetails miss AND confirmed search miss negative-cache cleanly
    assert.equal(
      await service.getGameDetails("Missing Everywhere", { steamAppId: 444444 }),
      null
    );
    assert.equal(realCache.getCachedLookup("Missing Everywhere", "steam", "en"), null);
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

    // Second prepare() on the timed-out entry returns null immediately instead of waiting a second timeout
    const t0 = Date.now();
    const second = await preparer.prepare(game);
    const elapsed = Date.now() - t0;
    assert.equal(second, null);
    assert.ok(
      elapsed < 30,
      `second prepare() must not wait another timeout, took ${elapsed}ms`
    );

    // Once the in-flight preparation resolves, peek() hits and hasTimedOut() clears
    releaseSteam();
    const resolved = await inflight;
    assert.equal(resolved.steamData.appid, 100);
    assert.equal(preparer.hasTimedOut(game), false);
    assert.equal(preparer.pending(game), null);
    assert.equal(preparer.peek(game)?.steamData?.appid, 100);

    // Subsequent prepare() resolves immediately with the cached result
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
    // 1. Without steamAppId: banner preloading starts as soon as override + steam finish,
    //    NOT blocked on a slower SteamGridDB cover lookup.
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

    // 2. With steamAppId: skips SteamGridDB and uses Steam's 600x900 portrait cover directly,
    //    while still threading steamAppId into steamService.getGameDetails.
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
      },
      findGameDetails: async (title, lookup) => lookup(title),
    });

    const directRes = await preparerDirect.prepare({
      gameID: "cp-1",
      game: "Cyberpunk 2077",
      steamAppId: 1091500,
    });
    assert.equal(sgdbCalls, 0, "SteamGridDB must be skipped when Steam portrait loads");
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

test("hltbSearchNames orders cleaned title first and findGameDetails accepts editionless direct matches", async () => {
  const { hltbSearchNames, findGameDetails } = await loadModule("src/lib/steamMatch.js", {
    fresh: true,
  });

  // Clean titles produce a single query
  assert.deepEqual(hltbSearchNames("Hollow Knight"), ["Hollow Knight"]);
  assert.deepEqual(hltbSearchNames(""), []);
  assert.deepEqual(hltbSearchNames(null), []);

  // Repack/packaging/DLC titles try the cleaned base title FIRST
  assert.deepEqual(hltbSearchNames("Cyberpunk 2077: Ultimate Edition, v2.1 + 5 DLCs"), [
    "Cyberpunk 2077",
    "Cyberpunk 2077: Ultimate Edition, v2.1 + 5 DLCs",
  ]);
  assert.deepEqual(
    hltbSearchNames("The Last of Us Part II Remastered, v1.0 + Bonus Content"),
    [
      "The Last of Us Part II Remastered",
      "The Last of Us Part II",
      "The Last of Us Part II Remastered, v1.0 + Bonus Content",
    ]
  );

  // Direct steamAppId match returning an edition-variant Steam title skips extra lookupEditionless round trip
  let lookupCalls = 0;
  const matched = await findGameDetails("The Witcher Enhanced Edition", async () => {
    lookupCalls += 1;
    return {
      appid: 20900,
      name: "The Witcher: Enhanced Edition Director's Cut",
      type: "game",
    };
  });
  assert.equal(matched?.appid, 20900);
  assert.equal(lookupCalls, 1, "should not run an extra fallback lookup");
});
