const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const load = () => loadModule("src/lib/tasteEngine.js", { fresh: true });
const NOW = Date.parse("2026-12-23T12:00:00Z");
const HOUR = 3600;

const game = (name, category, extra = {}) => ({
  game: name,
  gameID: name,
  category,
  size: "10 GB",
  weight: "1000",
  ...extra,
});

// Enough games of each kind that no single one decides a ranking
const MIXES = {
  Racer: ["Racing", "Sports"],
  Quest: ["Role-playing Game", "Open World", "Adventure"],
  Scare: ["Horror", "Survival", "Action"],
  Farm: ["Simulation", "Building", "Indie"],
  Tactic: ["Strategy", "Indie"],
};
const NAMES = "Amber Birch Cedar Drift Ember Frost Grove Haven Iris Juniper".split(" ");
const catalog = Object.entries(MIXES).flatMap(([kind, genres]) =>
  NAMES.map((name, i) =>
    game(`${name} ${kind}`, genres, {
      weight: String((i + 1) * 100),
      steamAppId: 1000000 + i,
    })
  )
);

async function setup(signals, taste, options, games = catalog) {
  const engine = await load();
  const model = engine.buildCatalogModel(games);
  const profile = engine.buildTasteProfile(model, signals, taste, NOW);
  const feed = engine.recommend(model, profile, { adventure: 0, now: NOW, ...options });
  return { ...engine, model, profile, feed };
}
const installed = (name, extra) => ({ game: name, installed: true, ...extra });
const top = (feed, count = 6) => feed.slice(0, count).map(item => item.game.game);

test("the page follows what is installed and never repeats it", async () => {
  const { feed } = await setup([installed("Amber Quest"), installed("Birch Quest")]);
  assert.ok(
    top(feed).every(name => name.endsWith("Quest")),
    top(feed).join()
  );
  assert.ok(!feed.some(item => /^(Amber|Birch) Quest$/.test(item.game.game)));
});

test("saved, uninstalled and store-owned games aren't recommended back", async () => {
  const { feed } = await setup([
    { game: "Amber Racer", saved: true },
    { game: "Birch Racer", history: true },
    { game: "Cedar Racer", owned: true },
    { game: "Drift Racer", installed: true, muted: true },
  ]);
  for (const name of ["Amber", "Birch", "Cedar", "Drift"])
    assert.ok(!feed.some(item => item.game.game === `${name} Racer`), name);
});

test("hours played outweigh installs, and an abandoned try barely counts", async () => {
  const { signalStrength } = await load();
  const day = 24 * HOUR * 1000;
  const played = signalStrength(
    { installed: true, playTime: 40 * HOUR, lastPlayed: NOW - day },
    NOW
  );
  const untouched = signalStrength({ installed: true }, NOW);
  const dropped = signalStrength(
    { installed: true, playTime: 600, lastPlayed: NOW - 90 * day },
    NOW
  );
  assert.ok(played > untouched && untouched > dropped);

  const { feed } = await setup([
    installed("Amber Racer", { playTime: 80 * HOUR, lastPlayed: NOW - day }),
    installed("Amber Farm", { playTime: 300, lastPlayed: NOW - 90 * day }),
  ]);
  assert.ok(
    top(feed, 4).every(name => name.endsWith("Racer")),
    top(feed).join()
  );
});

test("reasons name the games and genres behind a pick", async () => {
  const { feed } = await setup([installed("Amber Quest"), installed("Birch Quest")]);
  assert.equal(feed[0].reason.type, "installed");
  assert.deepEqual([...feed[0].reason.games].sort(), ["Amber Quest", "Birch Quest"]);
  assert.ok(feed[0].reason.genres.includes("Open World"));

  const picks = await setup([], { likedGenres: ["Racing"] });
  assert.equal(picks.feed[0].reason.type, "genres");
  assert.ok(picks.feed[0].reason.genres.includes("Racing"));
});

test("feedback tunes the ranking straight away", async () => {
  const signals = [installed("Amber Quest"), installed("Amber Scare")];
  const liked = await setup(signals, { likes: [game("Amber Farm", MIXES.Farm)] });
  assert.ok(top(liked.feed, 8).some(name => name.endsWith("Farm")));

  const disliked = await setup(signals, { dislikes: [game("Birch Scare", MIXES.Scare)] });
  assert.ok(!top(disliked.feed, 5).some(name => name.endsWith("Scare")));
  assert.ok(!disliked.feed.some(item => item.game.game === "Birch Scare"));

  const hidden = await setup(signals, { hidden: [game("Birch Scare", MIXES.Scare)] });
  assert.ok(!hidden.feed.some(item => item.game.game === "Birch Scare"));
  assert.ok(top(hidden.feed, 8).some(name => name.endsWith("Scare")));
});

test("avoided genres stay away unless they are filtered for", async () => {
  const signals = [installed("Amber Scare")];
  const taste = { avoidedGenres: ["Horror"] };
  const avoided = await setup(signals, taste);
  assert.ok(!avoided.feed.some(item => item.game.category.includes("Horror")));
  const asked = await setup(signals, taste, { genres: ["Horror"] });
  assert.ok(asked.feed.length > 0);
});

