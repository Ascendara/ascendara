const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const load = () => loadModule("src/lib/spotlight.js");
const keyOf = game => game.game.toLowerCase();
const now = Date.parse("2026-12-24T12:00:00Z");
// g0 is the best match; every tenth game is a well known one
const feed = Array.from({ length: 400 }, (_, i) => ({
  key: `g${i}`,
  game: { game: `G${i}` },
  reason: { type: "played", games: [`Seed ${i % 5}`], genres: [] },
}));
const popularity = key => (Number(key.slice(1)) % 10 === 0 ? 0.99 : 0.85);

test("mixes taste with popular games, without repeats", async () => {
  const { pickSpotlight } = await load();
  const slides = pickSpotlight({ feed, popularity, keyOf, now });
  assert.equal(slides.length, 6);
  assert.equal(new Set(slides.map(item => item.key)).size, 6);
  assert.deepEqual(
    slides.map(item => item.reason.type),
    ["played", "played", "popular", "played", "played", "popular"]
  );
  const seeds = slides.flatMap(item => item.reason.games || []);
  assert.equal(new Set(seeds).size, seeds.length);
});

test("stays the same all day and changes the next", async () => {
  const { pickSpotlight } = await load();
  const keys = time =>
    pickSpotlight({ feed, popularity, keyOf, now: time }).map(item => item.key);
  assert.deepEqual(keys(now), keys(now + 3600 * 1000));
  assert.notDeepEqual(keys(now), keys(now + 24 * 3600 * 1000));
});

test("obscure games stay out while there are others", async () => {
  const { pickSpotlight } = await load();
  const slides = pickSpotlight({
    feed,
    popularity: key => (Number(key.slice(1)) < 100 ? 0.1 : 0.9),
    keyOf,
    now,
  });
  assert.ok(slides.every(item => Number(item.key.slice(1)) >= 100));
});

test("sources without genres show what was updated last", async () => {
  const { pickSpotlight } = await load();
  const games = Array.from({ length: 80 }, (_, i) => ({
    game: `G${i}`,
    latest_update: new Date(now - i * 864e5).toISOString(),
  }));
  const slides = pickSpotlight({ feed: [], games, keyOf, skip: new Set(["g0"]), now });
  assert.equal(slides.length, 6);
  assert.ok(slides.every(item => item.reason.type === "updated"));
  assert.ok(slides.every(({ key }) => key !== "g0" && Number(key.slice(1)) <= 40));
  assert.deepEqual(pickSpotlight({ feed: [], games: [], keyOf, now }), []);
});
