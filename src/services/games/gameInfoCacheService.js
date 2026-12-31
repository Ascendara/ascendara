/**
 * Game APIs Cache Service
 * Handles caching of game data from multiple APIs to reduce API calls
 */

// Constants
const CACHE_EXPIRY = 7 * 24 * 60 * 60 * 1000; // 7 days in milliseconds
const NEGATIVE_CACHE_EXPIRY = 24 * 60 * 60 * 1000; // 24 hours for confirmed misses

// Cache prefixes for different APIs
const CACHE_PREFIXES = {
  STEAM: "steam_cache_",
  HLTB: "hltb_cache_",
  LAUNCHBOX: "launchbox_cache_",
  DEFAULT: "game_cache_",
};

// In-memory L1 cache to avoid repeated synchronous localStorage reads + JSON.parse
const memoryCache = new Map();

const removeKey = key => {
  memoryCache.delete(key);
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
};

const readEntry = cacheKey => {
  if (memoryCache.has(cacheKey)) {
    return memoryCache.get(cacheKey);
  }

  const cachedData = localStorage.getItem(cacheKey);
  if (!cachedData) {
    return null;
  }

  try {
    const parsed = JSON.parse(cachedData);
    if (!parsed || typeof parsed !== "object") {
      removeKey(cacheKey);
      return null;
    }

    memoryCache.set(cacheKey, parsed);
    return parsed;
  } catch {
    removeKey(cacheKey);
    return null;
  }
};

/**
 * Look up a cached API result, distinguishing uncached (`undefined`) from a
 * cached negative miss (`null`) and a cached positive hit (object).
 * @param {string} gameName - Name of the game
 * @param {string} apiType - API type ("steam", "hltb", "launchbox")
 * @param {string} [lang] - Language the data must be in; other languages miss
 * @returns {Object|null|undefined} Cached game data, null for cached miss, or undefined
 */
const getCachedLookup = (gameName, apiType = "steam", lang) => {
  try {
    const normalized = normalizeGameName(gameName);
    if (!normalized) return undefined;

    const prefix = getCachePrefix(apiType);
    const cacheKey = `${prefix}${normalized}`;
    const entry = readEntry(cacheKey);
    if (!entry) return undefined;

    const { data, miss, timestamp, lang: cachedLang } = entry;

    // Entries from before languages were tracked were fetched in English
    if (lang && (cachedLang || "en") !== lang) {
      return undefined;
    }

    const ttl = miss ? NEGATIVE_CACHE_EXPIRY : CACHE_EXPIRY;
    if (!Number.isFinite(timestamp) || Date.now() - timestamp > ttl) {
      removeKey(cacheKey);
      return undefined;
    }

    if (!miss && !data) {
      removeKey(cacheKey);
      return undefined;
    }

    return miss ? null : data;
  } catch (error) {
    console.error(`Error retrieving cached ${apiType} game data:`, error);
    return undefined;
  }
};

/**
 * Get cached game data from a specific API
 * @param {string} gameName - Name of the game
 * @param {string} apiType - API type ("steam")
 * @param {string} [lang] - Language the data must be in; other languages miss
 * @returns {Object|null} Cached game data or null if not found/expired
 */
const getCachedGame = (gameName, apiType = "steam", lang) => {
  const result = getCachedLookup(gameName, apiType, lang);
  return result ?? null;
};

/**
 * Detect a localStorage quota-exceeded error across browsers.
 */
const isQuotaExceededError = error => {
  if (!error) return false;
  return (
    error.name === "QuotaExceededError" ||
    error.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    error.code === 22 ||
    error.code === 1014
  );
};

/**
 * Free up localStorage space by evicting cache entries.
 * @param {number} targetBytes - Approximate amount of space we want to free.
 * @returns {number} Number of entries removed.
 */
