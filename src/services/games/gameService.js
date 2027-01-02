import { sanitizeText } from "@/lib/utils";
import { SEAMLESS_PROVIDERS } from "@/config/providers";
import { API_URL } from "@/config/api";
import { activePrivateSourceIds } from "@/lib/activePrivateSources";
import {
  groupCatalogGames,
  normalizeCatalogTitle,
  titleMatchBuckets,
  titlesMatchNormalized,
} from "@/lib/catalogMatch";
import {
  activeExternalSources,
  combinedSourceKey,
  orderedSources,
} from "@/lib/combinedSources";
import { hydraHostKey } from "./hydraSource";

const CACHE_KEY = "ascendara_games_cache";
const CACHE_TIMESTAMP_KEY = "local_ascendara_games_timestamp";
const METADATA_CACHE_KEY = "local_ascendara_metadata_cache";
const LAST_UPDATED_KEY = "local_ascendara_last_updated";
const CACHE_DURATION = 60 * 60 * 1000; // 1 hour in milliseconds

// Custom (Hydra Library) source cache keys - scoped per source URL
const CUSTOM_SOURCE_CACHE_PREFIX = "ascendara_custom_source_cache::";
const CUSTOM_SOURCE_CACHE_DURATION = 12 * 60 * 60 * 1000; // 12 hours
const CUSTOM_SOURCE_REQUEST_TIMEOUT = 30000;
const UPDATE_CHECK_CACHE_DURATION = 30 * 60 * 1000; // 30 minutes
const UPDATE_CHECK_RETRY_DELAY = 60 * 1000; // wait before retrying a failed check
const UPDATE_CHECK_FAILED = Symbol("update-check-failed");
const updateCheckCache = new Map(); // "gameID|version" -> { result, expires }

// Multi-entry groups from the last catalog load, keyed by normalized title.
// Used by findSourceEntries so old versions stay reachable from the Sources UI.
let sourceEntryGroups = new Map();
let sourceEntryGroupIndex = null;

const setSourceEntryGroups = groups => {
  sourceEntryGroups = groups;
  sourceEntryGroupIndex = null;
};

const getSourceEntryGroupIndex = () => {
  if (sourceEntryGroupIndex) return sourceEntryGroupIndex;
  const byBucket = new Map();
  const order = new Map();
  let idx = 0;
  for (const key of sourceEntryGroups.keys()) {
    order.set(key, idx++);
    for (const bucket of titleMatchBuckets(key)) {
      let list = byBucket.get(bucket);
      if (!list) {
        list = [];
        byBucket.set(bucket, list);
      }
      list.push(key);
    }
  }
  sourceEntryGroupIndex = { byBucket, order };
  return sourceEntryGroupIndex;
};

const buildCatalogTitleIndexes = games => {
  const officialTitleMap = new Map();
  const byExact = new Map();
  const byBucket = new Map();
  for (let i = 0; i < games.length; i++) {
    const game = games[i];
    const rawName = game?.game || game?.name || "";
    const key = normalizeCatalogTitle(rawName);
    if (!key) continue;

    // Combined catalogs also hold external games; only official ones count for findCatalogMatch
    if (!game.customSource && game.game) {
      const officialKey = game.game === rawName ? key : normalizeCatalogTitle(game.game);
      if (officialKey && !officialTitleMap.has(officialKey)) {
        officialTitleMap.set(officialKey, game);
      }
    }

    let exactList = byExact.get(key);
    if (!exactList) {
      exactList = [];
      byExact.set(key, exactList);
      for (const bucket of titleMatchBuckets(key)) {
        let bucketList = byBucket.get(bucket);
        if (!bucketList) {
          bucketList = [];
          byBucket.set(bucket, bucketList);
        }
        bucketList.push(key);
      }
    }
    exactList.push({ game, index: i });
  }
  return {
    officialTitleMap,
    listingsIndex: { byExact, byBucket },
  };
};

const ensureCatalogTitleIndexes = games => {
  if (games === memoryCache.games) {
    if (!memoryCache.listingsIndex || !memoryCache.officialTitleMap) {
      const built = buildCatalogTitleIndexes(games);
      memoryCache.officialTitleMap = built.officialTitleMap;
      memoryCache.listingsIndex = built.listingsIndex;
    }
    return {
      officialTitleMap: memoryCache.officialTitleMap,
      listingsIndex: memoryCache.listingsIndex,
    };
  }
  return buildCatalogTitleIndexes(games);
};

// Monotonic epoch bumped whenever the active catalog cache is invalidated/replaced
let cacheEpoch = 0;
let fallbackSeq = 0;
let legacyCatalogCacheCleared = false;

// Cached local-index gameID lookup used as fallback in custom-source mode so
// repeated misses don't re-read and re-parse ascendara_games.json from disk.
let fallbackLocalIndexCache = {
  path: null,
  gameIdMap: null,
  timestamp: 0,
  inFlightByPath: new Map(),
};

// Memory cache to avoid localStorage reads
let inFlightLoad = null;
let memoryCache = {
  games: null,
  metadata: null,
  timestamp: null,
  lastUpdated: null,
  imageIdMap: null, // Cache for image ID lookups
  gameIdMap: null, // Cache for game ID lookups
  officialTitleMap: null, // Lazy Map<normalizedTitle, game> for findCatalogMatch
  listingsIndex: null, // Lazy exact + bucketed index for findListings
  isLocalIndex: false, // Track if using local index
  localIndexPath: null, // Path to local index
  customSourceUrl: null, // Active custom source URL (Hydra Library)
};

// ---------------------------------------------------------------------------
// Hydra Library helpers
// ---------------------------------------------------------------------------

