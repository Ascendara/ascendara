// Taste engine behind the For You page. Pure functions: it is given the catalog
// and the games someone plays or saved, and ranks the rest. Nothing leaves the PC.
//
// The catalog only knows genres, online play, size, popularity, update date and
// Steam app ID, so similarity is built from those plus shared series names.

import { normalizeCatalogTitle } from "./catalogMatch.js";

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 3600;
const MAX_SEEDS = 60;
// How deep the variety pass goes; past this the plain ranking is good enough
const DIVERSIFY_DEPTH = 240;
// Below this many games with genres there is nothing to compare (custom sources)
export const MIN_GAMES_WITH_GENRES = 40;

const NO_GENRE = new Set(["uncategorized"]);
const RPG = "Role-playing Game";
const VR = "Virtual Reality";
const FILLER_WORDS = new Set(["the", "a", "an", "of", "and", "to", "in", "for", "my"]);

export const genresOf = game =>
  (Array.isArray(game?.category) ? game.category : []).filter(
    genre => typeof genre === "string" && genre && !NO_GENRE.has(genre.toLowerCase())
  );

export const titleOf = game => game?.game || game?.name || "";

/** Same key for one game across versions, editions and sources. */
export const tasteKey = game => {
  const title = titleOf(game);
  return normalizeCatalogTitle(title) || title.trim().toLowerCase();
};

export function sizeInGB(size) {
  const match = String(size || "").match(/([\d.]+)\s*(TB|GB|MB)/i);
  if (!match) return 0;
  const value = parseFloat(match[1]);
  if (!Number.isFinite(value)) return 0;
  const unit = match[2].toUpperCase();
  return unit === "TB" ? value * 1024 : unit === "MB" ? value / 1024 : value;
}

// Steam numbers its apps in order, so an ID roughly dates a game. Only ever used
// to compare two games, never shown.
const APP_ID_YEARS = [
  [0, 2003],
  [20000, 2009],
  [200000, 2012],
  [400000, 2015],
  [750000, 2017],
  [1200000, 2019],
  [1800000, 2021],
  [2700000, 2023],
  [3500000, 2025],
  [5300000, 2027],
];

function eraOf(appId) {
  const id = Number(appId);
  if (!Number.isFinite(id) || id <= 0) return null;
  for (let i = 1; i < APP_ID_YEARS.length; i++) {
    const [endId, endYear] = APP_ID_YEARS[i];
    if (id > endId) continue;
    const [startId, startYear] = APP_ID_YEARS[i - 1];
    return startYear + ((id - startId) / (endId - startId)) * (endYear - startYear);
  }
  return APP_ID_YEARS.at(-1)[1];
}

function toVector(genres, idf) {
  const vector = new Map();
  let sum = 0;
  for (const genre of new Set(genres)) {
    const weight = idf.get(genre) ?? 1;
    vector.set(genre, weight);
    sum += weight * weight;
  }
  const norm = Math.sqrt(sum) || 1;
  for (const [genre, weight] of vector) vector.set(genre, weight / norm);
  return vector;
}

function dot(a, b) {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let sum = 0;
  for (const [key, value] of small) sum += value * (large.get(key) || 0);
  return sum;
}

/** Everything about the catalog that doesn't depend on who is looking. */
export function buildCatalogModel(games = []) {
  const genreCounts = new Map();
  const wordCounts = new Map();
  const entries = [];
  const byKey = new Map();
  const byGameID = new Map();
  const byAppId = new Map();

  for (const game of games) {
    const key = tasteKey(game);
    if (!key || byKey.has(key)) continue;
    const words = key.split(" ").filter(Boolean);
    const genres = genresOf(game);
    const entry = {
      key,
      game,
      genres,
      words,
      size: sizeInGB(game.size),
      era: eraOf(game.steamAppId),
      popularity: 0,
    };
    entries.push(entry);
    byKey.set(key, entry);
    if (game.gameID) byGameID.set(String(game.gameID), entry);
    if (game.steamAppId) byAppId.set(String(game.steamAppId), entry);
    for (const genre of new Set(genres))
      genreCounts.set(genre, (genreCounts.get(genre) || 0) + 1);
    for (const word of new Set(words))
      wordCounts.set(word, (wordCounts.get(word) || 0) + 1);
  }

  // Sharing "Racing" says far more than sharing "Indie"
  const idf = new Map();
  for (const [genre, count] of genreCounts)
    idf.set(genre, Math.log(1 + entries.length / count));
  for (const entry of entries) entry.vector = toVector(entry.genres, idf);

  const ranked = entries
    .filter(entry => Number(entry.game.weight) > 0)
    .sort((a, b) => Number(a.game.weight) - Number(b.game.weight));
  ranked.forEach((entry, index) => {
    entry.popularity = (index + 1) / ranked.length;
  });

  return {
    entries,
    byKey,
    byGameID,
    byAppId,
    idf,
    wordCounts,
    genres: [...genreCounts].sort((a, b) => b[1] - a[1]).map(([genre]) => genre),
    supported:
      entries.filter(entry => entry.genres.length).length >= MIN_GAMES_WITH_GENRES,
  };
}

