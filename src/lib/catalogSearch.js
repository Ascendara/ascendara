// Search, filters and sorting for the catalog grid.

export const MAX_SIZE_GB = 200;

const fuzzyMatchCache = new Map();
const FUZZY_CACHE_LIMIT = 20000;

// Every query word has to appear in the title, allowing for a missed letter or two
function wordsMatch(text, query) {
  const words = text.split(/\s+/);
  return query
    .split(/\s+/)
    .filter(Boolean)
    .every(queryWord => {
      if (/\d/.test(queryWord)) return text.includes(queryWord);
      return words.some(word => {
        if (word.includes(queryWord)) return true;
        if (/\d/.test(word)) return false;
        let matches = 0;
        let lastIndex = -1;
        for (const char of queryWord) {
          const index = word.indexOf(char, lastIndex + 1);
          if (index > lastIndex) {
            matches++;
            lastIndex = index;
          }
        }
        return matches >= queryWord.length * 0.8;
      });
    });
}

export function fuzzyMatch(text, query) {
  if (!text || !query) return false;
  text = text.toLowerCase();
  query = query.toLowerCase().trim();
  if (text.includes(query)) return true;
  const key = `${query}\n${text}`;
  if (!fuzzyMatchCache.has(key)) {
    if (fuzzyMatchCache.size >= FUZZY_CACHE_LIMIT) fuzzyMatchCache.clear();
    fuzzyMatchCache.set(key, wordsMatch(text, query));
  }
  return fuzzyMatchCache.get(key);
}

export function parseSizeToGB(size) {
  const match = String(size || "").match(/([\d.]+)\s*(GB|MB|TB)/i);
  if (!match) return 0;
  const value = parseFloat(match[1]);
  const unit = match[2].toUpperCase();
  return unit === "TB" ? value * 1024 : unit === "MB" ? value / 1024 : value;
}

const byDate = (a, b) => {
  if (!a.latest_update && !b.latest_update) return 0;
  if (!a.latest_update) return 1;
  if (!b.latest_update) return -1;
  return new Date(b.latest_update) - new Date(a.latest_update);
};

const SORTS = {
  // Combined catalogs show the user's preferred sources first
  weight: (a, b) =>
    (a.sourceRank ?? 0) - (b.sourceRank ?? 0) || (b.weight || 0) - (a.weight || 0),
  "weight-asc": (a, b) => (a.weight || 0) - (b.weight || 0),
  "latest_update-desc": byDate,
  name: (a, b) => a.game.localeCompare(b.game),
  "name-desc": (a, b) => b.game.localeCompare(a.game),
};
export const SORT_KEYS = Object.keys(SORTS);

/** The catalog narrowed to a query and filters, sorted unless `sort` is null. */
export function filterCatalog(
  games,
  { query = "", categories = [], dlc, online, maxSize = MAX_SIZE_GB, sort }
) {
  const text = query.trim().toLowerCase();
  const wanted = new Set(categories);
  const found = (games || []).filter(game => {
    if (wanted.size && !game.category?.some(category => wanted.has(category)))
      return false;
    if ((dlc || online) && !((dlc && game.dlc) || (online && game.online))) return false;
    if (maxSize < MAX_SIZE_GB && parseSizeToGB(game.size) > maxSize) return false;
    return !text || fuzzyMatch(`${game.game} ${game.desc || ""}`, text);
  });
  return SORTS[sort] ? found.sort(SORTS[sort]) : found;
}
