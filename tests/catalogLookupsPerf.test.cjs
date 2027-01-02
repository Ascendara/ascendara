const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");

let modSeq = 0;

function createMockLocalStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  const setKeys = [];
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
      setKeys.push(String(key));
      store.set(String(key), String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
    setKeys,
    _store: store,
  };
}

function toDataUrl(source, tag) {
  return `data:text/javascript;base64,${Buffer.from(source).toString("base64")}#${tag}-${modSeq++}`;
}

async function loadGameService() {
  const steamMatchSrc = fs.readFileSync(
    path.resolve(__dirname, "../src/lib/steamMatch.js"),
    "utf8"
  );
  const steamMatchUrl = toDataUrl(steamMatchSrc, "sm");

  const catalogMatchSrc = fs
    .readFileSync(path.resolve(__dirname, "../src/lib/catalogMatch.js"), "utf8")
    .replace(
      /from\s+["']\.\/steamMatch(?:\.js)?["']/g,
      `from ${JSON.stringify(steamMatchUrl)}`
    );
  const catalogMatchUrl = toDataUrl(catalogMatchSrc, "cm");

  const utilsUrl = toDataUrl(
    `export function sanitizeText(t) { return typeof t === "string" ? t.trim() : ""; }`,
    "utils"
  );

  const gsSrc = fs
    .readFileSync(path.resolve(__dirname, "../src/services/games/gameService.js"), "utf8")
    .replace(
      /^import \{ sanitizeText \} from .*$/m,
      `import { sanitizeText } from ${JSON.stringify(utilsUrl)};`
    )
    .replace(
      /^import \{ SEAMLESS_PROVIDERS \} from .*$/m,
      `const SEAMLESS_PROVIDERS = ["buzzheavier"];`
    )
    .replace(/^import \{ API_URL \} from .*$/m, `const API_URL = "https://api.test";`)
    .replace(
      /^import \{ activePrivateSourceIds \} from .*$/m,
      `const activePrivateSourceIds = () => [];`
    )
    .replace(
      /from\s+["']@\/lib\/catalogMatch["']/g,
      `from ${JSON.stringify(catalogMatchUrl)}`
    )
    .replace(
      /import\s*\{[^}]*\}\s*from\s*["']@\/lib\/combinedSources["'];/m,
      `const activeExternalSources = () => []; const combinedSourceKey = () => null; const orderedSources = () => [];`
    )
    .replace(
      /^import \{ hydraHostKey \} from .*$/m,
      `const hydraHostKey = () => "direct";`
    );

  return (await import(toDataUrl(gsSrc, "gs"))).default;
}

test("titleMatchBuckets pairs near-identical spellings, space variants, and edge typos while keeping numbered sequels apart", async () => {
  const { normalizeCatalogTitle, titleMatchBuckets, titlesMatchNormalized } =
    await loadModule("src/lib/catalogMatch.js", { fresh: true });

  const sharesBucket = (a, b) => {
    const ba = new Set(titleMatchBuckets(a));
    return titleMatchBuckets(b).some(bucket => ba.has(bucket));
  };

  // Space-joined vs spaced variants
  const a = normalizeCatalogTitle("EldenRing");
  const b = normalizeCatalogTitle("Elden Ring");
  assert.equal(titlesMatchNormalized(a, b), true);
  assert.equal(sharesBucket(a, b), true);

  // Roman vs Arabic sequel number
  const gtaV = normalizeCatalogTitle("Grand Theft Auto V");
  const gta5 = normalizeCatalogTitle("Grand Theft Auto 5");
  assert.equal(titlesMatchNormalized(gtaV, gta5), true);
  assert.equal(sharesBucket(gtaV, gta5), true);

  // Leading-char typo on a long title (trailing trigram still matches)
  const cp1 = normalizeCatalogTitle("Cyberpunk 2077");
  const cp2 = normalizeCatalogTitle("Kyberpunk 2077");
  assert.equal(titlesMatchNormalized(cp1, cp2), true);
  assert.equal(sharesBucket(cp1, cp2), true);

  // Short spaced title transposition, head+tail 2-edit pairs, and front-shift pairs
  const trickyPairs = [
    ["ab cde", "ab dce"],
    ["grand theft auto v", "grnd theft auto 5"],
    ["hollow knight", "hlolow knights"],
    ["shadow of the tomb raider", "hadow of the tomb raiders"],
    ["cyberpunk 2077 phantom liberty", "cberpunk 2077 phantom libertys"],
  ];
  for (const [left, right] of trickyPairs) {
    assert.equal(titlesMatchNormalized(left, right), true, `${left} vs ${right}`);
    assert.equal(sharesBucket(left, right), true, `bucket ${left} vs ${right}`);
  }

  // __untitled__ keys emit no fuzzy buckets
  assert.deepEqual(titleMatchBuckets("__untitled__ 黒"), []);

  // Numbered sequels land in distinct buckets
  const sw1 = normalizeCatalogTitle("Star Wars Chapter 1");
  const sw2 = normalizeCatalogTitle("Star Wars Chapter 2");
  assert.equal(titlesMatchNormalized(sw1, sw2), false);
  assert.equal(sharesBucket(sw1, sw2), false);

  // Length-ratio fast-reject preserves exact match semantics
  assert.equal(titlesMatchNormalized("hades", "hades ultimate edition expanded"), false);
});

test("groupCatalogGames keeps distinct non-ASCII/untitled titles and different-prefix titles separate while avoiding O(N^2)", async () => {
  const { groupCatalogGames } = await loadModule("src/lib/catalogMatch.js", {
    fresh: true,
  });

  // Distinct non-ASCII titles that normalize to "" must never collapse into one card
  const nonAscii = groupCatalogGames([
    { game: "黒", customSource: "FitGirl", sourceRank: 1 },
    { game: "白", customSource: "FitGirl", sourceRank: 1 },
    { game: "鬼", customSource: "FitGirl", sourceRank: 1 },
    { game: "黒", customSource: "SteamRIP", sourceRank: 2 },
  ]);
  assert.equal(nonAscii.games.length, 3);
  assert.equal(nonAscii.groups.get("__untitled__ 黒")?.length, 2);

  // Distinct games whose first two words differ (e.g. NBA 2K entries, Bakery/Banker
  // Simulator, Death/Earth Must Die) must stay on separate cards, matching development.
  const distinctTitles = groupCatalogGames([
    { game: "NBA 2K17", customSource: "FitGirl", sourceRank: 1 },
    { game: "NBA 2K20", customSource: "FitGirl", sourceRank: 1 },
    { game: "NBA 2K22", customSource: "FitGirl", sourceRank: 1 },
    { game: "NBA 2K23", customSource: "FitGirl", sourceRank: 1 },
    { game: "NBA 2K27", customSource: "FitGirl", sourceRank: 1 },
    { game: "WWE 2K23", customSource: "FitGirl", sourceRank: 1 },
    { game: "WWE 2K24", customSource: "FitGirl", sourceRank: 1 },
    { game: "Bakery Simulator", customSource: "FitGirl", sourceRank: 1 },
    { game: "Banker Simulator", customSource: "FitGirl", sourceRank: 1 },
    { game: "Death Must Die", customSource: "FitGirl", sourceRank: 1 },
    { game: "Earth Must Die", customSource: "FitGirl", sourceRank: 1 },
  ]);
  assert.equal(distinctTitles.games.length, 11);
  assert.equal(distinctTitles.groups.size, 0);

  const input = [
    { game: "Grand Theft Auto V", customSource: "FitGirl", sourceRank: 1 },
    { game: "Grand Theft Auto 5", customSource: "SteamRIP", sourceRank: 2 },
    { game: "EldenRing v1.0", customSource: "FitGirl", sourceRank: 1 },
    { game: "Elden Ring v1.1", customSource: "SteamRIP", sourceRank: 2 },
    ...Array.from({ length: 100 }, (_, i) => ({
      game: `Star Wars Chapter ${i + 1}`,
      customSource: "FitGirl",
      sourceRank: 1,
    })),
  ];

  const { games, groups } = groupCatalogGames(input);
  // GTA V + GTA 5 share first two words and collapse into 1 group, while EldenRing /
  // Elden Ring and the 100 numbered Star Wars entries stay distinct.
  assert.equal(games.length, 103);
  assert.equal(groups.get("grand theft auto v")?.length, 2);
  assert.equal(groups.get("eldenring"), undefined);
  assert.equal(groups.get("elden ring"), undefined);
});

test("updateCache does not serialize the full catalog to localStorage and reclaims legacy cache keys once", async () => {
  const prevStorage = globalThis.localStorage;
  const storage = createMockLocalStorage({
    ascendara_games_cache: '[{"game":"Legacy"}]',
    local_ascendara_metadata_cache: '{"source":"LOCAL"}',
    local_ascendara_games_timestamp: "123",
    local_ascendara_last_updated: "yesterday",
  });
  globalThis.localStorage = storage;

  try {
    const gameService = await loadGameService();
    const games = [
      { game: "Hades", gameID: "H1", imgID: "I1" },
      { game: "Hollow Knight", gameID: "H2", imgID: "I2" },
    ];
    await gameService.updateCache(
      { games, metadata: { getDate: "2026-10-01", source: "LOCAL" } },
      true,
      "/mock/index",
      null
    );

    assert.deepEqual(storage.setKeys, [], "must not write full catalog to localStorage");
    assert.equal(storage._store.has("ascendara_games_cache"), false);
    assert.equal(storage._store.has("local_ascendara_metadata_cache"), false);
    assert.equal(storage._store.has("local_ascendara_games_timestamp"), false);
    assert.equal(storage._store.has("local_ascendara_last_updated"), false);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test("findCatalogMatch and findListings use indexed lookups, preserve semantics, and invalidate cleanly", async () => {
  const prevStorage = globalThis.localStorage;
  const prevWindow = globalThis.window;

  globalThis.localStorage = createMockLocalStorage();
  let activeSettings = {
    localIndex: "/mock/index",
    customSourcesMode: false,
    combineSources: false,
  };
  globalThis.window = {
    electron: {
      getSettings: async () => activeSettings,
      readLocalFile: async () => JSON.stringify({ games: [], metadata: {} }),
    },
    dispatchEvent: () => {},
  };

  try {
    const gameService = await loadGameService();
    const officialFirst = { game: "Cyberpunk 2077", gameID: "CP1", version: "2.1" };
    const officialSecond = {
      game: "Cyberpunk 2077: Ultimate Edition",
      gameID: "CP2",
      version: "2.2",
    };
    const customOnly = {
      game: "Bloodborne",
      gameID: "BB1",
      customSource: "FitGirl",
    };
    const gtaV = { game: "Grand Theft Auto V", gameID: "G1" };
    const gta5 = { game: "Grand Theft Auto 5", gameID: "G2" };

    await gameService.updateCache(
      {
        games: [customOnly, officialFirst, gtaV, officialSecond, gta5],
        metadata: { source: "LOCAL", local: true, combined: true },
      },
      true,
      "/mock/index",
      null
    );

    // findCatalogMatch ignores customSource entries and keeps first official match
    assert.equal(await gameService.findCatalogMatch("Bloodborne"), null);
    assert.equal(
      (await gameService.findCatalogMatch("Cyberpunk 2077 + All DLCs"))?.gameID,
      "CP1"
    );

    // findListings returns both exact and fuzzy matches in original catalog order
    const gtaListings = await gameService.findListings("Grand Theft Auto V");
    assert.deepEqual(
      gtaListings.map(g => g.gameID),
      ["G1", "G2"]
    );

    // Returned array is a fresh copy so caller mutations do not corrupt the index
    const cpListings = await gameService.findListings("Cyberpunk 2077");
    assert.deepEqual(
      cpListings.map(g => g.gameID),
      ["CP1", "CP2"]
    );
    cpListings.pop();
    const cpListingsAgain = await gameService.findListings("Cyberpunk 2077");
    assert.equal(cpListingsAgain.length, 2);

    // Returned array from sourceEntryGroups is also a defensive copy
    activeSettings = {
      localIndex: "/mock/index",
      customSourcesMode: true,
      customSource: { url: "https://custom.test/a.json", name: "FitGirl" },
      combineSources: false,
    };
    const groupedData = gameService._groupCatalogData({
      games: [
        { game: "Schedule I 0.4.5f2", customSource: "FitGirl", sourceRank: 1 },
        { game: "Schedule I 0.4.6f13", customSource: "SteamRIP", sourceRank: 2 },
      ],
      metadata: { customSource: true },
    });
    await gameService.updateCache(groupedData, false, null, "https://custom.test/a.json");
    const groupedListings = await gameService.findListings("Schedule I");
    assert.equal(groupedListings.length, 2);
    groupedListings.pop();
    assert.equal((await gameService.findListings("Schedule I")).length, 2);

    // Updating the catalog invalidates the lazy indexes
    activeSettings = {
      localIndex: "/mock/index",
      customSourcesMode: false,
      combineSources: false,
    };
    await gameService.updateCache(
      {
        games: [{ game: "Hades II", gameID: "H2" }],
        metadata: { source: "LOCAL", local: true },
      },
      true,
      "/mock/index",
      null
    );
    assert.equal(await gameService.findCatalogMatch("Cyberpunk 2077"), null);
    assert.equal((await gameService.findCatalogMatch("Hades II"))?.gameID, "H2");
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.window = prevWindow;
  }
});

test("findGameByGameID caches and deduplicates local-index fallback reads, retries errors, and respects clearMemoryCache", async () => {
  const prevStorage = globalThis.localStorage;
  const prevWindow = globalThis.window;

  globalThis.localStorage = createMockLocalStorage();

  let readCalls = 0;
  let shouldFail = true;
  let slowIndexAGate = null;
  let releaseSlowIndexA = null;
  let notifyIndexAEntered = null;
  let activeIndexPath = "/mock/index-a";

  globalThis.window = {
    electron: {
      getSettings: async () => ({
        localIndex: activeIndexPath,
        customSourcesMode: true,
        customSource: { url: "https://custom.test/feed.json", name: "FitGirl" },
        combineSources: false,
      }),
      readLocalFile: async filePath => {
        readCalls += 1;
        if (shouldFail) {
          throw new Error("temporary read failure");
        }
        if (filePath.includes("index-a") && slowIndexAGate) {
          notifyIndexAEntered?.();
          await slowIndexAGate;
        }
        if (filePath.includes("index-b")) {
          return JSON.stringify({
            games: [{ game: "Index B Game", gameID: "B99", download_links: {} }],
            metadata: {},
          });
        }
        return JSON.stringify({
          games: [
            { game: "Local One", gameID: "L1" },
            { game: "Local Two", gameID: "L2" },
          ],
          metadata: {},
        });
      },
    },
    dispatchEvent: () => {},
  };

  try {
    const gameService = await loadGameService();
    const seedCustomCache = () =>
      gameService.updateCache(
        {
          games: [{ game: "Custom Only", gameID: "C1", customSource: "FitGirl" }],
          metadata: { customSource: true },
        },
        false,
        null,
        "https://custom.test/feed.json"
      );

    await seedCustomCache();

    // Failed local fallback read returns null and is NOT cached so the next call retries
    assert.equal(await gameService.findGameByGameID("L1"), null);
    assert.equal(readCalls, 1);

    // Once healthy, concurrent misses share 1 disk read and subsequent misses hit the cached map
    shouldFail = false;
    const [r1, r2] = await Promise.all([
      gameService.findGameByGameID("L1"),
      gameService.findGameByGameID("L2"),
    ]);
    assert.equal(r1?.game, "Local One");
    assert.equal(r2?.game, "Local Two");
    assert.equal(readCalls, 2, "concurrent misses deduplicated into 1 read");

    // Subsequent lookup hits the cached fallback map with 0 extra disk reads
    const r1Again = await gameService.findGameByGameID("L1");
    assert.equal(r1Again?.game, "Local One");
    assert.equal(readCalls, 2);

    // Switching localIndex path reloads from the new path
    activeIndexPath = "/mock/index-b";
    const rB = await gameService.findGameByGameID("B99");
    assert.equal(rB?.game, "Index B Game");
    assert.equal(readCalls, 3);

    // clearMemoryCache resets fallback cache so next miss re-reads
    gameService.clearMemoryCache();
    await seedCustomCache();
    const rBAgain = await gameService.findGameByGameID("B99");
    assert.equal(rBAgain?.game, "Index B Game");
    assert.equal(readCalls, 4);

    // Mid-flight path switch race: slow /index-a finishing AFTER fast /index-b must
    // NOT clobber /index-b's cached fallback map.
    gameService.clearMemoryCache();
    await seedCustomCache();
    activeIndexPath = "/mock/index-a";
    slowIndexAGate = new Promise(resolve => {
      releaseSlowIndexA = resolve;
    });
    const indexAEntered = new Promise(resolve => {
      notifyIndexAEntered = resolve;
    });
    const slowA = gameService.findGameByGameID("L1");
    await indexAEntered;
    notifyIndexAEntered = null;

    activeIndexPath = "/mock/index-b";
    const fastB = await gameService.findGameByGameID("B99");
    assert.equal(fastB?.game, "Index B Game");
    const readsAfterFastB = readCalls;

    releaseSlowIndexA();
    slowIndexAGate = null;
    assert.equal((await slowA)?.game, "Local One");

    // Subsequent /index-b lookup still hits cache (0 extra disk reads)
    assert.equal((await gameService.findGameByGameID("B99"))?.game, "Index B Game");
    assert.equal(readCalls, readsAfterFastB);
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.window = prevWindow;
  }
});