const findEntry = (model, item) =>
  model.byKey.get(tasteKey(item)) ||
  (item.gameID && model.byGameID.get(String(item.gameID))) ||
  (item.steamAppId && model.byAppId.get(String(item.steamAppId))) ||
  null;

/** How strongly one game speaks for someone's taste. */
export function signalStrength(signal, now = Date.now()) {
  const seconds = Math.max(0, Number(signal.playTime) || 0);
  const hours = seconds / HOUR;
  let strength = 0;
  if (signal.installed) strength += 1;
  else if (signal.history) strength += 0.5;
  // Big store libraries are full of bundles nobody opened
  else if (signal.owned) strength += 0.2;
  if (signal.saved) strength += 0.8;

  strength += Math.min(3, Math.log1p(hours) * 0.8);
  strength += Math.min(0.5, Math.log1p(Number(signal.launchCount) || 0) * 0.15);

  const lastPlayed =
    typeof signal.lastPlayed === "number"
      ? signal.lastPlayed
      : Date.parse(signal.lastPlayed || "");
  if (Number.isFinite(lastPlayed) && lastPlayed > 0) {
    const days = (now - lastPlayed) / DAY;
    if (days <= 14) strength *= 1.3;
    else if (days > 365) strength *= 0.7;
    // Tried briefly, then left alone for a month
    if (seconds > 0 && seconds < HOUR / 2 && days > 30) strength *= 0.3;
  }
  if (signal.favorite) strength += 1.5;
  return strength;
}

const signalKind = signal => {
  if (signal.favorite) return "favorite";
  if (Number(signal.playTime) >= HOUR / 2) return "played";
  if (signal.installed) return "installed";
  if (signal.saved) return "saved";
  return "owned";
};

/**
 * What someone likes, from their games and their feedback.
 * @param {object} model from buildCatalogModel
 * @param {object[]} signals games they have, with playTime, saved, favorite, ...
 * @param {object} taste saved feedback, see tasteStore
 */