const HYDRA_VERSION_RE = /\(v[^)]+\)|\[v[^\]]+\]|\sv\d[\w.-]*/i;
const HYDRA_BUILD_RE = /Build\s*\d+/i;
const HYDRA_NOISE_RE =
  /\s*(free\s+download|full\s+version|repack|pc\s+game|\+\s*all\s+dlcs?|\+\s*\d+\s+dlcs?)\s*/gi;
const HYDRA_BRACKET_RE = /\[[^\]]*\]|\{[^}]*\}/g;

function extractHydraVersion(title) {
  if (!title) return null;
  const m = title.match(HYDRA_VERSION_RE);
  if (m) {
    let raw = m[0]
      .trim()
      .replace(/^[([]|[)\]]$/g, "")
      .trim();
    if (raw.toLowerCase().startsWith("v")) raw = raw.slice(1);
    return raw.trim() || null;
  }
  const b = title.match(HYDRA_BUILD_RE);
  return b ? b[0].trim() : null;
}

function cleanHydraTitle(title) {
  if (!title) return "";
  return title
    .replace(HYDRA_VERSION_RE, "")
    .replace(HYDRA_BUILD_RE, "")
    .replace(HYDRA_BRACKET_RE, "")
    .replace(HYDRA_NOISE_RE, " ")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s\-–—:|]+|[\s\-–—:|]+$/g, "")
    .trim();
}

function parseHydraDate(value) {
  if (!value) return null;
  try {
    const d = new Date(value);
    if (isNaN(d.getTime())) return null;
    return d.toISOString().slice(0, 10);
  } catch {
    return null;
  }
}

// Deterministic 6-char id derived from an arbitrary stable string.
function deriveStableGameId(seed) {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz"; // matches Python encode_game_id charset
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  // Mix for better distribution
  let n = Math.abs(hash);
  let out = "";
  for (let i = 0; i < 6; i++) {
    out = chars[n % chars.length] + out;
    n = Math.floor(n / chars.length) + (i + 1) * 2971;
  }
  return out;
}

/**
 * Map a single Hydra download entry to the Ascendara game schema.
 * Fields not supplied by Hydra (imgID, category, weight, minReqs) are left null/empty
 * so GameCard/Search render placeholder states gracefully.
 */
function mapHydraDownload(download, sourceLabel) {
  if (!download || !download.title) return null;
  const rawTitle = String(download.title);
  const cleanName = cleanHydraTitle(rawTitle) || rawTitle;
  const version = extractHydraVersion(rawTitle);

  const uris = Array.isArray(download.uris) ? download.uris.filter(Boolean) : [];
  const downloadLinks = {};
  for (const uri of uris) {
    const key = hydraHostKey(uri);
    if (!key) continue;
    if (!downloadLinks[key]) downloadLinks[key] = [];
    downloadLinks[key].push(uri);
  }

  const seed = `${sourceLabel}::${rawTitle}::${uris.join("|")}`;
  const gameID = deriveStableGameId(seed);

  return {
    game: sanitizeText(cleanName),
    name: sanitizeText(cleanName),
    gameID,
    imgID: null,
    category: [],
    version: version || null,
    size: download.fileSize || null,
    online: false,
    dlc: false,
    dirlink: null,
    minReqs: null,
    releasedBy: sourceLabel || null,
    latest_update: parseHydraDate(download.uploadDate),
    download_links: downloadLinks,
    weight: null,
    customSource: sourceLabel || true,
  };
}

async function fetchCustomSourceJson(url) {
  if (!url) throw new Error("Missing custom source URL");
  // Use the electron-bridged https helper to bypass CORS restrictions.
  if (window.electron?.request) {
    const res = await window.electron.request(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Referer: "https://ascendara.app/",
      },
      timeout: CUSTOM_SOURCE_REQUEST_TIMEOUT,
    });
    if (!res.ok) {
      let errorMsg = `Custom source HTTP ${res.status}`;
      if (res.status === 403) {
        errorMsg +=
          " - Access forbidden. This source may require authentication or have geographic restrictions.";
      } else if (res.status === 404) {
        errorMsg +=
          " - Source not found. The URL may be incorrect or the source may have been removed.";
      } else if (res.status === 429) {
        errorMsg += " - Too many requests. Please wait before trying again.";
      }
      throw new Error(errorMsg);
    }
    return JSON.parse(res.data);
  }
  // Browser fallback (dev)
  const res = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    },
  });
  if (!res.ok) {
    let errorMsg = `Custom source HTTP ${res.status}`;
    if (res.status === 403) {
      errorMsg +=
        " - Access forbidden. This source may require authentication or have geographic restrictions.";
    } else if (res.status === 404) {
      errorMsg +=
        " - Source not found. The URL may be incorrect or the source may have been removed.";
    } else if (res.status === 429) {
      errorMsg += " - Too many requests. Please wait before trying again.";
    } else {
      errorMsg += ` - An error occurred while fetching the custom source. Status code: ${res.status}`;
    }
    throw new Error(errorMsg);
  }
  return res.json();
}

function readCustomSourceCache(url, { ignoreTtl = false } = {}) {
  try {
    const raw = localStorage.getItem(CUSTOM_SOURCE_CACHE_PREFIX + url);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.timestamp || !parsed?.games) return null;
    if (!ignoreTtl && Date.now() - parsed.timestamp > CUSTOM_SOURCE_CACHE_DURATION)
      return null;
    return parsed;
  } catch {
    return null;
  }
}

