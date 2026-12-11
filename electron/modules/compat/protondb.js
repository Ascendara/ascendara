/**
 * ProtonDB Module
 * Looks up a Steam game's ProtonDB rating and its Steam Deck verification.
 */

const axios = require("axios");
const { ipcMain } = require("electron");

const REQUEST_TIMEOUT_MS = 10000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const TIERS = new Set(["platinum", "gold", "silver", "bronze", "borked", "pending"]);
// Steam's resolved_category values
const DECK_CATEGORIES = { 1: "unsupported", 2: "playable", 3: "verified" };

const http = axios.create({
  timeout: REQUEST_TIMEOUT_MS,
  headers: { "User-Agent": "Ascendara" },
});

// Per-session results, including misses, keyed by app ID
const cache = new Map();

async function fetchProtonDb(appId) {
  try {
    const { data } = await http.get(
      `https://www.protondb.com/api/v1/reports/summaries/${appId}.json`
    );
    if (!TIERS.has(data?.tier)) return null;
    return {
      tier: data.tier,
      trendingTier: TIERS.has(data.trendingTier) ? data.trendingTier : null,
      confidence: typeof data.confidence === "string" ? data.confidence : null,
      total: Number.isFinite(data.total) ? data.total : 0,
    };
  } catch {
    // ProtonDB answers 404 for games without reports
    return null;
  }
}

async function fetchDeckStatus(appId) {
  try {
    const { data } = await http.get(
      "https://store.steampowered.com/saleaction/ajaxgetdeckappcompatibilityreport",
      { params: { nAppID: appId } }
    );
    return DECK_CATEGORIES[data?.results?.resolved_category] || null;
  } catch {
    return null;
  }
}

async function getRating(appId) {
  const cached = cache.get(appId);
  if (cached && cached.expires > Date.now()) return cached.value;

  const [protondb, deck] = await Promise.all([
    fetchProtonDb(appId),
    fetchDeckStatus(appId),
  ]);
  const value = protondb || deck ? { appId, protondb, deck } : null;
  cache.set(appId, { value, expires: Date.now() + CACHE_TTL_MS });
  return value;
}

function registerProtonDbHandlers() {
  ipcMain.handle("protondb-get-rating", async (_, appId) => {
    const id = Number(appId);
    if (!Number.isInteger(id) || id <= 0) return null;
    try {
      return await getRating(id);
    } catch (error) {
      console.error("[ProtonDB] getRating IPC error:", error.message);
      return null;
    }
  });
}

module.exports = {
  getRating,
  registerProtonDbHandlers,
};
