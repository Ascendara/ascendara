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
const DIGIT_ONLY = /^\d+$/;

const catalogModels = new WeakMap();
const dailyNoiseCache = new WeakMap();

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

function wordsOf(key) {
  const words = key.split(" ").filter(Boolean);
  return words[0] === "the" ? words.slice(1) : words;
}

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

function toVector(genres, idf, genreIds = null) {
  const vector = new Map();
  let sum = 0;
  for (let i = 0; i < genres.length; i++) {
    const genre = genres[i];
    if (vector.has(genre)) continue;
    const weight = idf.get(genre) ?? 1;
    vector.set(genre, weight);
    sum += weight * weight;
  }
  const norm = Math.sqrt(sum) || 1;
  const count = vector.size;
  const vecKeys = new Array(count);
  const vecWeights = new Float64Array(count);
  const vecIds = genreIds ? new Int32Array(count) : null;
  let idx = 0;
  for (const [genre, weight] of vector) {
    const normalized = weight / norm;
    vector.set(genre, normalized);
    vecKeys[idx] = genre;
    vecWeights[idx] = normalized;
    if (vecIds) vecIds[idx] = genreIds.get(genre) ?? -1;
    idx++;
  }
  return { vector, vecKeys, vecWeights, vecIds };
}

function dot(a, b) {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let sum = 0;
  for (const [key, value] of small) sum += value * (large.get(key) || 0);
  return sum;
}

function dotEntries(a, b) {
  if (a.vecKeys && b.vecKeys) {
    const [small, largeMap] =
      a.vecKeys.length <= b.vecKeys.length ? [a, b.vector] : [b, a.vector];
    const keys = small.vecKeys;
    const weights = small.vecWeights;
    let sum = 0;
    for (let i = 0; i < keys.length; i++) {
      const value = largeMap.get(keys[i]);
      if (value) sum += weights[i] * value;
    }
    return sum;
  }
  return dot(a.vector, b.vector);
}