const evictForSpace = (targetBytes = 512 * 1024) => {
  let removed = 0;
  let freed = 0;

  // Pass 1: drop expired API caches
  try {
    const expiredKeys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!isGameApiCacheKey(key)) continue;
      try {
        const raw = localStorage.getItem(key);
        const { timestamp, miss } = JSON.parse(raw);
        const ttl = miss ? NEGATIVE_CACHE_EXPIRY : CACHE_EXPIRY;
        if (!Number.isFinite(timestamp) || Date.now() - timestamp > ttl) {
          expiredKeys.push({ key, size: raw ? raw.length : 0 });
        }
      } catch (e) {
        // Corrupted entry – evict
        expiredKeys.push({ key, size: 0 });
      }
    }
    expiredKeys.forEach(({ key, size }) => {
      removeKey(key);
      removed++;
      freed += size;
    });
  } catch (e) {
    console.warn("evictForSpace: error scanning expired entries", e);
  }

  if (freed >= targetBytes) return removed;

  // Pass 2: evict oldest API cache entries
  try {
    const entries = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!isGameApiCacheKey(key)) continue;
      try {
        const raw = localStorage.getItem(key);
        const { timestamp } = JSON.parse(raw);
        entries.push({ key, timestamp: timestamp || 0, size: raw ? raw.length : 0 });
      } catch {
        entries.push({ key, timestamp: 0, size: 0 });
      }
    }
    entries.sort((a, b) => a.timestamp - b.timestamp);
    for (const { key, size } of entries) {
      if (freed >= targetBytes) break;
      removeKey(key);
      removed++;
      freed += size;
    }
  } catch (e) {
    console.warn("evictForSpace: error evicting oldest API entries", e);
  }

  if (freed >= targetBytes) return removed;

  // Pass 3: drop cached cover images (re-fetchable, often the biggest offenders)
  try {
    const imagePrefixes = ["game-cover-", "play-later-image-", "cloud-game-image-"];
    const imageKeys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;
      if (imagePrefixes.some(p => key.startsWith(p))) {
        const raw = localStorage.getItem(key);
        imageKeys.push({ key, size: raw ? raw.length : 0 });
      }
    }
    // Largest first – frees space fastest
    imageKeys.sort((a, b) => b.size - a.size);
    for (const { key, size } of imageKeys) {
      if (freed >= targetBytes) break;
      localStorage.removeItem(key);
      removed++;
      freed += size;
    }
  } catch (e) {
    console.warn("evictForSpace: error evicting cover images", e);
  }

  return removed;
};

/**
 * Cache game data from a specific API
 * @param {string} gameName - Name of the game
 * @param {Object} gameData - Game data to cache
 * @param {string} apiType - API type ("steam")
 * @param {string} [lang] - Language the data was fetched in
 */
const cacheGame = (gameName, gameData, apiType = "steam", lang) => {
  try {
    if (!gameData) return;

    // Get the appropriate cache prefix
    const prefix = getCachePrefix(apiType);

    // Normalize game name for consistent cache keys
    const normalized = normalizeGameName(gameName);
    if (!normalized) return;
    const cacheKey = `${prefix}${normalized}`;

    // Create cache object with timestamp
    const cacheObject = {
      data: gameData,
      timestamp: Date.now(),
      lang,
    };

    const serialized = JSON.stringify(cacheObject);

    try {
      localStorage.setItem(cacheKey, serialized);
    } catch (error) {
      if (isQuotaExceededError(error)) {
        // Free space and retry once
        const evicted = evictForSpace(Math.max(serialized.length * 2, 512 * 1024));
        console.warn(
          `[gameInfoCache] Quota exceeded; evicted ${evicted} entries and retrying`
        );
        try {
          localStorage.setItem(cacheKey, serialized);
        } catch (retryError) {
          // Give up silently – caching is best-effort
          console.warn(
            `[gameInfoCache] Still over quota after eviction; skipping cache for ${gameName}`
          );
        }
      } else {
        throw error;
      }
    }

    // Set L1 after persistence/eviction so evictForSpace cannot drop the fresh entry
    memoryCache.set(cacheKey, cacheObject);
  } catch (error) {
    console.error(`Error caching ${apiType} game data:`, error);
  }
};