test("excluded games stop shaping the profile", async () => {
  const signals = [installed("Amber Quest"), installed("Amber Racer")];
  const { profile, feed } = await setup(signals, { excluded: ["amber racer"] });
  assert.deepEqual(
    profile.seeds.map(seed => seed.name),
    ["Amber Quest"]
  );
  assert.ok(!feed.some(item => item.game.game === "Amber Racer"));
});

test("turning adventure up brings in unfamiliar genres", async () => {
  const signals = [installed("Amber Farm"), installed("Birch Farm")];
  const safe = await setup(signals, {}, { adventure: 0 });
  const wild = await setup(signals, {}, { adventure: 1 });
  const novelty = feed => feed.slice(0, 10).reduce((sum, item) => sum + item.novelty, 0);
  assert.ok(novelty(wild.feed) > novelty(safe.feed));
  assert.equal(wild.feed[0].reason.type, "wildcard");
  // Adjacent, not random: Tactic shares Indie with the farm games
  assert.ok(wild.feed[0].game.game.endsWith("Tactic"), wild.feed[0].game.game);
});

test("moods and genres narrow the page", async () => {
  const games = [
    ...catalog,
    game("Tiny Puzzle", ["Indie"], { size: "300 MB" }),
    game("Party Kart", ["Racing"], { online: true }),
    game("Just Patched", ["Indie"], { latest_update: "2026-12-20" }),
    game("Not Counted", ["Indie"], { weight: "0" }),
  ];
  const names = async (options, taste = { likedGenres: ["Indie"] }) =>
    (await setup([], taste, options, games)).feed.map(item => item.game.game);
  assert.deepEqual(await names({ mood: "quick" }), ["Tiny Puzzle"]);
  assert.deepEqual(await names({ mood: "together" }), ["Party Kart"]);
  assert.deepEqual(await names({ mood: "fresh" }), ["Just Patched"]);
  assert.ok(!(await names({ mood: "gems" })).includes("Not Counted"));
  const racing = await names({ genres: ["Racing"] });
  assert.equal(racing.length, NAMES.length + 1);
});

test("similar to a game ranks by that game alone and finds its series", async () => {
  const games = [
    ...catalog,
    game("Dark Hollow", MIXES.Scare),
    game("Dark Hollow II", MIXES.Scare, { weight: "1" }),
  ];
  const { feed } = await setup(
    [installed("Amber Racer")],
    {},
    { similarTo: { game: "Dark Hollow" } },
    games
  );
  assert.equal(feed[0].game.game, "Dark Hollow II");
  assert.deepEqual(feed[0].reason.games, ["Dark Hollow"]);
  assert.ok(!feed.some(item => item.game.game === "Dark Hollow"));
});

test("a surprise comes from the top of the ranking and doesn't repeat", async () => {
  const { feed, surprise } = await setup([installed("Amber Quest")]);
  const seen = [];
  for (let i = 0; i < 15; i++) {
    const pick = surprise(feed, { adventure: 0, avoid: seen });
    assert.ok(feed.indexOf(pick) < 15);
    assert.ok(!seen.includes(pick.key));
    seen.push(pick.key);
  }
  assert.ok(surprise(feed, { adventure: 0, avoid: seen }));
  assert.equal(surprise([]), null);
});

test("a source without genres is reported as unsupported", async () => {
  const { buildCatalogModel } = await load();
  assert.equal(buildCatalogModel(catalog).supported, true);
  const bare = catalog.map(item => ({ ...item, category: [] }));
  assert.equal(buildCatalogModel(bare).supported, false);
});

test("the order holds within a day", async () => {
  const signals = [installed("Amber Quest")];
  const first = await setup(signals);
  const later = await setup(signals, {}, { now: NOW + 3 * HOUR * 1000 });
  assert.deepEqual(top(first.feed, 20), top(later.feed, 20));
});

test("wildcards don't pile up in one new genre", async () => {
  const signals = [installed("Amber Farm"), installed("Birch Quest")];
  const { feed } = await setup(signals, {}, { adventure: 1 });
  const fresh = feed
    .slice(0, 8)
    .filter(item => item.reason.type === "wildcard")
    .map(item => item.reason.genres[0]);
  assert.ok(fresh.length >= 4);
  assert.ok(new Set(fresh).size > 1, fresh.join());
});

test("VR games wait for a sign of a headset", async () => {
  const games = [...catalog, game("Beat Hall", ["Virtual Reality", "Indie"])];
  const shows = async (signals, options) =>
    (await setup(signals, {}, options, games)).feed.some(
      item => item.game.game === "Beat Hall"
    );
  const farm = installed("Amber Farm");
  const vr = installed("Other VR", { category: ["Virtual Reality"] });
  assert.equal(await shows([farm]), false);
  assert.equal(await shows([farm], { genres: ["Virtual Reality"] }), true);
  assert.equal(await shows([farm, vr]), true);
});