// Derive a stable, filesystem-safe listId for a custom source URL so we can
// store the user-provided JSON via the electron-backed custom-list storage
// (see ipc-handlers.js set-custom-list-data). This lets imported / pasted
// sources survive localStorage clears and lets the service skip the network
// entirely when a saved JSON is available.
function deriveCustomSourceListId(url) {
  if (!url) return null;
  if (String(url).startsWith("custom_list_")) return String(url);
  return "custom_source_" + String(url).replace(/[^a-zA-Z0-9_-]/g, "_");
}

async function persistUserProvidedJson(url, rawJson) {
  try {
    if (!url || !rawJson || typeof window === "undefined") return false;
    const sourceId = deriveCustomSourceListId(url);
    if (!sourceId) return false;
    // Prefer the localIndex-based external-source store so the payload lives
    // alongside the user's local game index (not in Documents/CustomLists).
    if (window.electron?.setExternalSourceJson) {
      const res = await window.electron.setExternalSourceJson(sourceId, rawJson);
      if (res?.success) return true;
    }
    // Legacy fallback for builds without the new IPC.
    if (window.electron?.setCustomListData) {
      const res = await window.electron.setCustomListData(sourceId, rawJson);
      return !!res?.success;
    }
    return false;
  } catch (e) {
    console.warn("[GameService] Failed to persist user-provided JSON:", e);
    return false;
  }
}

async function readUserProvidedJson(url) {
  try {
    if (!url || typeof window === "undefined") return null;
    const sourceId = deriveCustomSourceListId(url);
    if (!sourceId) return null;
    // Try the new external-source store first, then fall back to the legacy
    // custom-list store (for sources persisted before the storage move).
    if (window.electron?.getExternalSourceJson) {
      const data = await window.electron.getExternalSourceJson(sourceId);
      if (data) return data;
    }
    if (window.electron?.getCustomListData) {
      const data = await window.electron.getCustomListData(sourceId);
      if (data) return data;
    }
    return null;
  } catch (e) {
    console.warn("[GameService] Failed to read user-provided JSON:", e);
    return null;
  }
}

function writeCustomSourceCache(url, payload) {
  try {
    localStorage.setItem(
      CUSTOM_SOURCE_CACHE_PREFIX + url,
      JSON.stringify({ ...payload, timestamp: Date.now() })
    );
  } catch (e) {
    console.warn("[GameService] Failed to persist custom source cache:", e);
  }
}