export function buildTasteProfile(model, signals = [], taste = {}, now = Date.now()) {
  const excluded = new Set(taste.excluded || []);
  const owned = new Set();
  const seeds = [];
  const seen = new Set();

  const addSeed = (item, strength, kind) => {
    const entry = findEntry(model, item);
    const genres = entry?.genres.length ? entry.genres : genresOf(item);
    const key = entry?.key || tasteKey(item);
    if (!genres.length || strength <= 0 || seen.has(key)) return;
    seen.add(key);
    seeds.push({
      key,
      name: titleOf(item) || titleOf(entry?.game),
      kind,
      strength,
      genres,
      vector: entry?.genres.length ? entry.vector : toVector(genres, model.idf),
      era: entry?.era ?? eraOf(item.steamAppId),
      size: entry?.size || sizeInGB(item.size),
      words: entry?.words || key.split(" "),
    });
  };

  // Feedback first, so "More like this" wins over the same game being saved
  for (const item of taste.likes || []) addSeed(item, 2.5, "liked");
  for (const signal of signals) {
    const key = tasteKey(signal);
    const entry = findEntry(model, signal);
    if (signal.installed || signal.owned || signal.history || signal.saved) {
      owned.add(key);
      if (entry) owned.add(entry.key);
    }
    if (signal.muted || excluded.has(key)) continue;
    addSeed(signal, signalStrength(signal, now), signalKind(signal));
  }
  seeds.sort((a, b) => b.strength - a.strength);

  const genreWeights = new Map();
  const bump = (genre, amount) =>
    genreWeights.set(genre, (genreWeights.get(genre) || 0) + amount);
  let total = 0;
  for (const seed of seeds) {
    total += seed.strength;
    for (const [genre, weight] of seed.vector) bump(genre, weight * seed.strength);
  }
  const pick = Math.max(2, total * 0.2);
  for (const genre of taste.likedGenres || []) bump(genre, pick);

  const dislikes = (taste.dislikes || [])
    .map(item => findEntry(model, item) || { ...item, genres: genresOf(item) })
    .filter(item => item.genres.length)
    .map(item => ({
      ...item,
      words: item.words || tasteKey(item).split(" "),
      vector: item.vector || toVector(item.genres, model.idf),
    }));
  for (const item of dislikes)
    for (const [genre, weight] of item.vector) bump(genre, -weight * 0.4);

  const avoided = new Set(taste.avoidedGenres || []);
  for (const [genre, weight] of genreWeights)
    if (weight <= 0 || avoided.has(genre)) genreWeights.delete(genre);

  const topWeight = Math.max(0, ...genreWeights.values());
  const sum = [...genreWeights.values()].reduce((a, b) => a + b, 0) || 1;
  const norm = Math.sqrt([...genreWeights.values()].reduce((a, b) => a + b * b, 0)) || 1;

  return {
    seeds: seeds.slice(0, MAX_SEEDS),
    seedCount: seeds.length,
    maxStrength: seeds[0]?.strength || 1,
    vector: new Map([...genreWeights].map(([genre, w]) => [genre, w / norm])),
    topGenres: [...genreWeights]
      .sort((a, b) => b[1] - a[1])
      .map(([genre, weight]) => ({
        genre,
        share: weight / sum,
        level: weight / topWeight,
      })),
    levels: new Map([...genreWeights].map(([genre, w]) => [genre, w / topWeight])),
    dislikes,
    avoided,
    owned,
    hidden: new Set([
      ...(taste.hidden || []).map(tasteKey),
      ...(taste.dislikes || []).map(tasteKey),
    ]),
    empty: genreWeights.size === 0,
  };
}

// "Dark Souls" and "Dark Souls II": the titles start with the same uncommon words
function sameSeries(a, b, wordCounts) {
  const strip = words => (words[0] === "the" ? words.slice(1) : words);
  const left = strip(a);
  const right = strip(b);
  const shared = [];
  while (
    shared.length < Math.min(left.length, right.length) &&
    left[shared.length] === right[shared.length]
  )
    shared.push(left[shared.length]);
  while (
    shared.length &&
    (FILLER_WORDS.has(shared.at(-1)) || /^\d+$/.test(shared.at(-1)))
  )
    shared.pop();
  if (!shared.length) return false;
  const rarest = Math.min(
    ...shared.filter(word => !FILLER_WORDS.has(word)).map(w => wordCounts.get(w) || 1)
  );
  return shared.length > 1 ? rarest <= 30 : shared[0].length >= 5 && rarest <= 8;
}

/** How alike two games are: 0 to 1, and a little over 1 within a series. */
export function similarity(model, a, b) {
  const genres = dot(a.vector, b.vector);
  const era = a.era && b.era ? 1 - Math.min(1, Math.abs(a.era - b.era) / 8) : 0.5;
  const size =
    a.size && b.size ? 1 - Math.min(1, Math.abs(Math.log2(a.size / b.size)) / 5) : 0.5;
  const series = genres > 0 && sameSeries(a.words, b.words, model.wordCounts) ? 0.3 : 0;
  // Era and size only tell apart games that already share genres
  return genres * (0.8 + 0.1 * era + 0.1 * size) + series;
}

const has = (entry, ...genres) => genres.some(genre => entry.genres.includes(genre));

// Presets over what the catalog records. Popularity 0 means nobody has counted yet,
// which is unknown rather than a hidden gem.
export const MOODS = {
  quick: entry =>
    entry.size > 0 &&
    entry.size <= 2 &&
    !has(entry, RPG, "Open World", "Strategy", "Survival"),
  together: entry => Boolean(entry.game.online) || has(entry, "Multiplayer"),
  story: entry =>
    Boolean(entry.game.storyOnly) ||
    (has(entry, "Adventure", RPG) &&
      !has(entry, "Multiplayer", "Sports", "Racing", "Shooters", "Building")),
  chill: entry =>
    has(entry, "Simulation", "Building", "Adventure") &&
    !has(entry, "Action", "Horror", "Survival", "Shooters", "First-person Shooter"),
  intense: entry =>
    has(entry, "Action") &&
    has(entry, "Shooters", "First-person Shooter", "Horror", "Survival", "Racing"),
  gems: entry => entry.popularity > 0 && entry.popularity <= 0.5,
  fresh: (entry, now) => {
    const updated = Date.parse(entry.game.latest_update || "");
    return Number.isFinite(updated) && now - updated <= 30 * DAY;
  },
};