/**
 * Cache a confirmed negative lookup ("not found") so repeated visits don't
 * re-run multi-request searches. Never call this for transient network errors.
 * @param {string} gameName - Name of the game
 * @param {string} apiType - API type ("steam", "launchbox")
 * @param {string} [lang] - Language the lookup used
 */
const cacheMiss = (gameName, apiType = "steam", lang) => {
  try {
    const normalized = normalizeGameName(gameName);
    if (!normalized) return;
    const prefix = getCachePrefix(apiType);
    const cacheKey = `${prefix}${normalized}`;
    const cacheObject = {
      data: null,
      miss: true,
      timestamp: Date.now(),
      lang,
    };
    try {
      localStorage.setItem(cacheKey, JSON.stringify(cacheObject));
    } catch {
      // Best-effort persistence – L1 memory cache still prevents repeat lookups
    }
    memoryCache.set(cacheKey, cacheObject);
  } catch (error) {
    console.error(`Error caching ${apiType} miss:`, error);
  }
};

/**
 * Get the appropriate cache prefix for the API type
 * @param {string} apiType - API type ("steam")
 * @returns {string} Cache prefix
 */
const getCachePrefix = apiType => {
  switch (apiType.toLowerCase()) {
    case "steam":
      return CACHE_PREFIXES.STEAM;
    case "hltb":
      return CACHE_PREFIXES.HLTB;
    case "launchbox":
      return CACHE_PREFIXES.LAUNCHBOX;
    default:
      return CACHE_PREFIXES.DEFAULT;
  }
};

/**
 * Clear expired cache entries for all APIs
 */
const clearExpiredCache = () => {
  try {
    // Get all localStorage keys
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);

      // Check if it's one of our cache keys
      if (isGameApiCacheKey(key)) {
        try {
          const cachedData = localStorage.getItem(key);
          const { timestamp, miss } = JSON.parse(cachedData);
          const ttl = miss ? NEGATIVE_CACHE_EXPIRY : CACHE_EXPIRY;

          // Remove if expired
          if (!Number.isFinite(timestamp) || Date.now() - timestamp > ttl) {
            removeKey(key);
          }
        } catch (e) {
          // If entry is corrupted, remove it
          removeKey(key);
        }
      }
    }

    // Also prune expired memory-only entries
    const now = Date.now();
    for (const [key, entry] of Array.from(memoryCache.entries())) {
      const ttl = entry?.miss ? NEGATIVE_CACHE_EXPIRY : CACHE_EXPIRY;
      if (
        !entry ||
        !Number.isFinite(entry.timestamp) ||
        now - entry.timestamp > ttl ||
        (!entry.miss && !entry.data)
      ) {
        memoryCache.delete(key);
      }
    }
  } catch (error) {
    console.error("Error clearing expired cache:", error);
  }
};

/**
 * Check if a key is a game API cache key
 * @param {string} key - localStorage key
 * @returns {boolean} True if it's a game API cache key
 */
const isGameApiCacheKey = key => {
  return (
    typeof key === "string" &&
    Object.values(CACHE_PREFIXES).some(prefix => key.startsWith(prefix))
  );
};

/**
 * Clear all game API cache entries
 * @param {string} apiType - Optional API type to clear only that API's cache
 * @returns {number} Number of cache entries removed
 */
const clearAllCache = (apiType = null) => {
  try {
    // Get all localStorage keys
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);

      if (apiType) {
        // Clear only specific API cache
        const prefix = getCachePrefix(apiType);
        if (key.startsWith(prefix)) {
          keysToRemove.push(key);
        }
      } else if (isGameApiCacheKey(key)) {
        // Clear all game API caches
        keysToRemove.push(key);
      }
    }

    // Remove all matching cache keys
    keysToRemove.forEach(key => removeKey(key));

    // Also drop any memory-only entries (e.g. when localStorage was over quota)
    for (const key of Array.from(memoryCache.keys())) {
      if (apiType) {
        if (key.startsWith(getCachePrefix(apiType))) memoryCache.delete(key);
      } else if (isGameApiCacheKey(key)) {
        memoryCache.delete(key);
      }
    }

    return keysToRemove.length;
  } catch (error) {
    console.error("Error clearing cache:", error);
    return 0;
  }
};