const gameService = {
  parseDateString(dateStr) {
    if (!dateStr) return null;
    return new Date(dateStr).getTime();
  },

  // Callers on the same page ask at once; share one read of the multi-MB index
  getCachedData() {
    if (!inFlightLoad) {
      const load = this._loadCachedData().finally(() => {
        if (inFlightLoad === load) inFlightLoad = null;
      });
      inFlightLoad = load;
    }
    return inFlightLoad;
  },

  async _loadCachedData() {
    console.log("[GameService] getCachedData called");

    // Get settings first so we can branch on Custom Sources Mode before touching cache
    const settings = await window.electron.getSettings();
    const customMode = !!settings?.customSourcesMode;
    const customSource = settings?.customSource;
    const combinedSources = settings?.combineSources
      ? activeExternalSources(settings)
      : [];
    const activeCustomUrl = combinedSources.length
      ? combinedSourceKey(settings)
      : customMode && customSource?.url
        ? customSource.url
        : null;
    const combined = combinedSources.length > 0;

    // Check memory cache FIRST - no async, instant return
    const now = Date.now();
    if (
      memoryCache.games &&
      memoryCache.metadata &&
      memoryCache.timestamp &&
      memoryCache.customSourceUrl === activeCustomUrl &&
      ((activeCustomUrl && !combined) ||
        memoryCache.localIndexPath === settings?.localIndex)
    ) {
      const age = now - memoryCache.timestamp;
      if (age < CACHE_DURATION) {
        console.log(
          "[GameService] Returning from memory cache:",
          memoryCache.games.length,
          "games"
        );
        return {
          games: memoryCache.games,
          metadata: memoryCache.metadata,
        };
      }
    }

    if (combined) {
      const data = await this._loadCombinedData(
        settings?.localIndex,
        orderedSources(settings)
      );
      await this.updateCache(data, true, settings?.localIndex || null, activeCustomUrl);
      return data;
    }

    // From here on the catalog comes from a single source (or the index), so
    // any groups from the previous combined load no longer apply.
    setSourceEntryGroups(new Map());

    // Custom Sources Mode: fetch directly from a Hydra-compatible JSON source.
    // No local index, no images, no Python scraper - just fetch + map + cache.
    if (activeCustomUrl) {
      try {
        const data = this._groupCatalogData(
          await this._loadCustomSourceData(customSource)
        );
        await this.updateCache(data, false, null, activeCustomUrl);
        return data;
      } catch (error) {
        console.error("[GameService] Failed to load custom source:", error);
        return {
          games: [],
          metadata: {
            local: false,
            games: 0,
            source: customSource?.name || "CUSTOM",
            getDate: "Not available",
            customSource: true,
            error: error.message || String(error),
          },
        };
      }
    }

    // Local index path (default, official index mode)
    const localIndexPath = settings?.localIndex;

    console.log("[GameService] Settings loaded:", {
      localIndex: localIndexPath,
    });

    // If local index path changed, invalidate cache
    if (memoryCache.localIndexPath !== localIndexPath) {
      console.log("[GameService] Local index path changed, invalidating cache");
      cacheEpoch += 1;
      memoryCache = {
        games: null,
        metadata: null,
        timestamp: null,
        lastUpdated: null,
        imageIdMap: null,
        gameIdMap: null,
        officialTitleMap: null,
        listingsIndex: null,
        isLocalIndex: true,
        localIndexPath: localIndexPath,
        customSourceUrl: null,
      };
    }

    // Always load from local index
    if (localIndexPath) {
      console.log("[GameService] Attempting to load local index from:", localIndexPath);
      try {
        const data = await this.fetchDataFromLocalIndex(localIndexPath);
        console.log("[GameService] Local index loaded:", {
          hasData: !!data,
          hasGames: !!data?.games,
          gamesCount: data?.games?.length || 0,
          metadata: data?.metadata,
        });

        if (data && data.games && data.games.length > 0) {
          console.log(
            "[GameService] Successfully loaded",
            data.games.length,
            "games from local index"
          );
          await this.updateCache(data, true, localIndexPath);
          return data;
        }
        console.warn("[GameService] Local index file empty or not found");
        return {
          games: [],
          metadata: {
            local: true,
            games: 0,
            source: "LOCAL",
            getDate: "Not available",
          },
        };
      } catch (error) {
        console.error("[GameService] Error loading local index:", error);
        return {
          games: [],
          metadata: {
            local: true,
            games: 0,
            source: "LOCAL",
            getDate: "Not available",
          },
        };
      }
    }

    // No local index path configured
    console.warn("[GameService] No local index path configured");
    return {
      games: [],
      metadata: {
        local: true,
        games: 0,
        source: "LOCAL",
        getDate: "Not available",
      },
    };
  },

  async fetchDataFromLocalIndex(localIndexPath) {
    try {
      console.log("[GameService] Loading local index from:", localIndexPath);
      const filePath = `${localIndexPath}/ascendara_games.json`;
      const fileContent = await window.electron.readLocalFile(filePath);
      const data = JSON.parse(fileContent);

      // Sanitize game titles
      if (data.games) {
        data.games = data.games.map(game => ({
          ...game,
          name: sanitizeText(game.name || game.game),
          game: sanitizeText(game.game),
        }));
      }

      return {
        games: data.games,
        metadata: {
          ...data.metadata,
          games: data.games?.length,
          local: true,
          localIndexPath: localIndexPath,
        },
      };
    } catch (error) {
      console.error("[GameService] Error reading local index file:", error);
      throw error;
    }
  },

  /**
   * The official index plus every external source in the set, as one catalog
   * in the order the user arranged them. Each game carries its source's place
   * in that order as sourceRank. A source that fails to load is left out so
   * the rest still show.
   * @param {{ official: boolean, source: object|null }[]} entries from orderedSources
   */
  async _loadCombinedData(localIndexPath, entries) {
    const results = await Promise.allSettled(
      entries.map(entry =>
        entry.official
          ? localIndexPath
            ? this.fetchDataFromLocalIndex(localIndexPath)
            : Promise.resolve(null)
          : this._loadCustomSourceData(entry.source)
      )
    );
    const failed = [];
    let officialData = null;
    // Official games keep the index's categories, covers and ranking
    const flatGames = results.flatMap((result, rank) => {
      const entry = entries[rank];
      if (result.status === "rejected") {
        if (entry.official) {
          console.warn("[GameService] Official index failed to load:", result.reason);
        } else {
          console.warn("[GameService] Source failed to load:", result.reason);
          failed.push(entry.source.name || entry.source.url);
        }
        return [];
      }
      if (entry.official) officialData = result.value;
      return (result.value?.games || []).map(game => ({ ...game, sourceRank: rank }));
    });
    // Editions, extras and patch versions of one game become a single card.
    // Older versions remain listed under the game's sources on the download page.
    const grouped = groupCatalogGames(flatGames);
    setSourceEntryGroups(grouped.groups);
    const games = grouped.games;
    const sources = entries.filter(e => !e.official).map(e => e.source);
    return {
      games,
      metadata: {
        ...(officialData?.metadata || {}),
        local: true,
        localIndexPath,
        customSource: false,
        combined: true,
        sources: sources.map(s => s.name || s.url),
        failedSources: failed,
        games: games.length,
      },
    };
  },

  /**
   * Collapse a single source's patch/edition entries onto one card per game.
   * The multi-entry groups feed findSourceEntries on the download page.
   */
  _groupCatalogData(data) {
    if (!Array.isArray(data?.games)) return data;
    const grouped = groupCatalogGames(data.games);
    setSourceEntryGroups(grouped.groups);
    return {
      ...data,
      games: grouped.games,
      metadata: { ...(data.metadata || {}), games: grouped.games.length },
    };
  },

  /**
   * Load & map a Hydra-compatible custom source.
   * Uses a 12h localStorage cache keyed by source URL; force=true bypasses the cache.
   */
  async _loadCustomSourceData(customSource, { force = false, refetch = false } = {}) {
    const privateIds = activePrivateSourceIds(customSource);
    if (privateIds.length === 1) {
      if (refetch) await window.electron.privateSources.refresh(privateIds[0]);
      return window.electron.privateSources.catalog(privateIds[0]);
    }
    if (privateIds.length > 1) {
      // One unreachable or removed source shouldn't hide the others' games
      const results = await Promise.allSettled(
        privateIds.map(async id => {
          if (refetch) await window.electron.privateSources.refresh(id);
          return window.electron.privateSources.catalog(id);
        })
      );
      const loaded = results.filter(r => r.status === "fulfilled").map(r => r.value);
      if (!loaded.length) throw results[0].reason;
      results
        .filter(r => r.status === "rejected")
        .forEach(r => console.warn("[GameService] Self-hosted source failed:", r.reason));
      const games = loaded.flatMap(catalog => catalog.games || []);
      return {
        games,
        metadata: {
          customSource: true,
          privateSource: true,
          source: customSource.name,
          games: games.length,
        },
      };
    }
    const url = customSource?.url;
    if (!url) throw new Error("Missing custom source URL");
    const label =
      customSource?.name || customSource?.title || customSource?.label || "Custom";
    const userProvided = !!customSource?.userProvided || !!customSource?.isCustomList;

    // Explicit refetch: always hit the network and, on success, overwrite the
    // user-provided JSON on disk. Used by the "Sync now" button so a source
    // the user originally had to paste in manually can eventually update
    // itself automatically once the upstream is reachable again.
    if (refetch) {
      console.log("[GameService] Refetching custom source JSON:", url);
      const raw = await fetchCustomSourceJson(url);
      // Persist the fresh JSON so future loads skip the network (and so
      // user-provided sources stay in sync after a successful resync).
      await persistUserProvidedJson(url, raw);
      return this._mapAndCacheHydraJson(raw, { url, label });
    }

    if (!force) {
      // For user-provided sources we ignore the 12h TTL: the user's pasted
      // JSON is the authoritative data, not a network snapshot.
      const cached = readCustomSourceCache(url, { ignoreTtl: userProvided });
      if (cached) {
        console.log(
          "[GameService] Using cached custom source:",
          label,
          cached.games.length,
          "games"
        );
        return { games: cached.games, metadata: cached.metadata };
      }
    }

    // User-provided JSON: read from electron-backed file storage first; never
    // fall back to the network since these sources can't be re-fetched
    // (e.g. the upstream requires a Cloudflare challenge or doesn't exist).
    const savedJson = await readUserProvidedJson(url);
    if (savedJson) {
      console.log("[GameService] Using saved user-provided JSON:", label);
      return this._mapAndCacheHydraJson(savedJson, { url, label });
    }

    if (userProvided) {
      throw new Error(
        "No saved JSON available for this user-provided source. Re-import the JSON to continue."
      );
    }

    console.log("[GameService] Fetching custom source JSON:", url);
    const raw = await fetchCustomSourceJson(url);
    await persistUserProvidedJson(url, raw);
    return this._mapAndCacheHydraJson(raw, { url, label });
  },

  /**
   * Shared mapping + caching step for Hydra JSON payloads. Used by both the
   * automatic fetch path and the manual-paste fallback (when the upstream host
   * returns 403/Cloudflare-challenged HTML).
   */
  _mapAndCacheHydraJson(raw, { url, label }) {
    const downloads = Array.isArray(raw?.downloads) ? raw.downloads : [];
    const sourceLabel = raw?.name || label;
    const games = [];
    const seenIds = new Set();
    for (const entry of downloads) {
      const mapped = mapHydraDownload(entry, sourceLabel);
      if (!mapped) continue;
      // Ensure gameID uniqueness within the source
      if (seenIds.has(mapped.gameID)) {
        mapped.gameID = deriveStableGameId(
          `${mapped.gameID}-${seenIds.size}-${mapped.game}`
        );
      }
      seenIds.add(mapped.gameID);
      games.push(mapped);
    }

    const metadata = {
      local: false,
      customSource: true,
      source: String(sourceLabel).toUpperCase(),
      sourceName: sourceLabel,
      sourceUrl: url,
      games: games.length,
      getDate: new Date().toLocaleString("en-US", {
        month: "long",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      }),
      listVersion: "hydra-1.0",
    };

    if (url) writeCustomSourceCache(url, { games, metadata });
    console.log("[GameService] Custom source loaded:", label, games.length, "games");
    return { games, metadata };
  },

  /**
   * Ingest a manually-pasted Hydra JSON blob (string or object) for the active
   * custom source. Used as a fallback when upstream returns 403/Cloudflare.
   */
  async ingestCustomSourceJson(rawInput) {
    const settings = await window.electron.getSettings();
    if (!settings?.customSourcesMode) {
      throw new Error("Custom Sources Mode is not enabled");
    }
    const customSource = settings?.customSource;
    if (!customSource?.url) {
      throw new Error("No custom source is selected");
    }
    let parsed;
    if (typeof rawInput === "string") {
      const trimmed = rawInput.trim();
      if (!trimmed) throw new Error("Pasted JSON is empty");
      try {
        parsed = JSON.parse(trimmed);
      } catch (e) {
        throw new Error("Invalid JSON: " + (e?.message || String(e)));
      }
    } else if (rawInput && typeof rawInput === "object") {
      parsed = rawInput;
    } else {
      throw new Error("Pasted JSON is empty");
    }
    if (!Array.isArray(parsed?.downloads)) {
      throw new Error("JSON is missing a 'downloads' array - is this a Hydra source?");
    }
    const label =
      customSource?.name || customSource?.title || customSource?.label || "Custom";
    const data = this._groupCatalogData(
      this._mapAndCacheHydraJson(parsed, {
        url: customSource.url,
        label,
      })
    );
    // Persist the raw JSON to disk so it survives cache clears and future
    // loads don't attempt a network fetch.
    await persistUserProvidedJson(customSource.url, parsed);
    await this.updateCache(data, false, null, customSource.url);
    localStorage.removeItem(CACHE_KEY);
    localStorage.removeItem(CACHE_TIMESTAMP_KEY);
    localStorage.removeItem(METADATA_CACHE_KEY);
    return data;
  },

  /**
   * Force a re-fetch of a custom source (the active one by default), bypassing cache.
   * Returns the fresh { games, metadata } payload.
   */
  async refreshCustomSource(source) {
    const settings = await window.electron.getSettings();
    if (!settings?.customSourcesMode) {
      throw new Error("Custom Sources Mode is not enabled");
    }
    const customSource = source || settings?.customSource;
    if (!customSource?.url) {
      throw new Error("No custom source is selected");
    }
    let data = await this._loadCustomSourceData(customSource, {
      force: true,
      refetch: true,
    });
    if (settings.combineSources) {
      // The combined catalog is rebuilt from each source's fresh cache
      this.clearMemoryCache();
    } else {
      data = this._groupCatalogData(data);
      await this.updateCache(data, false, null, customSource.url);
    }
    // Clear legacy caches so Search.jsx reloads fresh data
    localStorage.removeItem(CACHE_KEY);
    localStorage.removeItem(CACHE_TIMESTAMP_KEY);
    localStorage.removeItem(METADATA_CACHE_KEY);
    return data;
  },

  /**
   * Drop the cached entry for a specific custom source URL (or all of them).
   */
  clearCustomSourceCache(url) {
    try {
      if (url) {
        localStorage.removeItem(CUSTOM_SOURCE_CACHE_PREFIX + url);
        return;
      }
      const toRemove = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith(CUSTOM_SOURCE_CACHE_PREFIX)) toRemove.push(key);
      }
      toRemove.forEach(k => localStorage.removeItem(k));
    } catch (e) {
      console.warn("[GameService] Failed to clear custom source cache:", e);
    }
  },

  async updateCache(
    data,
    isLocalIndex = false,
    localIndexPath = null,
    customSourceUrl = null
  ) {
    try {
      const now = Date.now();
      cacheEpoch += 1;

      // Create image ID map for efficient lookups
      const imageIdMap = new Map();
      data.games.forEach(game => {
        if (game.imgID) {
          imageIdMap.set(game.imgID, game);
        }
      });

      // Update memory cache (the full catalog already lives on disk in the local
      // index or custom source store, so writing multi-MB JSON to localStorage is
      // unnecessary and blocks the main thread)
      memoryCache = {
        games: data.games,
        metadata: data.metadata,
        timestamp: now,
        lastUpdated: data.metadata?.getDate,
        imageIdMap, // Store the map in memory cache
        gameIdMap: null,
        officialTitleMap: null,
        listingsIndex: null,
        isLocalIndex,
        localIndexPath,
        customSourceUrl,
      };

      // Reclaim quota once from legacy installs that persisted the full catalog
      if (!legacyCatalogCacheCleared) {
        legacyCatalogCacheCleared = true;
        try {
          localStorage.removeItem(CACHE_KEY);
          localStorage.removeItem(METADATA_CACHE_KEY);
          localStorage.removeItem(CACHE_TIMESTAMP_KEY);
          localStorage.removeItem(LAST_UPDATED_KEY);
        } catch {
          // Ignore storage errors
        }
      }
    } catch (error) {
      console.error("Error updating cache:", error);
    }
  },

  async getAllGames() {
    const data = await this.getCachedData();
    return data;
  },

  async searchGames(query) {
    const { games } = await this.getCachedData();
    const searchTerm = query.toLowerCase();
    return games.filter(
      game =>
        game.title?.toLowerCase().includes(searchTerm) ||
        game.game?.toLowerCase().includes(searchTerm) ||
        game.description?.toLowerCase().includes(searchTerm)
    );
  },

  normalizeForMatch(name) {
    return normalizeCatalogTitle(name || "");
  },

  async findCatalogMatch(name) {
    const target = this.normalizeForMatch(name);
    if (!target) return null;
    const { games, metadata } = await this.getCachedData();
    if (metadata?.customSource || !Array.isArray(games) || !games.length) return null;

    if (games === memoryCache.games) {
      const { officialTitleMap } = ensureCatalogTitleIndexes(games);
      return officialTitleMap.get(target) || null;
    }

    // Combined catalogs also hold external games; only official ones count
    return (
      games.find(
        game => !game.customSource && this.normalizeForMatch(game.game) === target
      ) || null
    );
  },

  /**
   * Every entry for this game across the sources in use, so the details page
   * can switch between them. Empty unless more than one source/version carries it.
   */
  async findSourceEntries(name) {
    const entries = await this.findListings(name);
    return entries.length > 1 ? entries : [];
  },

  /** Every listing of this game across the sources in use, even a single one. */
  async findListings(name) {
    const target = this.normalizeForMatch(name);
    if (!target) return [];
    const { games } = await this.getCachedData();
    if (!Array.isArray(games) || !games.length) return [];

    const grouped = sourceEntryGroups.get(target);
    if (grouped) return grouped.slice();

    if (sourceEntryGroups.size > 0) {
      const { byBucket, order } = getSourceEntryGroupIndex();
      const checked = new Set();
      let bestKey = null;
      let bestOrder = Infinity;
      for (const bucket of titleMatchBuckets(target)) {
        const candidates = byBucket.get(bucket);
        if (!candidates) continue;
        for (const key of candidates) {
          if (checked.has(key)) continue;
          checked.add(key);
          const keyOrder = order.get(key);
          if (keyOrder < bestOrder && titlesMatchNormalized(key, target)) {
            bestKey = key;
            bestOrder = keyOrder;
          }
        }
      }
      if (bestKey !== null) return sourceEntryGroups.get(bestKey).slice();
    }

    const { listingsIndex: index } = ensureCatalogTitleIndexes(games);

    const matchedKeys = new Set();
    if (index.byExact.has(target)) {
      matchedKeys.add(target);
    }
    const checked = new Set([target]);
    for (const bucket of titleMatchBuckets(target)) {
      const candidates = index.byBucket.get(bucket);
      if (!candidates) continue;
      for (const key of candidates) {
        if (checked.has(key)) continue;
        checked.add(key);
        if (titlesMatchNormalized(key, target)) {
          matchedKeys.add(key);
        }
      }
    }

    if (matchedKeys.size === 0) return [];
    if (matchedKeys.size === 1) {
      const [onlyKey] = matchedKeys;
      return index.byExact.get(onlyKey).map(entry => entry.game);
    }

    const matches = [];
    for (const key of matchedKeys) {
      matches.push(...index.byExact.get(key));
    }
    matches.sort((a, b) => a.index - b.index);
    return matches.map(entry => entry.game);
  },

  async getGamesByCategory(category) {
    const { games } = await this.getCachedData();
    return games.filter(
      game =>
        game.category && Array.isArray(game.category) && game.category.includes(category)
    );
  },

  getImageUrl(imgID) {
    return `${API_URL}/v2/image/${imgID}`;
  },

  async getLocalImagePath(imgID) {
    if (!memoryCache.isLocalIndex || !memoryCache.localIndexPath) {
      return null;
    }
    return `${memoryCache.localIndexPath}/imgs/${imgID}.jpg`;
  },

  isUsingLocalIndex() {
    return memoryCache.isLocalIndex === true;
  },

  getLocalIndexPath() {
    return memoryCache.localIndexPath;
  },

  // The API marks indexes whose games carry hasHistory; without that mark a
  // missing hasHistory says nothing about whether older versions exist
  indexTracksHistory() {
    return memoryCache.metadata?.timemachine === true;
  },

  clearMemoryCache() {
    console.log("[GameService] Clearing memory cache");
    cacheEpoch += 1;
    fallbackSeq += 1;
    // A load already under way may be reading the index being swapped out
    inFlightLoad = null;
    // Index-based update answers depend on the index that is being swapped out
    updateCheckCache.clear();
    setSourceEntryGroups(new Map());
    fallbackLocalIndexCache = {
      path: null,
      gameIdMap: null,
      timestamp: 0,
      inFlightByPath: new Map(),
    };
    memoryCache = {
      games: null,
      metadata: null,
      timestamp: null,
      lastUpdated: null,
      imageIdMap: null,
      gameIdMap: null,
      officialTitleMap: null,
      listingsIndex: null,
      isLocalIndex: false,
      localIndexPath: null,
      customSourceUrl: null,
    };
  },

  notifySourceChanged() {
    this.clearMemoryCache();
    window.dispatchEvent(
      new CustomEvent("index-refreshed", { detail: { timestamp: Date.now() } })
    );
  },

  async searchGameCovers(query) {
    if (!query.trim()) {
      return [];
    }

    const searchTerm = query.toLowerCase();

    // First try memory cache (this includes local index data if loaded)
    if (memoryCache.games) {
      return memoryCache.games
        .filter(game => game.game?.toLowerCase().includes(searchTerm))
        .slice(0, 20)
        .map(game => ({
          id: game.game,
          title: game.game,
          imgID: game.imgID,
          gameID: game.gameID,
        }));
    }

    // Ensure we have the latest data by calling getCachedData
    // This will load from local index or API as appropriate
    const { games } = await this.getCachedData();
    if (games?.length) {
      return games
        .filter(game => game.game?.toLowerCase().includes(searchTerm))
        .slice(0, 20)
        .map(game => ({
          id: game.game,
          title: game.game,
          imgID: game.imgID,
          gameID: game.gameID,
        }));
    }

    return [];
  },

  async checkMetadataUpdate() {
    // Metadata updates are no longer relevant since we only use local index
    return null;
  },

  async findGameByImageId(imageId) {
    try {
      // Ensure we have the latest data
      if (!memoryCache.imageIdMap) {
        const data = await this.getCachedData();
        if (!memoryCache.imageIdMap) {
          // Create image ID map if it doesn't exist
          const imageIdMap = new Map();
          data.games.forEach(game => {
            if (game.imgID) {
              // Store the game with its download links directly from the API
              imageIdMap.set(game.imgID, {
                ...game,
                // Ensure download_links exists, even if empty
                download_links: game.download_links || {},
              });
            }
          });
          memoryCache.imageIdMap = imageIdMap;
        }
      }

      // O(1) lookup from the map
      const game = memoryCache.imageIdMap.get(imageId);
      if (!game) {
        console.warn(`No game found with image ID: ${imageId}`);
        return null;
      }

      console.log("Found game with download links:", game.download_links);
      return game;
    } catch (error) {
      console.error("Error finding game by image ID:", error);
      return null;
    }
  },

  async _getFallbackLocalGameIdMap(localIndexPath) {
    if (!localIndexPath) return null;
    if (
      fallbackLocalIndexCache.path === localIndexPath &&
      fallbackLocalIndexCache.gameIdMap &&
      Date.now() - fallbackLocalIndexCache.timestamp < CACHE_DURATION
    ) {
      return fallbackLocalIndexCache.gameIdMap;
    }
    const existing = fallbackLocalIndexCache.inFlightByPath.get(localIndexPath);
    if (existing) {
      return existing;
    }

    const epoch = cacheEpoch;
    const seq = ++fallbackSeq;
    const inFlightMap = fallbackLocalIndexCache.inFlightByPath;
    const pending = this.fetchDataFromLocalIndex(localIndexPath)
      .then(localData => {
        if (!Array.isArray(localData?.games)) return null;
        const map = new Map();
        for (const entry of localData.games) {
          if (entry?.gameID && !map.has(entry.gameID)) {
            map.set(entry.gameID, {
              ...entry,
              download_links: entry.download_links || {},
            });
          }
        }
        // Only the latest fallback request in the current cache epoch may populate
        // the cache, preventing a slow older path read from clobbering a newer one.
        if (epoch === cacheEpoch && seq === fallbackSeq) {
          fallbackLocalIndexCache.path = localIndexPath;
          fallbackLocalIndexCache.gameIdMap = map;
          fallbackLocalIndexCache.timestamp = Date.now();
        }
        return map;
      })
      .catch(() => null)
      .finally(() => {
        if (inFlightMap.get(localIndexPath) === pending) {
          inFlightMap.delete(localIndexPath);
        }
      });

    inFlightMap.set(localIndexPath, pending);
    return pending;
  },

  async findGameByGameID(gameID) {
    try {
      // Ensure we have the latest data
      if (!memoryCache.gameIdMap) {
        const data = await this.getCachedData();
        if (!memoryCache.gameIdMap && data.games === memoryCache.games) {
          // Create game ID map if it doesn't exist
          const gameIdMap = new Map();
          data.games.forEach(game => {
            if (game.gameID) {
              // Store the game with its download links directly from the API
              gameIdMap.set(game.gameID, {
                ...game,
                // Ensure download_links exists, even if empty
                download_links: game.download_links || {},
              });
            }
          });
          memoryCache.gameIdMap = gameIdMap;
        }
      }

      // O(1) lookup from the map
      let game = memoryCache.gameIdMap?.get(gameID) || null;

      // If not found and a custom/private source is active, fall back to a cached
      // local index map so repeated misses do not re-read ascendara_games.json
      if (!game && memoryCache.customSourceUrl) {
        const settings = await window.electron?.getSettings?.();
        if (settings?.localIndex) {
          const fallbackMap = await this._getFallbackLocalGameIdMap(settings.localIndex);
          game = fallbackMap?.get(gameID) || null;
        }
      }

      if (!game) {
        console.warn(`No game found with game ID: ${gameID}`);
        return null;
      }

      console.log("Found game with download links:", game.download_links);
      return game;
    } catch (error) {
      console.error("Error finding game by game ID:", error);
      return null;
    }
  },

  // Callers re-run their update checks whenever the library reloads (every few
  // seconds during a download), so answers are reused instead of re-requested.
  async checkGameUpdate(gameID, localVersion) {
    if (!gameID) {
      console.warn("[GameService] No gameID provided for update check");
      return null;
    }

    const cacheKey = `${gameID}|${localVersion || ""}`;
    const cached = updateCheckCache.get(cacheKey);
    if (cached && Date.now() < cached.expires) {
      return cached.result;
    }

    let failed = false;
    const result = this.fetchGameUpdate(gameID, localVersion).then(async update => {
      failed = update === UPDATE_CHECK_FAILED;
      if (update && !failed && update.updateAvailable) return update;
      // The API's index can lag behind the one Search shows, so fall back to the
      // loaded index; otherwise Search says "update" while the library stays quiet
      const indexUpdate = await this.checkIndexUpdate(gameID, localVersion);
      if (indexUpdate) {
        failed = false;
        return indexUpdate;
      }
      return failed ? null : update;
    });
    // Hold the pending request so concurrent callers share it
    updateCheckCache.set(cacheKey, { result, expires: Infinity });
    await result;
    const cacheDuration = failed ? UPDATE_CHECK_RETRY_DELAY : UPDATE_CHECK_CACHE_DURATION;
    updateCheckCache.set(cacheKey, { result, expires: Date.now() + cacheDuration });
    return result;
  },

  // Same rule Search uses: any version difference against the index is an update
  async checkIndexUpdate(gameID, localVersion) {
    if (!localVersion) return null;
    const indexGame = await this.findGameByGameID(gameID);
    const latestVersion = indexGame?.version;
    if (!latestVersion || latestVersion === localVersion) return null;

    const downloadLinks = indexGame.download_links || {};
    console.log(
      `[GameService] Index has newer version for ${gameID}: ${localVersion} -> ${latestVersion}`
    );
    return {
      gameID,
      gameName: indexGame.game,
      latestVersion,
      localVersion,
      // Download size of the new version; the installed game records its size on disk
      size: indexGame.size || "",
      updateAvailable: true,
      autoUpdateSupported: SEAMLESS_PROVIDERS.some(
        provider =>
          Array.isArray(downloadLinks[provider]) && downloadLinks[provider].length
      ),
      downloadLinks,
    };
  },

  async fetchGameUpdate(gameID, localVersion) {
    console.log("[GameService] checkGameUpdate called with:", { gameID, localVersion });
    try {
      const encodedVersion = encodeURIComponent(localVersion || "");
      const url = `${API_URL}/v3/game/checkupdate/${gameID}?local_version=${encodedVersion}`;
      console.log("[GameService] Fetching update from:", url);

      const response = await fetch(url);
      console.log("[GameService] Response status:", response.status);

      if (!response.ok) {
        if (response.status === 404) {
          console.warn(`[GameService] Game not found in index: ${gameID}`);
          return null;
        }
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data = await response.json();
      console.log("[GameService] Update check response:", data);

      const result = {
        gameID: data.gameID,
        gameName: data.gameName,
        latestVersion: data.latestVersion,
        localVersion: data.localVersion,
        updateAvailable: data.updateAvailable,
        autoUpdateSupported: data.autoUpdateSupported,
        downloadLinks: data.downloadLinks || {},
      };
      console.log("[GameService] Returning result:", result);
      return result;
    } catch (error) {
      console.error("[GameService] Error checking game update:", error);
      return UPDATE_CHECK_FAILED;
    }
  },
};

export default gameService;