// The same number for the same game all day, so the order holds still while
// browsing but tomorrow's page isn't today's
function dailyNoise(key, day) {
  let hash = 2166136261 ^ day;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 2246822507);
  hash ^= hash >>> 13;
  return (hash >>> 0) / 4294967295;
}

function explain(entry, match, profile, adventure, anchor) {
  const shared = seed => entry.genres.filter(genre => seed.genres.includes(genre));
  if (anchor) return { type: "similar", games: [anchor.name], genres: shared(anchor) };

  const known = entry.genres
    .filter(genre => (profile.levels.get(genre) || 0) >= 0.25)
    .sort((a, b) => profile.levels.get(b) - profile.levels.get(a));
  // The most telling new genre first, so "Survival" is named before "Indie"
  const fresh = entry.genres
    .filter(genre => (profile.levels.get(genre) || 0) < 0.25)
    .sort((a, b) => entry.vector.get(b) - entry.vector.get(a));

  if (adventure >= 0.4 && fresh.length && match.novelty >= 0.4) {
    return { type: "wildcard", games: [], genres: [fresh[0], ...known.slice(0, 1)] };
  }
  const [first, second] = match.seeds;
  if (first?.score >= 0.7) {
    const games = [first.seed.name];
    if (
      second?.score >= 0.7 &&
      second.seed.kind === first.seed.kind &&
      second.score >= first.score - 0.1
    )
      games.push(second.seed.name);
    return { type: first.seed.kind, games, genres: shared(first.seed) };
  }
  if (known.length) return { type: "genres", games: [], genres: known.slice(0, 2) };
  return { type: "explore", games: [], genres: entry.genres.slice(0, 2) };
}

// Keeps one genre mix, one series or one favourite game from filling the page
function diversify(ranked) {
  const pool = ranked.slice(0, DIVERSIFY_DEPTH);
  const mixes = new Map();
  const sources = new Map();
  const series = new Map();
  const result = [];
  while (pool.length) {
    let best = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      const score =
        pool[i].score -
        0.035 * (mixes.get(pool[i].mix) || 0) -
        (pool[i].source?.startsWith("new:") ? 0.07 : 0.025) *
          (sources.get(pool[i].source) || 0) -
        0.12 * (series.get(pool[i].series) || 0);
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    const [item] = pool.splice(best, 1);
    mixes.set(item.mix, (mixes.get(item.mix) || 0) + 1);
    series.set(item.series, (series.get(item.series) || 0) + 1);
    if (item.source) sources.set(item.source, (sources.get(item.source) || 0) + 1);
    result.push(item);
  }
  return [...result, ...ranked.slice(DIVERSIFY_DEPTH)];
}

// What compare() found per profile. Moods and the adventure setting only weigh these
// differently, so changing one doesn't compare every game with every other again.
const comparisons = new WeakMap();

// How a game relates to the profile, or to the anchor when there is one
function compare(model, profile, entry, anchor) {
  let match;
  const seeds = [];
  if (anchor) {
    match = similarity(model, anchor, entry);
  } else {
    let nearest = 0;
    for (const seed of profile.seeds) {
      if (seed.key === entry.key) continue;
      const score = similarity(model, seed, entry);
      const weighted = score * (0.65 + 0.35 * (seed.strength / profile.maxStrength));
      if (weighted > nearest) nearest = weighted;
      if (seeds.length < 2 || weighted > seeds[1].weighted) {
        seeds.push({ seed, score, weighted });
        seeds.sort((a, b) => b.weighted - a.weighted);
        seeds.length = Math.min(2, seeds.length);
      }
    }
    const overall = dot(profile.vector, entry.vector);
    match = profile.seeds.length ? 0.5 * overall + 0.5 * nearest : overall;
  }

  let known = 0;
  let mass = 0;
  for (const [genre, weight] of entry.vector) {
    mass += weight;
    const level = profile.levels.get(genre) || 0;
    known += weight * Math.min(1, level / 0.35);
  }
  const novelty = profile.empty ? 0 : 1 - known / (mass || 1);

  let penalty = 0;
  for (const item of profile.dislikes)
    penalty = Math.max(penalty, similarity(model, item, entry) - 0.5);
  return { match, seeds, novelty, penalty };
}