/**
 * Normalize game name for consistent cache keys
 * @param {string} gameName - Name of the game
 * @returns {string} Normalized game name
 */
const normalizeGameName = gameName => {
  if (!gameName) return "";
  return String(gameName)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_\s]/gu, "") // Preserve Unicode letters/digits while dropping punctuation
    .trim()
    .replace(/\s+/g, "_"); // Replace spaces with underscores
};

/**
 * Get cache statistics for all or specific API
 * @param {string} apiType - Optional API type to get stats for only that API
 * @returns {Object} Cache statistics
 */
const getCacheStats = (apiType = null) => {
  try {
    let count = 0;
    let totalSize = 0;
    const apiStats = {};

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);

      // If apiType is specified, only count that API's cache
      if (apiType) {
        const prefix = getCachePrefix(apiType);
        if (key.startsWith(prefix)) {
          count++;
          totalSize += localStorage.getItem(key).length;
        }
      }
      // Otherwise count all game API caches and track per-API stats
      else if (isGameApiCacheKey(key)) {
        count++;
        const size = localStorage.getItem(key).length;
        totalSize += size;

        // Track per-API stats
        Object.entries(CACHE_PREFIXES).forEach(([api, prefix]) => {
          if (key.startsWith(prefix)) {
            if (!apiStats[api]) {
              apiStats[api] = { count: 0, size: 0 };
            }
            apiStats[api].count++;
            apiStats[api].size += size;
          }
        });
      }
    }

    return {
      count,
      totalSize: Math.round(totalSize / 1024), // Size in KB
      apiStats: Object.entries(apiStats).reduce((acc, [api, stats]) => {
        acc[api] = {
          count: stats.count,
          totalSize: Math.round(stats.size / 1024), // Size in KB
        };
        return acc;
      }, {}),
    };
  } catch (error) {
    console.error("Error getting cache stats:", error);
    return { count: 0, totalSize: 0, apiStats: {} };
  }
};

/**
 * Keep the total size of game-API caches under a soft budget. Evicts oldest
 * entries first. Default budget of 2 MB leaves plenty of room (browsers cap
 * localStorage around 5–10 MB) for cover images and other state.
 */
const enforceCacheBudget = (maxBytes = 2 * 1024 * 1024) => {
  try {
    const entries = [];
    let total = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!isGameApiCacheKey(key)) continue;
      const raw = localStorage.getItem(key);
      const size = raw ? raw.length : 0;
      let timestamp = 0;
      try {
        timestamp = JSON.parse(raw).timestamp || 0;
      } catch {
        // corrupted – will be evicted first
      }
      entries.push({ key, size, timestamp });
      total += size;
    }
    if (total <= maxBytes) return 0;

    entries.sort((a, b) => a.timestamp - b.timestamp);
    let removed = 0;
    for (const { key, size } of entries) {
      if (total <= maxBytes) break;
      removeKey(key);
      total -= size;
      removed++;
    }
    if (removed > 0) {
      console.log(
        `[gameInfoCache] Pruned ${removed} cache entries to stay within budget`
      );
    }
    return removed;
  } catch (error) {
    console.warn("Error enforcing cache budget:", error);
    return 0;
  }
};

/**
 * One-time purge of legacy base64 image entries that bloat localStorage and
 * trigger QuotaExceededError. Image data URLs no longer get written to
 * localStorage going forward, so we sweep any pre-existing entries on first
 * run after this version ships. Guarded by a sentinel key so it only runs
 * once per install.
 */
