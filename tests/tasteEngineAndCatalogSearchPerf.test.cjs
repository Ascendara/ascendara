"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const loadTaste = () => loadModule("src/lib/tasteEngine.js", { fresh: true });
const loadTonight = () => loadModule("src/lib/tonight.js", { fresh: true });
const loadSearch = () => loadModule("src/lib/catalogSearch.js", { fresh: true });

const NOW = Date.parse("2026-12-23T12:00:00Z");

const makeGame = (name, category, extra = {}) => ({
  game: name,
  gameID: name,
  category,
  size: "10 GB",
  weight: "1000",
  ...extra,
});

test("buildCatalogModel memoizes per games array reference via WeakMap", async () => {
  const { buildCatalogModel } = await loadTaste();
  const catalog = Array.from({ length: 50 }, (_, i) =>
    makeGame(`Game ${i}`, ["Action", "Indie"], { weight: String(i + 1) })
  );

  const first = buildCatalogModel(catalog);
  const second = buildCatalogModel(catalog);
  const copy = buildCatalogModel([...catalog]);

  assert.strictEqual(first, second);
  assert.notStrictEqual(first, copy);
  assert.equal(first.entries.length, 50);
  assert.equal(buildCatalogModel().supported, false);
});

test("sameSeries handles pre-stripped leading 'the' and O(1) first-word rejection", async () => {
  const { buildCatalogModel, similarity } = await loadTaste();
  const catalog = [
    makeGame("The Hollow Throne", ["Role-playing Game", "Action"], {
      steamAppId: 1200000,
    }),
    makeGame("Hollow Throne II", ["Role-playing Game", "Action"], {
      steamAppId: 1200500,
    }),
    makeGame("The Darkest Vale", ["Role-playing Game", "Action"], {
      steamAppId: 1200000,
    }),
    makeGame("The Darkest Vale 2", ["Role-playing Game", "Action"], {
      steamAppId: 1200500,
    }),
    makeGame("Other Chronicle", ["Role-playing Game", "Action"], {
      steamAppId: 1200500,
    }),
    makeGame("The 2", ["Action"], { steamAppId: 1200000 }),
    makeGame("The 3", ["Action"], { steamAppId: 1200100 }),
  ];

  const model = buildCatalogModel(catalog);
  const a = model.byKey.get("the hollow throne");
  const b = model.byKey.get("hollow throne ii");
  const c = model.byKey.get("the darkest vale");
  const d = model.byKey.get("the darkest vale 2");
  const other = model.byKey.get("other chronicle");
  const numA = model.byKey.get("the 2");
  const numB = model.byKey.get("the 3");

  assert.deepEqual(a.words, ["hollow", "throne"]);
  assert.deepEqual(c.words, ["darkest", "vale"]);
  assert.ok(similarity(model, a, b) > 1.2, "leading 'the' matches sequel without 'the'");
  assert.ok(similarity(model, c, d) > 1.2, "both leading 'the' match as same series");
  assert.ok(
    similarity(model, a, other) <= 1.0,
    "different first words do not get series boost"
  );
  assert.ok(
    similarity(model, numA, numB) <= 1.0,
    "digit-only words after 'the' do not match"
  );
});

