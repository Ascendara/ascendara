const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const HOUR = 3600;
const load = () => loadModule("src/lib/tonight.js");
const game = (name, hours, launches, extra = {}) => ({
  game: name,
  playTime: hours * HOUR,
  totalTime: hours * HOUR,
  launchCount: launches,
  ...extra,
});
const pick = (name, extra = {}) => ({
  key: name.toLowerCase(),
  game: { game: name, ...extra },
  reason: { type: "genres", games: [], genres: ["Action"] },
});
const plan = async input =>
  (await load()).planTonight({ library: [], saved: [], feed: [], minutes: 45, ...input });

test("usual session ignores launches that say nothing about play", async () => {
  const { usualSession } = await load();
  assert.equal(usualSession(game("A", 10, 10)), 60);
  assert.equal(usualSession(game("One launch", 3, 1)), null);
  assert.equal(usualSession({ playTime: 3977, launchCount: 28 }), null);
  assert.equal(usualSession(game("Left running", 100, 2)), null);
  assert.equal(usualSession({}), null);
});

test("the game to continue follows the time available", async () => {
  const library = [game("Quick One", 10, 30), game("Long One", 60, 20)];
  const first = async minutes =>
    (await plan({ library, minutes }))[0].options[0].game.game;
  assert.equal(await first(20), "Quick One");
  assert.equal(await first(180), "Long One");
});

test("barely played and unopened games get another go, before saved ones", async () => {
  const slots = await plan({
    library: [game("Tried", 0.4, 1), game("Unopened", 0, 0)],
    saved: [{ game: "Saved" }],
    feed: [pick("New")],
  });
  const retry = slots.find(({ slot }) => slot === "retry");
  assert.equal(retry.options.at(-1).game.game, "Saved");
  assert.deepEqual(
    Object.fromEntries(retry.options.map(o => [o.game.game, o.reason.type])),
    { Tried: "barely", Unopened: "unopened", Saved: "saved" }
  );
});

test("three slots, with no game in two of them", async () => {
  const feed = ["A", "B", "C", "D", "Tried"].map(name => pick(name));
  for (const library of [[], [game("Tried", 0.4, 1)]]) {
    const slots = await plan({ library, feed });
    assert.equal(slots.length, 3);
    const keys = slots.flatMap(({ options }) => options.map(option => option.key));
    assert.equal(new Set(keys).size, keys.length);
  }
  assert.deepEqual(await plan({}), []);
});

test("only comparable, newer versions count as updates", async () => {
  const { newerVersions } = await load();
  const library = [
    { game: "Older", version: "1.0.6" },
    { game: "Same", version: "2.0" },
    { game: "Build", version: "23473169" },
    { game: "Mixed", version: "1.0.3" },
    { game: "Custom", version: "1.0", isCustom: true },
    { game: "Unknown", version: "-1" },
  ];
  const catalog = [
    { game: "Older", version: "1.2", latest_update: "2026-01-01" },
    { game: "Same", version: "2.0" },
    { game: "Build", version: "26465550", latest_update: "2026-02-01" },
    { game: "Mixed", version: "26465550" },
    { game: "Custom", version: "2.0" },
    { game: "Unknown", version: "2.0" },
    { game: "Not installed", version: "9" },
  ];
  assert.deepEqual(
    newerVersions(library, catalog).map(item => item.game),
    ["Build", "Older"]
  );
});