/**
 * Rank the catalog for a profile.
 * @param {object} options
 * @param {number} options.adventure 0 stays close to the profile, 1 leaves it
 * @param {string|null} options.mood key of MOODS
 * @param {string[]} options.genres show only games with one of these
 * @param {object|null} options.similarTo rank by likeness to this game instead
 * @param {(game: object) => boolean} options.allow e.g. the mature content filter
 * @returns {{ key: string, game: object, score: number, reason: object }[]}
 */
export function recommend(model, profile, options = {}) {
  const { adventure = 0.2, mood = null, genres = [], similarTo = null } = options;
  const { allow = () => true, now = Date.now() } = options;
  const moodTest = mood ? MOODS[mood] : null;
  const wanted = new Set(genres);
  const day = Math.floor(now / DAY);

  let anchor = null;
  if (similarTo) {
    const entry = findEntry(model, similarTo);
    const own = genresOf(similarTo);
    if (entry?.genres.length) anchor = { ...entry, name: titleOf(similarTo) };
    else if (own.length)
      anchor = {
        key: tasteKey(similarTo),
        name: titleOf(similarTo),
        genres: own,
        words: tasteKey(similarTo).split(" "),
        vector: toVector(own, model.idf),
        size: sizeInGB(similarTo.size),
        era: eraOf(similarTo.steamAppId),
      };
  }

  const wantsVr =
    wanted.has(VR) || profile.levels.has(VR) || Boolean(anchor?.genres.includes(VR));

  if (!comparisons.has(profile)) comparisons.set(profile, new Map());
  const known = comparisons.get(profile);

  const ranked = [];
  for (const entry of model.entries) {
    if (!entry.genres.length) continue;
    if (profile.owned.has(entry.key) || profile.hidden.has(entry.key)) continue;
    if (anchor?.key === entry.key || !allow(entry.game)) continue;
    // Naming a genre in the filters is a clearer wish than having avoided it before
    if (entry.genres.some(genre => profile.avoided.has(genre) && !wanted.has(genre)))
      continue;
    if (wanted.size && !entry.genres.some(genre => wanted.has(genre))) continue;
    if (moodTest && !moodTest(entry, now)) continue;
    // Needs a headset, so only for people who show signs of owning one
    if (!wantsVr && entry.genres.includes(VR)) continue;

    const facts = anchor
      ? compare(model, profile, entry, anchor)
      : (known.get(entry) ?? compare(model, profile, entry, null));
    if (!anchor) known.set(entry, facts);
    const { match, seeds, novelty, penalty } = facts;
    if (anchor && match < 0.3) continue;

    // A wildcard is one step away: something familiar next to something new
    const adjacent =
      0.6 * novelty * Math.min(1, match / 0.25) +
      0.4 * (1 - Math.min(1, Math.abs(match - 0.45) / 0.45));
    let score = (1 - adventure) * match + adventure * adjacent;

    score -= penalty * 0.7;
    score += (mood === "gems" ? 0 : 0.15) * entry.popularity;
    score += dailyNoise(entry.key, day) * (0.04 + 0.08 * adventure);

    const reason = explain(entry, { seeds, novelty }, profile, adventure, anchor);
    ranked.push({
      key: entry.key,
      game: entry.game,
      score,
      novelty,
      mix: [...entry.genres].sort().join("|"),
      series: entry.words
        .filter(word => !FILLER_WORDS.has(word))
        .slice(0, 2)
        .join(" "),
      // What put it here: a favourite game, or the new genre it offers
      source: anchor
        ? null
        : reason.type === "wildcard"
          ? `new:${reason.genres[0]}`
          : reason.games[0],
      reason,
    });
  }
  ranked.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  return diversify(ranked);
}

/**
 * Controlled randomness: picks from the top of a ranking, so filters and the
 * adventure setting still apply. `avoid` holds keys already offered.
 */
export function surprise(
  ranked,
  { adventure = 0.2, avoid = [], random = Math.random } = {}
) {
  if (!ranked.length) return null;
  const pool = ranked.slice(0, Math.round(15 + adventure * 85));
  const skip = new Set(avoid);
  const unseen = pool.filter(item => !skip.has(item.key));
  const options = unseen.length ? unseen : pool;
  const falloff = 8 + adventure * 60;
  const weights = options.map((_, index) => Math.exp(-index / falloff));
  let roll = random() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < options.length; i++) {
    roll -= weights[i];
    if (roll <= 0) return options[i];
  }
  return options.at(-1);
}