test("genre-indexed compare deduplicates multi-genre seeds and preserves tie-break order", async () => {
  const { buildCatalogModel, buildTasteProfile, recommend } = await loadTaste();
  const genres = ["Action", "Adventure", "Role-playing Game", "Strategy", "Simulation"];
  const catalog = [];
  for (let i = 0; i < 65; i++) {
    const g1 = genres[i % genres.length];
    const g2 = genres[(i + 1) % genres.length];
    catalog.push(
      makeGame(`SeedTitle ${i}`, [g1, g2], {
        steamAppId: 1500000,
        size: "12 GB",
        weight: String(100 + i),
      })
    );
  }
  // Candidate sharing multiple genres with both low-index (<30) and high-index (>=30) seeds
  catalog.push(
    makeGame("Target MultiGenre", ["Action", "Adventure"], {
      steamAppId: 1500000,
      size: "12 GB",
      weight: "5000",
    }),
    makeGame("Disliked MultiGenre", ["Action", "Adventure"], {
      steamAppId: 1500000,
      size: "12 GB",
      weight: "5000",
    })
  );

  // Build 60 seeds (indices 0..59) so both seenLo (<30) and seenHi (>=30) bitmasks are exercised.
  const signals = Array.from({ length: 60 }, (_, i) => ({
    game: `SeedTitle ${i}`,
    installed: true,
    playTime: (60 - i) * 3600,
  }));

  const model = buildCatalogModel(catalog);
  const profile = buildTasteProfile(model, signals, {}, NOW);
  assert.equal(profile.seeds.length, 60);

  const feed = recommend(model, profile, { adventure: 0, now: NOW });
  const target = feed.find(item => item.game.game === "Target MultiGenre");
  assert.ok(target);
  assert.equal(target.reason.type, "played");
  // Multi-genre seed must never appear twice in reason.games
  assert.equal(
    new Set(target.reason.games).size,
    target.reason.games.length,
    `duplicate seed in reason.games: ${JSON.stringify(target.reason.games)}`
  );
  // SeedTitle 0 (highest strength, Action+Adventure) must rank ahead of lower-strength seeds
  assert.equal(target.reason.games[0], "SeedTitle 0");

  // Also test exact strength tie-break when entry genres visit a later seed's genre first.
  const tieCatalog = [
    ...Array.from({ length: 42 }, (_, i) =>
      makeGame(`Filler ${i}`, ["Racing", "Sports"], { weight: String(i + 1) })
    ),
    makeGame("Alpha Seed", ["Role-playing Game"], { steamAppId: 1500000, size: "10 GB" }),
    makeGame("Beta Seed", ["Adventure"], { steamAppId: 1500000, size: "10 GB" }),
    makeGame("Gamma Seed", ["Adventure"], { steamAppId: 1500000, size: "10 GB" }),
    makeGame("Dual Target", ["Adventure", "Role-playing Game"], {
      steamAppId: 1500000,
      size: "10 GB",
      weight: "9999",
    }),
  ];
  const tieModel = buildCatalogModel(tieCatalog);
  // Equal-strength seeds: Alpha (index 0, RPG), Beta (index 1, Adventure), Gamma (index 2, Adventure)
  const tieProfile = buildTasteProfile(
    tieModel,
    [
      { game: "Alpha Seed", installed: true },
      { game: "Beta Seed", installed: true },
      { game: "Gamma Seed", installed: true },
    ],
    {},
    NOW
  );
  const indexedFeed = recommend(tieModel, tieProfile, { adventure: 0, now: NOW });
  const unindexedProfile = { ...tieProfile, seedsByGenre: null, dislikesByGenre: null };
  const fallbackFeed = recommend(tieModel, unindexedProfile, { adventure: 0, now: NOW });
  assert.deepEqual(
    indexedFeed.map(item => ({ key: item.key, score: item.score, reason: item.reason })),
    fallbackFeed.map(item => ({ key: item.key, score: item.score, reason: item.reason }))
  );

  // Profile built against one model still ranks accurately against a different model with distinct genreIds
  const reorderedModel = buildCatalogModel([...tieCatalog].reverse());
  assert.notStrictEqual(reorderedModel.genreIds, tieModel.genreIds);
  const crossModelFeed = recommend(reorderedModel, tieProfile, {
    adventure: 0,
    now: NOW,
  });
  assert.deepEqual(
    crossModelFeed.map(item => item.key),
    indexedFeed.map(item => item.key)
  );
});

test("recommend defers explain() past DIVERSIFY_DEPTH (240) and computes lazily on read", async () => {
  const { buildCatalogModel, buildTasteProfile, recommend } = await loadTaste();
  const mixes = [
    ["Action", "Adventure"],
    ["Role-playing Game", "Open World"],
    ["Strategy", "Simulation"],
    ["Horror", "Survival"],
    ["Racing", "Sports"],
  ];
  const catalog = Array.from({ length: 320 }, (_, i) =>
    makeGame(`Catalog Game ${i}`, mixes[i % mixes.length], {
      weight: String((i % 50) + 1),
      steamAppId: 1000000 + i * 100,
    })
  );

  const model = buildCatalogModel(catalog);
  const profile = buildTasteProfile(
    model,
    [
      { game: "Catalog Game 0", installed: true, playTime: 20 * 3600 },
      { game: "Catalog Game 5", installed: true, playTime: 10 * 3600 },
    ],
    {},
    NOW
  );
  const feed = recommend(model, profile, { adventure: 0.2, now: NOW });

  assert.equal(feed.length, 318);
  // Top 240 items have eager own `reason`
  assert.equal(Object.prototype.hasOwnProperty.call(feed[0], "reason"), true);
  assert.equal(Object.prototype.hasOwnProperty.call(feed[239], "reason"), true);
  // Tail items past 240 defer `reason` until accessed
  const tail = feed[260];
  assert.equal(Object.prototype.hasOwnProperty.call(tail, "reason"), false);

  // Spreading with an explicit `reason` override (as useTonight/spotlight do) must not force explain()
  const overridden = { ...tail, reason: { type: "popular" } };
  assert.deepEqual(overridden.reason, { type: "popular" });
  assert.equal(Object.prototype.hasOwnProperty.call(tail, "reason"), false);

  // Accessing `.reason` computes it lazily and caches it as an own property
  const computed = tail.reason;
  assert.ok(computed && typeof computed.type === "string");
  assert.ok(Array.isArray(computed.genres));
  assert.equal(Object.prototype.hasOwnProperty.call(tail, "reason"), true);
  assert.strictEqual(tail.reason, computed);

  // Strict-mode direct assignment to `.reason` before first read must succeed cleanly
  const assignableTail = feed[261];
  assert.equal(Object.prototype.hasOwnProperty.call(assignableTail, "reason"), false);
  const customReason = { type: "popular" };
  assignableTail.reason = customReason;
  assert.strictEqual(assignableTail.reason, customReason);
  assert.equal(Object.prototype.hasOwnProperty.call(assignableTail, "reason"), true);

  // JSON.stringify on an unread tail item still includes the lazily computed reason
  const jsonTail = feed[262];
  assert.equal(Object.prototype.hasOwnProperty.call(jsonTail, "reason"), false);
  const parsed = JSON.parse(JSON.stringify(jsonTail));
  assert.ok(parsed.reason && typeof parsed.reason.type === "string");
});

