// Search, filters and sorting for the catalog grid.

export const MAX_SIZE_GB = 200;

const DIGIT_RE = /\d/;
const SIZE_RE = /([\d.]+)\s*(GB|MB|TB)/i;
const nameCollator = new Intl.Collator();
const preparedCatalogs = new WeakMap();

function alphaMask(str) {
  let mask = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i) - 97;
    if (code >= 0 && code < 26) mask |= 1 << code;
  }
  return mask;
}

function exceedsMaxMisses(missingMask, maxMisses) {
  if (missingMask === 0) return false;
  if (maxMisses === 0) return true;
  if (maxMisses === 1) return (missingMask & (missingMask - 1)) !== 0;
  let misses = 0;
  let bits = missingMask;
  while (bits) {
    bits &= bits - 1;
    if (++misses > maxMisses) return true;
  }
  return false;
}

function subsequenceMatches(word, queryWord, minMatches) {
  const wordLen = word.length;
  if (wordLen < minMatches) return false;
  let matches = 0;
  let lastIndex = -1;
  const queryLen = queryWord.length;
  for (let i = 0; i < queryLen; i++) {
    const ch = queryWord.charCodeAt(i);
    let found = -1;
    for (let j = lastIndex + 1; j < wordLen; j++) {
      if (word.charCodeAt(j) === ch) {
        found = j;
        break;
      }
    }
    if (found > lastIndex) {
      matches++;
      lastIndex = found;
      if (matches >= minMatches) return true;
    } else if (matches + (queryLen - i - 1) < minMatches) {
      return false;
    }
  }
  return matches >= minMatches;
}

function splitQueryWords(lowerQuery) {
  const parts = lowerQuery.split(/\s+/);
  const queryWords = [];
  for (let i = 0; i < parts.length; i++) {
    const word = parts[i];
    if (!word) continue;
    const minMatches = Math.ceil(word.length * 0.8);
    queryWords.push({
      word,
      hasDigit: DIGIT_RE.test(word),
      minMatches,
      maxMisses: word.length - minMatches,
      mask: alphaMask(word),
    });
  }
  return queryWords;
}

function extractAlphaWords(text, seen = null) {
  const raw = text ? text.split(/\s+/) : [];
  const words = [];
  const masks = [];
  for (let i = 0; i < raw.length; i++) {
    const word = raw[i];
    if (!word || DIGIT_RE.test(word)) continue;
    if (seen) {
      if (seen.has(word)) continue;
      seen.add(word);
    }
    words.push(word);
    masks.push(alphaMask(word));
  }
  return { words, masks: Int32Array.from(masks) };
}

function getDescWords(entry) {
  if (entry.descWords !== null) return entry;
  if (entry.descOffset < 0) {
    entry.descWords = EMPTY_WORDS;
    entry.descWordMasks = EMPTY_MASKS;
    return entry;
  }
  const seen = new Set(entry.titleWords);
  const { words, masks } = extractAlphaWords(
    entry.lowerSearch.slice(entry.descOffset),
    seen
  );
  entry.descWords = words;
  entry.descWordMasks = masks;
  return entry;
}

const EMPTY_WORDS = [];
const EMPTY_MASKS = new Int32Array(0);

function matchesWordList(words, wordMasks, queryWord, minMatches, maxMisses, mask) {
  for (let j = 0; j < words.length; j++) {
    const word = words[j];
    if (word.length < minMatches) continue;
    if (exceedsMaxMisses(mask & ~wordMasks[j], maxMisses)) continue;
    if (subsequenceMatches(word, queryWord, minMatches)) return true;
  }
  return false;
}

function matchesEntryQuery(entry, queryWords) {
  const count = queryWords.length;
  const { lowerSearch, titleWords, titleWordMasks } = entry;
  for (let i = 0; i < count; i++) {
    const { word: queryWord, hasDigit, minMatches, maxMisses, mask } = queryWords[i];
    if (count > 1 && lowerSearch.includes(queryWord)) continue;
    if (hasDigit) return false;
    if (
      matchesWordList(titleWords, titleWordMasks, queryWord, minMatches, maxMisses, mask)
    ) {
      continue;
    }
    if (entry.descWords === null) getDescWords(entry);
    if (
      !matchesWordList(
        entry.descWords,
        entry.descWordMasks,
        queryWord,
        minMatches,
        maxMisses,
        mask
      )
    ) {
      return false;
    }
  }
  return true;
}

// Every query word has to appear in the text, allowing for a missed letter or two
export function fuzzyMatch(text, query) {
  if (!text || !query) return false;
  const lowerText = String(text).toLowerCase();
  const lowerQuery = String(query).toLowerCase().trim();
  if (!lowerQuery || lowerText.includes(lowerQuery)) return true;

  const queryWords = splitQueryWords(lowerQuery);
  let alpha = null;
  for (let i = 0; i < queryWords.length; i++) {
    const { word: queryWord, hasDigit, minMatches, maxMisses, mask } = queryWords[i];
    if (queryWords.length > 1 && lowerText.includes(queryWord)) continue;
    if (hasDigit) return false;
    if (!alpha) alpha = extractAlphaWords(lowerText);
    if (
      !matchesWordList(alpha.words, alpha.masks, queryWord, minMatches, maxMisses, mask)
    ) {
      return false;
    }
  }
  return true;
}