const purgeLegacyImageCache = () => {
  const SENTINEL = "image-cache-purge-v1";
  try {
    if (localStorage.getItem(SENTINEL) === "done") return;
    const prefixes = [
      "game-cover-",
      "game-grid-",
      "game-image-",
      "play-later-image-",
      "cloud-game-image-",
    ];
    const toRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && prefixes.some(p => key.startsWith(p))) {
        toRemove.push(key);
      }
    }
    toRemove.forEach(k => localStorage.removeItem(k));
    localStorage.setItem(SENTINEL, "done");
    if (toRemove.length > 0) {
      console.log(`[gameInfoCache] Purged ${toRemove.length} legacy image cache entries`);
    }
  } catch (error) {
    console.warn("Error purging legacy image cache:", error);
  }
};

/**
 * Single-pass startup cleanup: drops expired/corrupted entries and enforces
 * the soft byte budget in one localStorage scan instead of parsing every entry
 * twice synchronously during boot.
 */
const runStartupCleanup = (maxBytes = 2 * 1024 * 1024) => {
  purgeLegacyImageCache();
  try {
    const now = Date.now();
    const expired = [];
    const live = [];
    let total = 0;

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!isGameApiCacheKey(key)) continue;
      const raw = localStorage.getItem(key);
      const size = raw ? raw.length : 0;
      try {
        const { timestamp, miss } = JSON.parse(raw);
        const ttl = miss ? NEGATIVE_CACHE_EXPIRY : CACHE_EXPIRY;
        if (!Number.isFinite(timestamp) || now - timestamp > ttl) {
          expired.push(key);
        } else {
          live.push({ key, size, timestamp });
          total += size;
        }
      } catch {
        expired.push(key);
      }
    }

    expired.forEach(key => removeKey(key));

    if (total > maxBytes) {
      live.sort((a, b) => a.timestamp - b.timestamp);
      let pruned = 0;
      for (const { key, size } of live) {
        if (total <= maxBytes) break;
        removeKey(key);
        total -= size;
        pruned++;
      }
      if (pruned > 0) {
        console.log(
          `[gameInfoCache] Pruned ${pruned} cache entries to stay within budget`
        );
      }
    }
  } catch (error) {
    console.warn("Error running startup cache cleanup:", error);
  }
};

// Defer cleanup off the synchronous module-import path at startup
if (typeof localStorage !== "undefined") {
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(() => runStartupCleanup(), { timeout: 5000 });
  } else {
    const timer = setTimeout(() => runStartupCleanup(), 1500);
    timer?.unref?.();
  }
}

/**
 * Quota-safe wrapper around `localStorage.setItem`. Attempts to set the value,
 * and on QuotaExceededError frees space via `evictForSpace` and retries once.
 * Never throws – returns `true` on success, `false` if the value could not be
 * stored even after eviction.
 */
const safeSetItem = (key, value) => {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (error) {
    if (!isQuotaExceededError(error)) {
      console.warn(`[safeSetItem] Failed to set ${key}:`, error);
      return false;
    }
    const target = Math.max(
      typeof value === "string" ? value.length * 2 : 512 * 1024,
      512 * 1024
    );
    const evicted = evictForSpace(target);
    console.warn(`[safeSetItem] Quota exceeded for ${key}; evicted ${evicted} entries`);
    try {
      localStorage.setItem(key, value);
      return true;
    } catch (retryError) {
      console.warn(`[safeSetItem] Still over quota after eviction; skipping ${key}`);
      return false;
    }
  }
};

// Export the service functions
export { isQuotaExceededError, evictForSpace, safeSetItem, normalizeGameName };

export default {
  // New API
  getCachedGame,
  getCachedLookup,
  cacheGame,
  cacheMiss,
  normalizeGameName,
  clearExpiredCache,
  clearAllCache,
  enforceCacheBudget,
  getCacheStats,
  evictForSpace,
  safeSetItem,
  isQuotaExceededError,
};