test("newerVersions uses indexed catalog lookup and stays backwards-compatible", async () => {
  const { buildCatalogModel } = await loadTaste();
  const { newerVersions } = await loadTonight();

  const catalog = [
    { game: "Alpha: GOTY Edition", version: "2.1.0", latest_update: "2026-06-01" },
    { game: "Beta", version: "1.0.0", latest_update: "2026-05-01" },
    { game: "Gamma", version: "26465550", latest_update: "2026-07-01" },
    { game: "Delta", version: "26465550", latest_update: "2026-08-01" },
    { game: "Epsilon", version: "3.0.0" },
  ];
  const library = [
    { game: "Alpha", version: "2.0.0" },
    { game: "Beta", version: "1.0.0" },
    { game: "Gamma", version: "23473169" },
    { game: "Delta", version: "1.0.0" }, // semver vs build: not comparable
    { game: "Epsilon", version: "2.0.0" },
    { game: "Custom Game", version: "1.0", isCustom: true },
    { game: "Unknown Ver", version: "-1" },
  ];

  // 2-argument call (backwards compatible)
  const viaCatalog = newerVersions(library, catalog);
  assert.deepEqual(
    viaCatalog.map(g => g.game),
    ["Gamma", "Alpha: GOTY Edition", "Epsilon"]
  );

  // 3-argument call with prebuilt model matches identically
  const model = buildCatalogModel(catalog);
  const viaModel = newerVersions(library, catalog, model);
  assert.deepEqual(viaModel, viaCatalog);

  // Empty or non-eligible library returns []
  assert.deepEqual(newerVersions([], catalog), []);
  assert.deepEqual(newerVersions([{ game: "Alpha", version: "-1" }], catalog), []);
});

