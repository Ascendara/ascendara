// Chooses the games at the top of Home. Pure functions, no storage or network.

const SLIDES = 6;
// Every third slide is something popular, so there is more than taste to go on
const POPULAR_EVERY = 3;
const TASTE_POOL = 40;
// The big spot is for games most people have heard of
const WELL_KNOWN = 0.8;
const POPULAR_POOL = 100;

const DAY = 24 * 60 * 60 * 1000;

// A steady number between 0 and 1 for a game on a given day
function roll(key, day) {
  let hash = 2166136261 ^ day;
  for (let i = 0; i < key.length; i++)
    hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  hash = Math.imul(hash ^ (hash >>> 15), 2246822507);
  return ((hash ^ (hash >>> 13)) >>> 0) / 4294967296;
}

// Best matches first, shuffled enough each day that Home doesn't stand still
const forToday = (items, day) =>
  items
    .map((item, index) => ({
      item,
      order: index / items.length + 0.8 * roll(item.key, day),
    }))
    .sort((a, b) => a.order - b.order)
    .map(({ item }) => item);

/**
 * @param {object} input
 * @param {{ key: string, game: object, reason: object }[]} input.feed every game
 * worth recommending, best match first
 * @param {(key: string) => number} input.popularity 0 to 1
 * @param {object[]} input.games the catalog, for sources without genres
 * @param {(game: object) => string} input.keyOf
 * @param {Set<string>} input.skip games someone has or turned down
 */
export function pickSpotlight({
  feed,
  popularity,
  games = [],
  keyOf,
  skip = new Set(),
  now = Date.now(),
}) {
  const day = Math.floor(now / DAY);
  if (!feed.length) {
    const updated = game => Date.parse(game.latest_update || "") || 0;
    const newest = games
      .map(game => ({ key: keyOf(game), game, reason: { type: "updated" } }))
      .filter(item => item.key && updated(item.game) && !skip.has(item.key))
      .sort((a, b) => updated(b.game) - updated(a.game))
      .slice(0, TASTE_POOL);
    return forToday(newest, day).slice(0, SLIDES);
  }

  const known = new Set(
    [...feed]
      .sort((a, b) => popularity(b.key) - popularity(a.key))
      .slice(0, POPULAR_POOL)
      .map(item => item.key)
  );
  const popular = forToday(
    feed.filter(item => known.has(item.key)).slice(0, TASTE_POOL),
    day
  ).map(item => ({ ...item, reason: { type: "popular" } }));
  const liked = feed.filter(item => popularity(item.key) >= WELL_KNOWN);
  const taste = forToday((liked.length ? liked : feed).slice(0, TASTE_POOL), day);

  const slides = [];
  const used = new Set();
  const reasons = new Set();
  const take = (list, varied) => {
    const free = list.filter(item => !used.has(item.key));
    // Six games because of the same favourite would look like one idea
    const item =
      (varied && free.find(({ reason }) => !reasons.has(reason.games?.[0]))) || free[0];
    if (!item) return;
    used.add(item.key);
    if (item.reason.games?.[0]) reasons.add(item.reason.games[0]);
    slides.push(item);
  };
  for (let index = 1; index <= SLIDES; index++) {
    if (index % POPULAR_EVERY === 0) take(popular);
    else take(taste, true);
  }
  return slides;
}