/** Everything about the catalog that doesn't depend on who is looking. */
export function buildCatalogModel(games = []) {
  if (Array.isArray(games) && catalogModels.has(games)) {
    return catalogModels.get(games);
  }

  const genreCounts = new Map();
  const wordCounts = new Map();
  const entries = [];
  const byKey = new Map();
  const byGameID = new Map();
  const byAppId = new Map();
  const weighted = [];
  let withGenres = 0;

  for (const game of games) {
    const key = tasteKey(game);
    if (!key || byKey.has(key)) continue;
    const words = wordsOf(key);
    const genres = genresOf(game);
    const size = sizeInGB(game.size);
    const entry = {
      key,
      game,
      genres,
      words,
      size,
      logSize: size > 0 ? Math.log2(size) : 0,
      era: eraOf(game.steamAppId),
      popularity: 0,
    };
    entries.push(entry);
    byKey.set(key, entry);
    if (game.gameID) byGameID.set(String(game.gameID), entry);
    if (game.steamAppId) byAppId.set(String(game.steamAppId), entry);
    if (genres.length) {
      withGenres++;
      for (const genre of new Set(genres))
        genreCounts.set(genre, (genreCounts.get(genre) || 0) + 1);
    }
    for (const word of new Set(words))
      wordCounts.set(word, (wordCounts.get(word) || 0) + 1);
    const weight = Number(game.weight);
    if (weight > 0) weighted.push({ entry, weight });
  }

  // Sharing "Racing" says far more than sharing "Indie"
  const idf = new Map();
  const genreIds = new Map();
  let nextGenreId = 0;
  for (const [genre, count] of genreCounts) {
    idf.set(genre, Math.log(1 + entries.length / count));
    genreIds.set(genre, nextGenreId++);
  }
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const { vector, vecKeys, vecWeights, vecIds } = toVector(entry.genres, idf, genreIds);
    entry.vector = vector;
    entry.vecKeys = vecKeys;
    entry.vecWeights = vecWeights;
    entry.vecIds = vecIds;
  }

  weighted.sort((a, b) => a.weight - b.weight);
  for (let i = 0; i < weighted.length; i++) {
    weighted[i].entry.popularity = (i + 1) / weighted.length;
  }

  const model = {
    entries,
    byKey,
    byGameID,
    byAppId,
    idf,
    genreIds,
    wordCounts,
    genres: [...genreCounts].sort((a, b) => b[1] - a[1]).map(([genre]) => genre),
    supported: withGenres >= MIN_GAMES_WITH_GENRES,
  };
  if (Array.isArray(games)) catalogModels.set(games, model);
  return model;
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
    const vec = entry?.genres.length ? entry : toVector(genres, model.idf);
    seeds.push({
      key,
      name: titleOf(item) || titleOf(entry?.game),
      kind,
      strength,
      genres,
      vector: vec.vector,
      vecKeys: vec.vecKeys,
      vecWeights: vec.vecWeights,
      era: entry?.era ?? eraOf(item.steamAppId),
      size: entry?.size || sizeInGB(item.size),
      words: entry?.words || wordsOf(key),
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
    .map(item => {
      const vec = item.vector ? item : toVector(item.genres, model.idf);
      return {
        ...item,
        words: item.words || wordsOf(tasteKey(item)),
        vector: vec.vector,
        vecKeys: vec.vecKeys,
        vecWeights: vec.vecWeights,
      };
    });
  for (const item of dislikes)
    for (const [genre, weight] of item.vector) bump(genre, -weight * 0.4);

  const avoided = new Set(taste.avoidedGenres || []);
  for (const [genre, weight] of genreWeights)
    if (weight <= 0 || avoided.has(genre)) genreWeights.delete(genre);

  const topWeight = Math.max(0, ...genreWeights.values());
  const sum = [...genreWeights.values()].reduce((a, b) => a + b, 0) || 1;
  const norm = Math.sqrt([...genreWeights.values()].reduce((a, b) => a + b * b, 0)) || 1;

  const topSeeds = seeds.slice(0, MAX_SEEDS);
  const maxStrength = topSeeds[0]?.strength || 1;
  const genreIds = model.genreIds;
  const genreCount = genreIds ? genreIds.size : 0;
  const vectorArr = genreCount ? new Float64Array(genreCount) : null;
  const levelsArr = genreCount ? new Float64Array(genreCount) : null;
  if (genreIds) {
    for (const [genre, w] of genreWeights) {
      const id = genreIds.get(genre);
      if (id !== undefined) {
        vectorArr[id] = w / norm;
        levelsArr[id] = w / topWeight;
      }
    }
  }

  const seedsByGenre = new Map();
  for (let i = 0; i < topSeeds.length; i++) {
    const seed = topSeeds[i];
    let dense = null;
    if (genreCount) {
      dense = new Float64Array(genreCount);
      for (const [genre, w] of seed.vector) {
        const id = genreIds.get(genre);
        if (id !== undefined) dense[id] = w;
      }
    }
    const item = {
      seed,
      index: i,
      weight: 0.65 + 0.35 * (seed.strength / maxStrength),
      dense,
      logSize: seed.size > 0 ? Math.log2(seed.size) : 0,
    };
    const keys = seed.vecKeys || [...seed.vector.keys()];
    for (let j = 0; j < keys.length; j++) {
      const genre = keys[j];
      let bucket = seedsByGenre.get(genre);
      if (!bucket) {
        bucket = [];
        seedsByGenre.set(genre, bucket);
      }
      bucket.push(item);
    }
  }

  const dislikesByGenre = new Map();
  for (let i = 0; i < dislikes.length; i++) {
    const item = dislikes[i];
    const entry = { item, index: i };
    const keys = item.vecKeys || [...item.vector.keys()];
    for (let j = 0; j < keys.length; j++) {
      const genre = keys[j];
      let bucket = dislikesByGenre.get(genre);
      if (!bucket) {
        bucket = [];
        dislikesByGenre.set(genre, bucket);
      }
      bucket.push(entry);
    }
  }

  return {
    seeds: topSeeds,
    seedsByGenre,
    seedCount: seeds.length,
    maxStrength,
    genreIds,
    vector: new Map([...genreWeights].map(([genre, w]) => [genre, w / norm])),
    vectorArr,
    topGenres: [...genreWeights]
      .sort((a, b) => b[1] - a[1])
      .map(([genre, weight]) => ({
        genre,
        share: weight / sum,
        level: weight / topWeight,
      })),
    levels: new Map([...genreWeights].map(([genre, w]) => [genre, w / topWeight])),
    levelsArr,
    dislikes,
    dislikesByGenre,
    avoided,
    owned,
    hidden: new Set([
      ...(taste.hidden || []).map(tasteKey),
      ...(taste.dislikes || []).map(tasteKey),
    ]),
    empty: genreWeights.size === 0,
  };
}

// "Dark Souls" and "Dark Souls II": the titles start with the same uncommon words.
// Callers pass word arrays with any leading "the" already stripped.
function sameSeries(a, b, wordCounts) {
  if (!a.length || !b.length || a[0] !== b[0]) return false;
  const limit = a.length < b.length ? a.length : b.length;
  let sharedLen = 1;
  while (sharedLen < limit && a[sharedLen] === b[sharedLen]) sharedLen++;
  while (
    sharedLen > 0 &&
    (FILLER_WORDS.has(a[sharedLen - 1]) || DIGIT_ONLY.test(a[sharedLen - 1]))
  ) {
    sharedLen--;
  }
  if (sharedLen === 0) return false;
  let rarest = Infinity;
  for (let i = 0; i < sharedLen; i++) {
    const word = a[i];
    if (!FILLER_WORDS.has(word)) {
      const count = wordCounts.get(word) || 1;
      if (count < rarest) rarest = count;
    }
  }
  return sharedLen > 1 ? rarest <= 30 : a[0].length >= 5 && rarest <= 8;
}

/** How alike two games are: 0 to 1, and a little over 1 within a series. */
export function similarity(model, a, b) {
  const genres = dotEntries(a, b);
  if (genres === 0) return 0;
  const era = a.era && b.era ? 1 - Math.min(1, Math.abs(a.era - b.era) / 8) : 0.5;
  const size =
    a.size && b.size ? 1 - Math.min(1, Math.abs(Math.log2(a.size / b.size)) / 5) : 0.5;
  const series = sameSeries(a.words, b.words, model.wordCounts) ? 0.3 : 0;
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

function explain(entry, facts, profile, adventure, anchor) {
  const shared = seed => entry.genres.filter(genre => seed.genres.includes(genre));
  if (anchor) return { type: "similar", games: [anchor.name], genres: shared(anchor) };

  const known = entry.genres
    .filter(genre => (profile.levels.get(genre) || 0) >= 0.25)
    .sort((a, b) => profile.levels.get(b) - profile.levels.get(a));
  // The most telling new genre first, so "Survival" is named before "Indie"
  const fresh = entry.genres
    .filter(genre => (profile.levels.get(genre) || 0) < 0.25)
    .sort((a, b) => entry.vector.get(b) - entry.vector.get(a));

  if (adventure >= 0.4 && fresh.length && facts.novelty >= 0.4) {
    return { type: "wildcard", games: [], genres: [fresh[0], ...known.slice(0, 1)] };
  }
  if (facts.firstSeed && facts.firstScore >= 0.7) {
    const games = [facts.firstSeed.name];
    if (
      facts.secondSeed &&
      facts.secondScore >= 0.7 &&
      facts.secondSeed.kind === facts.firstSeed.kind &&
      facts.secondScore >= facts.firstScore - 0.1
    )
      games.push(facts.secondSeed.name);
    return { type: facts.firstSeed.kind, games, genres: shared(facts.firstSeed) };
  }
  if (known.length) return { type: "genres", games: [], genres: known.slice(0, 2) };
  return { type: "explore", games: [], genres: entry.genres.slice(0, 2) };
}

function seriesBucket(words) {
  let first = null;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (FILLER_WORDS.has(word)) continue;
    if (first === null) first = word;
    else return `${first} ${word}`;
  }
  return first || "";
}

// Tail items past DIVERSIFY_DEPTH defer explain() until their reason is read,
// so 30k-game rankings skip ~99% of reason allocations while staying seamless if
// a user scrolls past 240 or spotlight inspects a popular tail pick.
// Note: `reason` lives on the prototype until read or assigned, so `{ ...item, reason }`
// overrides do not trigger explain() prematurely.
class DeferredRecommendation {
  #entry;
  #facts;
  #context;

  constructor(entry, facts, score, context) {
    this.key = entry.key;
    this.game = entry.game;
    this.score = score;
    this.novelty = facts.novelty;
    this.#entry = entry;
    this.#facts = facts;
    this.#context = context;
  }

  get reason() {
    const value = explain(
      this.#entry,
      this.#facts,
      this.#context.profile,
      this.#context.adventure,
      this.#context.anchor
    );
    this.reason = value;
    return value;
  }

  set reason(value) {
    Object.defineProperty(this, "reason", {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
    this.#entry = null;
    this.#facts = null;
    this.#context = null;
  }

  toJSON() {
    return {
      key: this.key,
      game: this.game,
      score: this.score,
      novelty: this.novelty,
      reason: this.reason,
    };
  }
}

// Keeps one genre mix, one series or one favourite game from filling the page
function diversify(pool) {
  const mixes = new Map();
  const sources = new Map();
  const series = new Map();
  const result = new Array(pool.length);
  let out = 0;
  while (pool.length) {
    let best = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      const candidate = pool[i];
      const score =
        candidate.score -
        0.035 * (mixes.get(candidate.mix) || 0) -
        (candidate.isNewSource ? 0.07 : 0.025) * (sources.get(candidate.source) || 0) -
        0.12 * (series.get(candidate.series) || 0);
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    const [item] = pool.splice(best, 1);
    mixes.set(item.mix, (mixes.get(item.mix) || 0) + 1);
    series.set(item.series, (series.get(item.series) || 0) + 1);
    if (item.source) sources.set(item.source, (sources.get(item.source) || 0) + 1);
    result[out++] = {
      key: item.key,
      game: item.game,
      score: item.score,
      novelty: item.novelty,
      reason: item.reason,
    };
  }
  return result;
}

// What compare() found per profile. Moods and the adventure setting only weigh these
// differently, so changing one doesn't compare every game with every other again.
const comparisons = new WeakMap();

function seedEntrySimilarity(model, item, entry, useDense) {
  const { seed } = item;
  if (!useDense || !item.dense) return similarity(model, seed, entry);
  const entryIds = entry.vecIds;
  const entryWeights = entry.vecWeights;
  const seedDense = item.dense;
  let genres = 0;
  for (let k = 0; k < entryIds.length; k++) {
    const id = entryIds[k];
    if (id >= 0) genres += entryWeights[k] * seedDense[id];
  }
  if (genres === 0) return 0;
  const era =
    seed.era && entry.era ? 1 - Math.min(1, Math.abs(seed.era - entry.era) / 8) : 0.5;
  const size =
    seed.size && entry.size
      ? 1 - Math.min(1, Math.abs(item.logSize - entry.logSize) / 5)
      : 0.5;
  const series = sameSeries(seed.words, entry.words, model.wordCounts) ? 0.3 : 0;
  return genres * (0.8 + 0.1 * era + 0.1 * size) + series;
}

// How a game relates to the profile, or to the anchor when there is one
function compare(model, profile, entry, anchor) {
  const entryGenres = entry.vecKeys || [...entry.vector.keys()];
  const entryWeights = entry.vecWeights;
  const entryIds = entry.vecIds;
  const useDense = Boolean(
    entryIds && entryWeights && profile.vectorArr && profile.genreIds === model.genreIds
  );

  let overall = 0;
  let known = 0;
  let mass = 0;
  if (useDense) {
    const vArr = profile.vectorArr;
    const lArr = profile.levelsArr;
    for (let i = 0; i < entryIds.length; i++) {
      const id = entryIds[i];
      const weight = entryWeights[i];
      if (!anchor && id >= 0) overall += weight * vArr[id];
      mass += weight;
      const level = id >= 0 ? lArr[id] : 0;
      if (level > 0) known += weight * (level >= 0.35 ? 1 : level / 0.35);
    }
  } else {
    for (const [genre, weight] of entry.vector) {
      if (!anchor) {
        const pv = profile.vector.get(genre);
        if (pv) overall += weight * pv;
      }
      mass += weight;
      const level = profile.levels.get(genre) || 0;
      if (level > 0) known += weight * (level >= 0.35 ? 1 : level / 0.35);
    }
  }
  const novelty = profile.empty ? 0 : 1 - known / (mass || 1);

  let match;
  let firstSeed = null;
  let firstScore = 0;
  let secondSeed = null;
  let secondScore = 0;

  if (anchor) {
    match = similarity(model, anchor, entry);
  } else {
    let nearest = 0;
    let firstWeighted = -1;
    let firstIndex = Infinity;
    let secondWeighted = -1;
    let secondIndex = Infinity;

    if (profile.seedsByGenre) {
      const multiGenre = entryGenres.length > 1;
      let seenLo = 0;
      let seenHi = 0;
      let seenOverflow = null;
      for (let g = 0; g < entryGenres.length; g++) {
        const bucket = profile.seedsByGenre.get(entryGenres[g]);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const item = bucket[i];
          const { seed, index } = item;
          if (multiGenre) {
            if (index < 30) {
              const bit = 1 << index;
              if (seenLo & bit) continue;
              seenLo |= bit;
            } else if (index < 60) {
              const bit = 1 << (index - 30);
              if (seenHi & bit) continue;
              seenHi |= bit;
            } else {
              if (!seenOverflow) seenOverflow = new Set();
              if (seenOverflow.has(index)) continue;
              seenOverflow.add(index);
            }
          }
          if (seed.key === entry.key) continue;
          const score = seedEntrySimilarity(model, item, entry, useDense);
          const weighted = score * item.weight;
          if (weighted > nearest) nearest = weighted;
          if (
            weighted > firstWeighted ||
            (weighted === firstWeighted && index < firstIndex)
          ) {
            secondSeed = firstSeed;
            secondScore = firstScore;
            secondWeighted = firstWeighted;
            secondIndex = firstIndex;
            firstSeed = seed;
            firstScore = score;
            firstWeighted = weighted;
            firstIndex = index;
          } else if (
            weighted > secondWeighted ||
            (weighted === secondWeighted && index < secondIndex)
          ) {
            secondSeed = seed;
            secondScore = score;
            secondWeighted = weighted;
            secondIndex = index;
          }
        }
      }
    } else {
      for (let i = 0; i < profile.seeds.length; i++) {
        const seed = profile.seeds[i];
        if (seed.key === entry.key) continue;
        const score = similarity(model, seed, entry);
        const weighted = score * (0.65 + 0.35 * (seed.strength / profile.maxStrength));
        if (weighted > nearest) nearest = weighted;
        if (weighted > firstWeighted || (weighted === firstWeighted && i < firstIndex)) {
          secondSeed = firstSeed;
          secondScore = firstScore;
          secondWeighted = firstWeighted;
          secondIndex = firstIndex;
          firstSeed = seed;
          firstScore = score;
          firstWeighted = weighted;
          firstIndex = i;
        } else if (
          weighted > secondWeighted ||
          (weighted === secondWeighted && i < secondIndex)
        ) {
          secondSeed = seed;
          secondScore = score;
          secondWeighted = weighted;
          secondIndex = i;
        }
      }
    }
    match = profile.seeds.length ? 0.5 * overall + 0.5 * nearest : overall;
  }

  let penalty = 0;
  if (profile.dislikes.length) {
    if (profile.dislikesByGenre) {
      let seenDislikesLo = 0;
      let seenDislikesOverflow = null;
      for (let g = 0; g < entryGenres.length; g++) {
        const bucket = profile.dislikesByGenre.get(entryGenres[g]);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const { item, index } = bucket[i];
          if (entryGenres.length > 1) {
            if (index < 30) {
              const bit = 1 << index;
              if (seenDislikesLo & bit) continue;
              seenDislikesLo |= bit;
            } else {
              if (!seenDislikesOverflow) seenDislikesOverflow = new Set();
              if (seenDislikesOverflow.has(index)) continue;
              seenDislikesOverflow.add(index);
            }
          }
          const diff = similarity(model, item, entry) - 0.5;
          if (diff > penalty) penalty = diff;
        }
      }
    } else {
      for (let i = 0; i < profile.dislikes.length; i++) {
        const diff = similarity(model, profile.dislikes[i], entry) - 0.5;
        if (diff > penalty) penalty = diff;
      }
    }
  }
  return { match, firstSeed, firstScore, secondSeed, secondScore, novelty, penalty };
}

/**
 * Rank the catalog for a profile.
 * @param {object} options
 * @param {number} options.adventure 0 stays close to the profile, 1 leaves it
 * @param {string|null} options.mood key of MOODS
 * @param {string[]} options.genres show only games with one of these
 * @param {object|null} options.similarTo rank by likeness to this game instead
 * @param {(game: object) => boolean} options.allow e.g. the mature content filter
 * @returns {{ key: string, game: object, score: number, novelty: number, reason: object }[]}
 * Items past `DIVERSIFY_DEPTH` compute `reason` lazily on first read or JSON serialization;
 * callers spreading a tail item should read or override `reason`.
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
    else if (own.length) {
      const anchorKey = tasteKey(similarTo);
      const vec = toVector(own, model.idf);
      anchor = {
        key: anchorKey,
        name: titleOf(similarTo),
        genres: own,
        words: wordsOf(anchorKey),
        vector: vec.vector,
        vecKeys: vec.vecKeys,
        vecWeights: vec.vecWeights,
        size: sizeInGB(similarTo.size),
        era: eraOf(similarTo.steamAppId),
      };
    }
  }

  const wantsVr =
    wanted.has(VR) || profile.levels.has(VR) || Boolean(anchor?.genres.includes(VR));

  let cache = comparisons.get(profile);
  if (!cache) {
    cache = { model, byIndex: new Array(model.entries.length), byEntry: null };
    comparisons.set(profile, cache);
  }
  const useIndexCache = cache.model === model;
  if (!useIndexCache && !cache.byEntry) cache.byEntry = new Map();

  let noiseCache = dailyNoiseCache.get(model);
  if (!noiseCache || noiseCache.day !== day) {
    const values = new Float64Array(model.entries.length);
    for (let i = 0; i < model.entries.length; i++) {
      values[i] = dailyNoise(model.entries[i].key, day);
    }
    noiseCache = { day, values };
    dailyNoiseCache.set(model, noiseCache);
  }
  const noiseValues = noiseCache.values;

  const hasAvoided = profile.avoided.size > 0;
  const hasWanted = wanted.size > 0;
  const popularityWeight = mood === "gems" ? 0 : 0.15;
  const noiseScale = 0.04 + 0.08 * adventure;
  const oneMinusAdventure = 1 - adventure;

  const ranked = [];
  for (let i = 0; i < model.entries.length; i++) {
    const entry = model.entries[i];
    if (!entry.genres.length) continue;
    if (profile.owned.has(entry.key) || profile.hidden.has(entry.key)) continue;
    if (anchor?.key === entry.key || !allow(entry.game)) continue;
    // Naming a genre in the filters is a clearer wish than having avoided it before
    if (
      hasAvoided &&
      entry.genres.some(genre => profile.avoided.has(genre) && !wanted.has(genre))
    )
      continue;
    if (hasWanted && !entry.genres.some(genre => wanted.has(genre))) continue;
    if (moodTest && !moodTest(entry, now)) continue;
    // Needs a headset, so only for people who show signs of owning one
    if (!wantsVr && entry.genres.includes(VR)) continue;

    let facts;
    if (anchor) {
      facts = compare(model, profile, entry, anchor);
    } else if (useIndexCache) {
      facts = cache.byIndex[i];
      if (!facts) {
        facts = compare(model, profile, entry, null);
        cache.byIndex[i] = facts;
      }
    } else {
      facts = cache.byEntry.get(entry);
      if (!facts) {
        facts = compare(model, profile, entry, null);
        cache.byEntry.set(entry, facts);
      }
    }
    const { match, novelty, penalty } = facts;
    if (anchor && match < 0.3) continue;

    // A wildcard is one step away: something familiar next to something new
    const adjacent =
      0.6 * novelty * Math.min(1, match / 0.25) +
      0.4 * (1 - Math.min(1, Math.abs(match - 0.45) / 0.45));
    let score = oneMinusAdventure * match + adventure * adjacent;

    score -= penalty * 0.7;
    score += popularityWeight * entry.popularity;
    score += noiseValues[i] * noiseScale;

    ranked.push({ entry, facts, score });
  }
  ranked.sort((a, b) => b.score - a.score || a.entry.key.localeCompare(b.entry.key));

  const headCount = Math.min(DIVERSIFY_DEPTH, ranked.length);
  const headPool = new Array(headCount);
  for (let i = 0; i < headCount; i++) {
    const { entry, facts, score } = ranked[i];
    const reason = explain(entry, facts, profile, adventure, anchor);
    const source = anchor
      ? null
      : reason.type === "wildcard"
        ? `new:${reason.genres[0]}`
        : reason.games[0];
    headPool[i] = {
      key: entry.key,
      game: entry.game,
      score,
      novelty: facts.novelty,
      mix: [...entry.genres].sort().join("|"),
      series: seriesBucket(entry.words),
      source,
      isNewSource: Boolean(source?.startsWith("new:")),
      reason,
    };
  }

  const head = diversify(headPool);
  if (ranked.length <= DIVERSIFY_DEPTH) return head;

  const context = { profile, adventure, anchor };
  const result = new Array(ranked.length);
  for (let i = 0; i < head.length; i++) result[i] = head[i];
  for (let i = DIVERSIFY_DEPTH; i < ranked.length; i++) {
    const { entry, facts, score } = ranked[i];
    result[i] = new DeferredRecommendation(entry, facts, score, context);
  }
  return result;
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