test("catalogSearch filters accurately across exact, multi-word, fuzzy, digit, category, and size criteria", async () => {
  const { filterCatalog, fuzzyMatch, parseSizeToGB, MAX_SIZE_GB } = await loadSearch();

  const games = [
    {
      game: "Hollow Knight",
      desc: "Explore a vast ruined kingdom of insects and heroes.",
      category: ["Action", "Indie"],
      size: "9 GB",
      dlc: true,
      online: false,
      weight: 500,
      latest_update: "2026-04-10",
    },
    {
      game: "Cyberpunk 2077",
      desc: "Open-world action-adventure RPG set in Night City.",
      category: ["Role-playing Game", "Open World"],
      size: "70 GB",
      dlc: true,
      online: false,
      weight: 900,
      latest_update: "2026-09-15",
    },
    {
      game: "Persona 5 Royal",
      desc: "Stylish Japanese RPG with phantom thieves.",
      category: ["Role-playing Game"],
      size: "41 GB",
      dlc: false,
      online: false,
      weight: 800,
      latest_update: "2026-01-20",
    },
    {
      game: "B2B Simulator",
      desc: "Manage a business logistics fleet online.",
      category: ["Simulation"],
      size: "800 MB",
      dlc: false,
      online: true,
      weight: 200,
      latest_update: "",
    },
    {
      game: "Élan Racing",
      desc: "High speed circuit racing.",
      category: ["Racing"],
      size: "1.5 TB",
      dlc: false,
      online: true,
      weight: 300,
    },
  ];

  // Exact mixed-case phrase match
  assert.deepEqual(
    filterCatalog(games, { query: "HOLLOW knight", sort: null }).map(g => g.game),
    ["Hollow Knight"]
  );
  // Multi-word split across title + description
  assert.deepEqual(
    filterCatalog(games, { query: "hollow kingdom", sort: null }).map(g => g.game),
    ["Hollow Knight"]
  );
  // Fuzzy subsequence match with missed letters in title and description
  assert.deepEqual(
    filterCatalog(games, { query: "hollw knght", sort: null }).map(g => g.game),
    ["Hollow Knight"]
  );
  assert.deepEqual(
    filterCatalog(games, { query: "kngdom", sort: null }).map(g => g.game),
    ["Hollow Knight"]
  );
  // Digit query requires exact substring (no fuzzy matching)
  assert.deepEqual(
    filterCatalog(games, { query: "2077", sort: null }).map(g => g.game),
    ["Cyberpunk 2077"]
  );
  assert.deepEqual(
    filterCatalog(games, { query: "p5", sort: null }).map(g => g.game),
    []
  );
  // Digit-containing title word ("b2b") matches exact substring "b2" but rejects non-digit fuzzy "bb"
  assert.deepEqual(
    filterCatalog(games, { query: "b2", sort: null }).map(g => g.game),
    ["B2B Simulator"]
  );
  assert.deepEqual(
    filterCatalog(games, { query: "bb", sort: null }).map(g => g.game),
    []
  );

  // Category, DLC, Online, and size slider filters
  assert.deepEqual(
    filterCatalog(games, { categories: ["Role-playing Game"], sort: "weight" }).map(
      g => g.game
    ),
    ["Cyberpunk 2077", "Persona 5 Royal"]
  );
  assert.deepEqual(
    filterCatalog(games, { online: true, sort: null }).map(g => g.game),
    ["B2B Simulator", "Élan Racing"]
  );
  assert.deepEqual(
    filterCatalog(games, { maxSize: 10, sort: null }).map(g => g.game),
    ["Hollow Knight", "B2B Simulator"]
  );
  // MAX_SIZE_GB disables upper bound so 1.5 TB is included
  assert.equal(filterCatalog(games, { maxSize: MAX_SIZE_GB, sort: null }).length, 5);

  // parseSizeToGB edge cases
  assert.equal(parseSizeToGB("1.5 TB"), 1536);
  assert.equal(parseSizeToGB("512 MB"), 0.5);
  assert.equal(parseSizeToGB(".. GB"), 0);
  assert.equal(parseSizeToGB(null), 0);

  // Standalone fuzzyMatch compatibility
  assert.equal(fuzzyMatch("Hollow Knight", "   "), true);
  assert.equal(fuzzyMatch("Hollow Knight", ""), false);
  assert.equal(fuzzyMatch("Hollow Knight", "hollw"), true);
  assert.equal(fuzzyMatch("Hollow Knight", "zzzzz"), false);
});

test("catalogSearch sorts match Intl.Collator, numeric timestamps, missing dates, and WeakMap reuse", async () => {
  const { filterCatalog, SORT_KEYS } = await loadSearch();
  assert.deepEqual(SORT_KEYS, [
    "weight",
    "weight-asc",
    "latest_update-desc",
    "name",
    "name-desc",
  ]);

  const games = [
    { game: "zebra", weight: 100, sourceRank: 1, latest_update: "2026-01-01" },
    { game: "Alpha", weight: 300, sourceRank: 0, latest_update: "2026-08-15" },
    { game: "missingDate", weight: 500, sourceRank: 0, latest_update: "" },
    { game: "invalidDate", weight: 400, sourceRank: 0, latest_update: "not-a-date" },
    {
      game: "numericTs",
      weight: 200,
      sourceRank: 0,
      latest_update: Date.parse("2026-10-01"),
    },
  ];

  // Date sort: newest valid dates first, missing/invalid dates at the end
  const byDate = filterCatalog(games, { sort: "latest_update-desc" });
  assert.deepEqual(
    byDate.slice(0, 3).map(g => g.game),
    ["numericTs", "Alpha", "zebra"]
  );
  assert.deepEqual(
    new Set(byDate.slice(3).map(g => g.game)),
    new Set(["missingDate", "invalidDate"])
  );

  // Name sort matches localeCompare / Intl.Collator
  const asc = filterCatalog(games, { sort: "name" }).map(g => g.game);
  const expectedAsc = games.map(g => g.game).sort((a, b) => a.localeCompare(b));
  assert.deepEqual(asc, expectedAsc);

  const desc = filterCatalog(games, { sort: "name-desc" }).map(g => g.game);
  const expectedDesc = games.map(g => g.game).sort((a, b) => b.localeCompare(a));
  assert.deepEqual(desc, expectedDesc);

  // Weight sort respects sourceRank first, then weight desc
  const byWeight = filterCatalog(games, { sort: "weight" }).map(g => g.game);
  assert.equal(byWeight.at(-1), "zebra");
  assert.equal(byWeight[0], "missingDate");

  // Mutating returned array does not corrupt cached WeakMap entries
  byWeight.push({ game: "Injected" });
  assert.equal(filterCatalog(games, { sort: "weight" }).length, 5);
});