export function parseSizeToGB(size) {
  const match = String(size || "").match(SIZE_RE);
  if (!match) return 0;
  const value = parseFloat(match[1]);
  if (!Number.isFinite(value)) return 0;
  const unit = match[2].toUpperCase();
  return unit === "TB" ? value * 1024 : unit === "MB" ? value / 1024 : value;
}

function parseUpdateTs(value) {
  if (!value) return -Infinity;
  const ts = typeof value === "number" ? value : new Date(value).getTime();
  return Number.isFinite(ts) ? ts : -Infinity;
}

function prepareCatalog(games) {
  const cached = preparedCatalogs.get(games);
  if (cached) return cached;

  const entries = new Array(games.length);
  for (let i = 0; i < games.length; i++) {
    const game = games[i];
    const title = String(game?.game ?? "");
    const lowerTitle = title.toLowerCase();
    const lowerDesc = game?.desc ? String(game.desc).toLowerCase() : "";
    const lowerSearch = lowerDesc ? `${lowerTitle} ${lowerDesc}` : lowerTitle;
    const { words: titleWords, masks: titleWordMasks } = extractAlphaWords(lowerTitle);
    // Description words are split lazily on the first fuzzy fallback so browse/sort
    // never pays for description tokenization while preserving exact fuzzyMatch parity.
    entries[i] = {
      game,
      title,
      lowerSearch,
      descOffset: lowerDesc ? lowerTitle.length + 1 : -1,
      titleWords,
      titleWordMasks,
      descWords: lowerDesc ? null : EMPTY_WORDS,
      descWordMasks: lowerDesc ? null : EMPTY_MASKS,
      sizeGB: parseSizeToGB(game?.size),
      updateTs: parseUpdateTs(game?.latest_update),
      weight: Number(game?.weight) || 0,
      sourceRank: game?.sourceRank ?? 0,
      nameRank: 0,
    };
  }
  const catalogData = { entries, hasNameRanks: false };
  preparedCatalogs.set(games, catalogData);
  return catalogData;
}

function ensureNameRanks(catalogData) {
  if (catalogData.hasNameRanks) return;
  const sorted = catalogData.entries
    .slice()
    .sort((a, b) => nameCollator.compare(a.title, b.title));
  let rank = 0;
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && nameCollator.compare(sorted[i - 1].title, sorted[i].title) !== 0) {
      rank++;
    }
    sorted[i].nameRank = rank;
  }
  catalogData.hasNameRanks = true;
}

const byDate = (a, b) => (a.updateTs === b.updateTs ? 0 : b.updateTs - a.updateTs);

const SORTS = {
  // Combined catalogs show the user's preferred sources first
  weight: (a, b) => a.sourceRank - b.sourceRank || b.weight - a.weight,
  "weight-asc": (a, b) => a.weight - b.weight,
  "latest_update-desc": byDate,
  name: (a, b) => a.nameRank - b.nameRank,
  "name-desc": (a, b) => b.nameRank - a.nameRank,
};
export const SORT_KEYS = Object.keys(SORTS);

/** The catalog narrowed to a query and filters, sorted unless `sort` is null. */
export function filterCatalog(
  games,
  { query = "", categories = [], dlc, online, maxSize = MAX_SIZE_GB, sort } = {}
) {
  if (!Array.isArray(games) || !games.length) return [];

  const catalogData = prepareCatalog(games);
  const { entries } = catalogData;
  const text = String(query || "")
    .trim()
    .toLowerCase();
  const queryWords = text ? splitQueryWords(text) : null;
  const wanted = categories?.length ? new Set(categories) : null;
  const checkSize = maxSize < MAX_SIZE_GB;
  const checkDlcOrOnline = Boolean(dlc || online);
  const comparator =
    sort && Object.prototype.hasOwnProperty.call(SORTS, sort) ? SORTS[sort] : null;
  if (sort === "name" || sort === "name-desc") ensureNameRanks(catalogData);

  const matched = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const { game } = entry;
    if (wanted) {
      const cats = game?.category;
      if (!cats || !cats.length) continue;
      let hasCategory = false;
      for (let j = 0; j < cats.length; j++) {
        if (wanted.has(cats[j])) {
          hasCategory = true;
          break;
        }
      }
      if (!hasCategory) continue;
    }
    if (checkDlcOrOnline && !((dlc && game?.dlc) || (online && game?.online))) continue;
    if (checkSize && entry.sizeGB > maxSize) continue;
    if (
      text &&
      !entry.lowerSearch.includes(text) &&
      !matchesEntryQuery(entry, queryWords)
    ) {
      continue;
    }
    matched.push(comparator ? entry : game);
  }

  if (!comparator) return matched;
  matched.sort(comparator);
  const result = new Array(matched.length);
  for (let i = 0; i < matched.length; i++) result[i] = matched[i].game;
  return result;
}
