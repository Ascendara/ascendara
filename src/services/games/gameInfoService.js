/**
 * Game Data Service
 * Handles fetching game data from Steam API
 */

// Import cache service
import gameApiCache from "./gameInfoCacheService";
import { API_URL } from "@/config/api";
import i18n from "@/i18n";
import { curatedGameDetails, findCuratedGame } from "@/data/curatedGames";

// Constants for APIs
const isDev = import.meta.env.DEV;

// Steam API proxy endpoints - always use proxy to avoid API key exposure
const STEAM_PROXY_BASE = `${API_URL}/api/proxy/steam`;
const STEAM_STORE_SEARCH_URL = `${STEAM_PROXY_BASE}/search`;
// A Steam request that never answers would keep the game page loading forever
const STEAM_FETCH_TIMEOUT_MS = 15000;
const STEAM_APP_DETAILS_URL = `${STEAM_PROXY_BASE}/appdetails`;
// LaunchBox's games database on the Ascendara API, for games Steam does not
// list: console exclusives, recompilations and ports
const OTHER_PLATFORMS_SEARCH_URL = `${API_URL}/api/metadata/search`;
const OTHER_PLATFORMS_GAME_URL = `${API_URL}/retro/metadata/game`;
// A busy proxy (429, 5xx, network) gets one more try after a short wait
const STEAM_FETCH_TRIES = 2;
const STEAM_RETRY_DELAY_MS = 800;
const STEAM_RETRY_MAX_DELAY_MS = 3000;

// Thrown when Steam could not be reached, so callers can tell "no answer"
// apart from "not on Steam" and never cache it
export class SteamLookupError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "SteamLookupError";
    this.status = status;
  }
}

const retryDelay = response => {
  const seconds = Number(response?.headers?.get?.("retry-after"));
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, STEAM_RETRY_MAX_DELAY_MS);
  }
  return STEAM_RETRY_DELAY_MS;
};

const fetchSteam = async url => {
  let failure;
  for (let attempt = 1; attempt <= STEAM_FETCH_TRIES; attempt++) {
    let response = null;
    try {
      response = await fetch(url, {
        signal: AbortSignal.timeout(STEAM_FETCH_TIMEOUT_MS),
      });
      if (response.status !== 429 && response.status < 500) return response;
      failure = new SteamLookupError(
        `Steam proxy error: ${response.status}`,
        response.status
      );
    } catch (error) {
      failure = new SteamLookupError(error?.message || "Steam proxy unreachable");
    }
    if (attempt < STEAM_FETCH_TRIES) {
      await new Promise(resolve => setTimeout(resolve, retryDelay(response)));
    }
  }
  throw failure;
};

// UI language, sent so Steam returns descriptions, genres etc. in that language
const getDetailsLanguage = () => i18n.language || "en";

/**
 * Normalize game title for better matching
 * @param {string} title - Game title to normalize
 * @returns {string} Normalized title
 */
const normalizeGameTitle = title => {
  if (!title) return "";
  return title
    .toLowerCase()
    .replace(/[™®©]/g, "") // Remove trademark symbols
    .replace(/[:\-–—]/g, " ") // Replace colons and dashes with spaces
    .replace(
      /\b(edition|remastered|demo|dlc|goty|complete|definitive|enhanced|ultimate|deluxe|premium|gold|standard)\b/gi,
      ""
    ) // Remove edition words
    .replace(/\s+/g, " ") // Normalize whitespace
    .trim();
};

/**
 * Generate search variations for a game title
 * Handles common patterns like "Game Name - Abbreviation"
 * @param {string} title - Original game title
 * @returns {Array<string>} Array of search variations to try
 */
const generateSearchVariations = title => {
  if (!title) return [];

  const variations = [title]; // Start with original

  // Pattern: "Game Name - Abbreviation" (e.g., "Grand Theft Auto V - GTA 5")
  // Try removing everything after the dash
  const dashMatch = title.match(/^(.+?)\s*[-–—]\s*.+$/);
  if (dashMatch) {
    variations.push(dashMatch[1].trim());
  }

  // Pattern: "Game Name: Subtitle"
  // Try removing subtitle
  const colonMatch = title.match(/^(.+?):\s*.+$/);
  if (colonMatch) {
    variations.push(colonMatch[1].trim());
  }

  // Try normalized version
  const normalized = normalizeGameTitle(title);
  if (normalized && normalized !== title.toLowerCase()) {
    variations.push(normalized);
  }

  // Try with all spaces removed (handles "forzahorizon6" vs "forza horizon 6")
  const noSpaces = title.replace(/\s+/g, "");
  if (noSpaces !== title) {
    variations.push(noSpaces);
  }

  // Remove duplicates while preserving order
  return [...new Set(variations)];
};

/**
 * Search for a game by name using Steam Store Search API
 * @param {string} gameName - Name of the game to search for
 * @param {string} apiKey - Steam API Key (not used for store search)
 * @returns {Promise<Object>} Game data with appid
 */
const searchGameSteam = async (gameName, apiKey) => {
  let lookupError = null;
  try {
    // Generate search variations
    const searchVariations = generateSearchVariations(gameName);
    console.log(
      `Generated ${searchVariations.length} search variations:`,
      searchVariations
    );

    const normalizedSearch = normalizeGameTitle(gameName);
    console.log(`Searching Steam for: "${gameName}" (normalized: "${normalizedSearch}")`);

    // Try each search variation until we find results
    for (let i = 0; i < searchVariations.length; i++) {
      const searchTerm = searchVariations[i];
      const encodedSearch = encodeURIComponent(searchTerm);

      console.log(
        `[Attempt ${i + 1}/${searchVariations.length}] Trying: "${searchTerm}"`
      );

      const storeSearchUrl = `${STEAM_STORE_SEARCH_URL}?term=${encodedSearch}`;
      let response;
      try {
        response = await fetchSteam(storeSearchUrl);
      } catch (error) {
        // Steam is busy or down: more variations would only add to the load
        lookupError = error;
        console.log(`Store search failed for: "${searchTerm}"`, error.message);
        break;
      }
      const storeResult = {
        success: response.ok,
        data: response.ok ? await response.json() : null,
      };

      if (storeResult.success) {
        const storeData = storeResult.data;
        console.log(`Search response for "${searchTerm}":`, storeData);

        if (storeData.items && storeData.items.length > 0) {
          console.log(`Found ${storeData.items.length} items from Steam Store Search`);

          // Find best match using normalized titles
          let bestMatch = null;
          let bestScore = 0;

          for (const item of storeData.items) {
            console.log(`Checking item: ${item.name} (type: ${item.type})`);

            const normalizedItemName = normalizeGameTitle(item.name);

            // Exact match gets highest priority
            if (normalizedItemName === normalizedSearch) {
              bestMatch = { appid: item.id, name: item.name };
              console.log(`Found exact match: ${item.name}`);
              break;
            }

            // Calculate similarity score
            const score = calculateSimilarity(normalizedSearch, normalizedItemName);
            console.log(`Similarity score for "${item.name}": ${score}`);
            if (score > bestScore && score > 0.5) {
              // Only consider matches with >50% similarity
              bestScore = score;
              bestMatch = { appid: item.id, name: item.name };
            }
          }

          if (bestMatch) {
            console.log(
              `Steam Store Search found: ${bestMatch.name} (AppID: ${bestMatch.appid}, score: ${bestScore})`
            );
            return bestMatch;
          } else {
            console.log("No suitable match found in store search results");
          }
        } else {
          console.log(`No items returned for search term: "${searchTerm}"`);
        }
      } else {
        console.log(`Store search failed for: "${searchTerm}"`);
      }

      // Small delay between requests to avoid rate limiting
      if (i < searchVariations.length - 1) {
        await new Promise(resolve => setTimeout(resolve, 300));
      }
    }

    if (lookupError) throw lookupError;
    console.log(`No Steam app found for: ${gameName}`);
    return null;
  } catch (error) {
    console.error("Error searching for game on Steam:", error);
    if (error instanceof SteamLookupError) throw error;
    return null;
  }
};

/**
 * Calculate similarity between two strings (simple implementation)
 * @param {string} str1 - First string
 * @param {string} str2 - Second string
 * @returns {number} Similarity score (0-1)
 */
const calculateSimilarity = (str1, str2) => {
  if (str1 === str2) return 1;
  if (!str1 || !str2) return 0;

  // Check if one string contains the other
  if (str1.includes(str2) || str2.includes(str1)) {
    return 0.8;
  }

  // Check if they match when spaces are removed (handles "forzahorizon6" vs "forza horizon 6")
  const str1NoSpaces = str1.replace(/\s+/g, "");
  const str2NoSpaces = str2.replace(/\s+/g, "");
  if (str1NoSpaces === str2NoSpaces) {
    return 0.9;
  }
  if (str1NoSpaces.includes(str2NoSpaces) || str2NoSpaces.includes(str1NoSpaces)) {
    return 0.85;
  }

  // Simple word-based matching
  const words1 = str1.split(" ").filter(w => w.length > 2);
  const words2 = str2.split(" ").filter(w => w.length > 2);

  if (words1.length === 0 || words2.length === 0) return 0;

  let matchCount = 0;
  for (const word1 of words1) {
    if (words2.some(word2 => word2.includes(word1) || word1.includes(word2))) {
      matchCount++;
    }
  }

  return matchCount / Math.max(words1.length, words2.length);
};

/**
 * Get detailed game info from Steam by App ID
 * @param {number} appId - Steam App ID
 * @param {string} apiKey - Steam API Key
 * @returns {Promise<Object>} Detailed game data
 */
const getGameDetailByIdSteam = async (appId, apiKey) => {
  try {
    console.log(`Fetching Steam details for app ID: ${appId}`);

    // Get game details from Steam Store API via proxy
    const url = `${STEAM_APP_DETAILS_URL}?appids=${appId}&lang=${encodeURIComponent(getDetailsLanguage())}`;

    const response = await fetchSteam(url);
    if (!response.ok) {
      throw new Error(`Steam API error: ${response.status}`);
    }

    const data = await response.json();

    console.log("Steam detail response:", data);

    // The proxy can return a stale outer key. Trust the payload's identity,
    // never an unrelated game's data just because its envelope key matches.
    const entries = data && typeof data === "object" ? Object.values(data) : [];
    const match = entries.find(
      entry =>
        entry?.success && entry.data && String(entry.data.steam_appid) === String(appId)
    );
    if (match) return match.data;

    return null;
  } catch (error) {
    console.error("Error getting game details from Steam:", error);
    if (error instanceof SteamLookupError) throw error;
    return null;
  }
};

/**
 * Get game details from Steam
 * @param {string} gameName - Name of the game
 * @param {Object} config - Configuration (apiKey is loaded from electron config)
 * @returns {Promise<Object>} Game details
 */
const getGameDetailsSteam = async (gameName, config) => {
  try {
    console.log(`Fetching Steam data for: ${gameName}`);

    // No API key needed - using proxy endpoints
    // Search for the game
    const searchResult = await searchGameSteam(gameName, null);

    console.log("Steam search result:", searchResult);

    if (!searchResult) {
      console.log(`No Steam results found for: ${gameName}`);
      return null;
    }

    // Get detailed game info
    const gameDetails = await getGameDetailByIdSteam(searchResult.appid, null);

    if (!gameDetails) {
      console.log(
        `No detailed Steam data found for: ${gameName} (${searchResult.appid})`
      );
      return null;
    }

    // Process and format the game data
    const formattedDetails = formatSteamData(gameDetails);

    console.log(`Successfully processed Steam data for: ${gameName}`);

    // Cache the processed game data
    gameApiCache.cacheGame(gameName, formattedDetails, "steam", getDetailsLanguage());

    return formattedDetails;
  } catch (error) {
    console.error("Error getting game details from Steam:", error);
    if (error instanceof SteamLookupError) throw error;
    return null;
  }
};

/**
 * Strip HTML tags from text
 * @param {string} html - HTML text to strip
 * @returns {string} Plain text without HTML tags
 */
const stripHtmlTags = html => {
  if (!html) return "";
  // Create a temporary div element
  const tempDiv = document.createElement("div");
  // Set the HTML content
  tempDiv.innerHTML = html;
  // Return the text content (strips all HTML tags)
  return tempDiv.textContent || tempDiv.innerText || "";
};

/**
 * Clean and format description text by properly handling section headers
 * @param {string} description - Raw description text that may contain section headers
 * @returns {string} Cleaned and formatted description text
 */
const cleanDescriptionText = description => {
  if (!description) return "";

  // First strip HTML tags
  let cleanText = stripHtmlTags(description);

  // Common section headers in game descriptions
  const sectionHeaders = [
    "Overview",
    "Story",
    "Gameplay",
    "Features",
    "System Requirements",
    "Minimum",
    "Recommended",
    "External Links",
    "About This Game",
    "Description",
  ];

  // Replace common section headers with properly formatted versions (with newlines)
  sectionHeaders.forEach(header => {
    // Match the header at the beginning of a line or right after another header
    // This regex looks for the header without proper formatting
    const headerRegex = new RegExp(`(^|\\n)${header}([^\\n]|$)`, "gi");

    // Replace with properly formatted header (with newlines before and after)
    cleanText = cleanText.replace(headerRegex, (match, prefix, suffix) => {
      // If the suffix is not a space or punctuation, we need to add a space
      // This handles cases like "OverviewThe game is..." -> "Overview\nThe game is..."
      if (suffix && !suffix.match(/[\s.,;:]/)) {
        return `${prefix}${header}\n\n${suffix}`;
      }
      return `${prefix}${header}\n\n${suffix}`;
    });
  });

  // Fix any instances where section headers are directly followed by content without spacing
  // This regex looks for capitalized words that might be headers stuck to content
  cleanText = cleanText.replace(
    /([A-Z][a-z]+)([A-Z][a-z]+)(\s|$)/g,
    (match, word1, word2, suffix) => {
      // Check if the first word might be a header
      if (sectionHeaders.some(header => header.toLowerCase() === word1.toLowerCase())) {
        return `${word1}\n\n${word2}${suffix}`;
      }
      return match;
    }
  );

  // Additional cleanup for specific patterns seen in the example
  // Fix "OverviewGameName" pattern
  cleanText = cleanText.replace(/(Overview)([A-Z])/g, "$1\n\n$2");

  // Fix "External LinksWebsite" pattern
  cleanText = cleanText.replace(/(External Links)([A-Z])/g, "$1\n\n$2");

  // Remove any triple or more consecutive newlines
  cleanText = cleanText.replace(/\n{3,}/g, "\n\n");

  return cleanText.trim();
};

/**
 * Parse system requirements from description
 * @param {string} description - Game description that may contain system requirements
 * @returns {Object} Structured system requirements object
 */
const parseSystemRequirements = description => {
  if (!description) return null;

  // Default empty structure
  const requirements = {
    minimum: {
      os: [],
      processor: [],
      memory: [],
      graphics: [],
      directx: [],
      storage: [],
      sound: [],
    },
    recommended: {
      os: [],
      processor: [],
      memory: [],
      graphics: [],
      directx: [],
      storage: [],
      sound: [],
    },
  };

  // Clean the description
  const cleanDescription = stripHtmlTags(description);

  // Look for system requirements section
  const sysReqMatch = cleanDescription.match(/system\s+requirements/i);
  if (!sysReqMatch) return null;

  // Extract minimum requirements
  const minMatch = cleanDescription.match(/minimum[:\s]+(.*?)(?=recommended|\n\n|$)/is);
  if (minMatch && minMatch[1]) {
    const minText = minMatch[1].trim();

    // OS
    const osMatch = minText.match(
      /(?:os|operating system)[:\s]+(.*?)(?=\n|processor|cpu|$)/i
    );
    if (osMatch && osMatch[1]) requirements.minimum.os.push(osMatch[1].trim());

    // Processor
    const procMatch = minText.match(/(?:processor|cpu)[:\s]+(.*?)(?=\n|memory|ram|$)/i);
    if (procMatch && procMatch[1])
      requirements.minimum.processor.push(procMatch[1].trim());

    // Memory
    const memMatch = minText.match(/(?:memory|ram)[:\s]+(.*?)(?=\n|graphics|gpu|$)/i);
    if (memMatch && memMatch[1]) requirements.minimum.memory.push(memMatch[1].trim());

    // Graphics
    const gpuMatch = minText.match(
      /(?:graphics|gpu|video)[:\s]+(.*?)(?=\n|directx|storage|$)/i
    );
    if (gpuMatch && gpuMatch[1]) requirements.minimum.graphics.push(gpuMatch[1].trim());

    // DirectX
    const dxMatch = minText.match(/directx[:\s]+(.*?)(?=\n|storage|$)/i);
    if (dxMatch && dxMatch[1]) requirements.minimum.directx.push(dxMatch[1].trim());

    // Storage
    const storageMatch = minText.match(
      /(?:storage|hard drive|disk space)[:\s]+(.*?)(?=\n|sound|$)/i
    );
    if (storageMatch && storageMatch[1])
      requirements.minimum.storage.push(storageMatch[1].trim());

    // Sound
    const soundMatch = minText.match(/(?:sound|audio)[:\s]+(.*?)(?=\n|$)/i);
    if (soundMatch && soundMatch[1])
      requirements.minimum.sound.push(soundMatch[1].trim());
  }

  // Extract recommended requirements
  const recMatch = cleanDescription.match(/recommended[:\s]+(.*?)(?=\n\n|$)/is);
  if (recMatch && recMatch[1]) {
    const recText = recMatch[1].trim();

    // OS
    const osMatch = recText.match(
      /(?:os|operating system)[:\s]+(.*?)(?=\n|processor|cpu|$)/i
    );
    if (osMatch && osMatch[1]) requirements.recommended.os.push(osMatch[1].trim());

    // Processor
    const procMatch = recText.match(/(?:processor|cpu)[:\s]+(.*?)(?=\n|memory|ram|$)/i);
    if (procMatch && procMatch[1])
      requirements.recommended.processor.push(procMatch[1].trim());

    // Memory
    const memMatch = recText.match(/(?:memory|ram)[:\s]+(.*?)(?=\n|graphics|gpu|$)/i);
    if (memMatch && memMatch[1]) requirements.recommended.memory.push(memMatch[1].trim());

    // Graphics
    const gpuMatch = recText.match(
      /(?:graphics|gpu|video)[:\s]+(.*?)(?=\n|directx|storage|$)/i
    );
    if (gpuMatch && gpuMatch[1])
      requirements.recommended.graphics.push(gpuMatch[1].trim());

    // DirectX
    const dxMatch = recText.match(/directx[:\s]+(.*?)(?=\n|storage|$)/i);
    if (dxMatch && dxMatch[1]) requirements.recommended.directx.push(dxMatch[1].trim());

    // Storage
    const storageMatch = recText.match(
      /(?:storage|hard drive|disk space)[:\s]+(.*?)(?=\n|sound|$)/i
    );
    if (storageMatch && storageMatch[1])
      requirements.recommended.storage.push(storageMatch[1].trim());

    // Sound
    const soundMatch = recText.match(/(?:sound|audio)[:\s]+(.*?)(?=\n|$)/i);
    if (soundMatch && soundMatch[1])
      requirements.recommended.sound.push(soundMatch[1].trim());
  }

  return requirements;
};

/**
 * Extract game features from description
 * @param {string} description - Game description
 * @returns {Array} Array of game features
 */
const extractGameFeatures = description => {
  if (!description) return [];

  const features = [];
  const cleanDescription = stripHtmlTags(description);

  // Look for common feature indicators
  const featureMatches = cleanDescription.match(/features?:?\s*(.*?)(?=\n\n|$)/is);
  if (featureMatches && featureMatches[1]) {
    // Split by bullet points or newlines
    const featureText = featureMatches[1];
    const featureItems = featureText
      .split(/[•\-*\n]+/)
      .filter(item => item.trim().length > 0);

    featureItems.forEach(item => {
      const cleanItem = item.trim();
      if (cleanItem && cleanItem.length > 3) {
        features.push(cleanItem);
      }
    });
  }

  return features;
};

/**
 * Format Steam data for use in the application
 * @param {Object} steamData - Raw Steam data
 * @returns {Object} Formatted Steam data
 */
const formatSteamData = steamData => {
  if (!steamData) return null;

  // Extract screenshots
  const screenshots = [];
  if (steamData.screenshots && Array.isArray(steamData.screenshots)) {
    steamData.screenshots.forEach((screenshot, index) => {
      screenshots.push({
        id: `steam-${steamData.steam_appid}-${index}`,
        image_id: `steam-${steamData.steam_appid}-${index}`,
        url: screenshot.path_full,
        width: 1920,
        height: 1080,
        formatted_url: screenshot.path_full,
      });
    });
  }

  // Extract platforms
  const platforms = [];
  if (steamData.platforms) {
    if (steamData.platforms.windows) platforms.push({ id: 1, name: "Windows" });
    if (steamData.platforms.mac) platforms.push({ id: 2, name: "Mac" });
    if (steamData.platforms.linux) platforms.push({ id: 3, name: "Linux" });
  }

  // Extract genres
  const genres = [];
  if (steamData.genres && Array.isArray(steamData.genres)) {
    steamData.genres.forEach(genre => {
      genres.push({
        id: genre.id,
        name: genre.description,
      });
    });
  }

  // Get clean description - prefer short_description for summary, about_the_game for detailed
  const shortDescription = stripHtmlTags(steamData.short_description || "");
  const aboutTheGame = steamData.about_the_game
    ? stripHtmlTags(steamData.about_the_game)
    : "";
  const fullCleanDescription = steamData.detailed_description
    ? stripHtmlTags(steamData.detailed_description)
    : "";

  // Parse system requirements from PC requirements
  let systemRequirements = null;
  if (steamData.pc_requirements) {
    systemRequirements = {
      minimum: steamData.pc_requirements.minimum
        ? stripHtmlTags(steamData.pc_requirements.minimum)
        : "",
      recommended: steamData.pc_requirements.recommended
        ? stripHtmlTags(steamData.pc_requirements.recommended)
        : "",
    };
  }

  // Extract release date
  let releaseDate = "";
  if (steamData.release_date && steamData.release_date.date) {
    releaseDate = steamData.release_date.date;
  }

  // Extract developers and publishers
  const developers = steamData.developers || [];
  const publishers = steamData.publishers || [];

  // Controller support, from the store field or its category (28 full, 18 partial)
  const categoryIds = (steamData.categories || []).map(category => category.id);
  let controllerSupport = null;
  if (steamData.controller_support === "full" || categoryIds.includes(28)) {
    controllerSupport = "full";
  } else if (steamData.controller_support === "partial" || categoryIds.includes(18)) {
    controllerSupport = "partial";
  }

  // Format the data for the application
  return {
    id: steamData.steam_appid,
    appid: steamData.steam_appid,
    name: steamData.name,
    type: steamData.type,
    summary: shortDescription,
    description: aboutTheGame || shortDescription,
    storyline: null,

    // Store the full description separately
    full_description: fullCleanDescription,

    // Store the raw HTML about_the_game for rich display
    about_the_game: steamData.about_the_game || null,

    // Steam API fields
    cover: steamData.header_image
      ? {
          id: steamData.steam_appid,
          image_id: steamData.steam_appid,
          url: steamData.header_image,
          width: 460,
          height: 215,
          formatted_url: steamData.header_image,
        }
      : null,

    screenshots: screenshots,
    formatted_screenshots: screenshots,
    videos: steamData.movies || [],
    similar_games: [],
    genres: genres,
    platforms: platforms,

    // Additional Steam specific fields
    developers: developers,
    publishers: publishers,
    release_date: releaseDate,
    controller_support: controllerSupport,
    site_detail_url: `https://store.steampowered.com/app/${steamData.steam_appid}`,

    // Structured system requirements
    system_requirements: systemRequirements,

    // Game features
    features: [],

    // Source information
    source: "steam",
  };
};

/**
 * Remove duplicated phrases or sentences from text
 * @param {string} text - Text that may contain duplications
 * @returns {string} Text with duplications removed
 */
const removeDuplicatedPhrases = text => {
  if (!text) return "";

  // Split into sentences or phrases
  const sentences = text.split(/[.!?]\s+/);
  const uniqueSentences = [];
  const seen = new Set();

  for (const sentence of sentences) {
    const trimmed = sentence.trim();
    if (trimmed && !seen.has(trimmed.toLowerCase())) {
      seen.add(trimmed.toLowerCase());
      uniqueSentences.push(trimmed);
    }
  }

  // If we have multiple sentences, join with proper punctuation
  if (uniqueSentences.length > 1) {
    return uniqueSentences.join(". ") + ".";
  }

  // Check for duplicated phrases within a single sentence
  if (uniqueSentences.length === 1) {
    const sentence = uniqueSentences[0];
    const phrases = sentence.split(/,\s+/);
    const uniquePhrases = [];
    const seenPhrases = new Set();

    for (const phrase of phrases) {
      const trimmed = phrase.trim();
      if (trimmed && !seenPhrases.has(trimmed.toLowerCase())) {
        seenPhrases.add(trimmed.toLowerCase());
        uniquePhrases.push(trimmed);
      }
    }

    return uniquePhrases.join(", ");
  }

  return text;
};

const splitList = value =>
  (value || "")
    .split(";")
    .map(item => item.trim())
    .filter(Boolean);

/**
 * Format a LaunchBox games database entry like Steam data, so game pages show
 * it the same way. It has no App ID, screenshots or system requirements.
 * @param {Object} entry - Game from the API's metadata search or lookup
 * @returns {Object|null} Formatted game data
 */
const formatOtherPlatformData = entry => {
  if (!entry?.id) return null;
  const description = entry.description || "";
  return {
    id: `launchbox-${entry.id}`,
    appid: null,
    metadataId: String(entry.id),
    name: entry.title,
    type: "game",
    summary: description,
    description,
    storyline: null,
    full_description: description,
    about_the_game: null,
    cover: entry.cover
      ? { id: entry.id, url: entry.cover, formatted_url: entry.cover }
      : null,
    screenshots: [],
    formatted_screenshots: [],
    videos: [],
    similar_games: [],
    genres: splitList(entry.genres).map(name => ({ id: name, name })),
    platforms: entry.platform ? [{ id: entry.platform, name: entry.platform }] : [],
    platform: entry.platform || null,
    developers: splitList(entry.developer),
    publishers: [],
    release_date: entry.year || "",
    site_detail_url: null,
    system_requirements: null,
    features: [],
    source: "launchbox",
  };
};

/**
 * Search games on every platform, for library games that are not on Steam
 * @param {string} query - Title to search for
 * @returns {Promise<Array>} Matches, each with `match`: exact, prefix or contains
 * @throws {Error} When the search could not be reached, which is not "no matches"
 */
const searchOtherPlatforms = async query => {
  if (!query?.trim()) return [];
  const response = await fetch(
    `${OTHER_PLATFORMS_SEARCH_URL}?q=${encodeURIComponent(query.trim())}`,
    { signal: AbortSignal.timeout(STEAM_FETCH_TIMEOUT_MS) }
  );
  if (!response.ok) throw new Error(`Other platforms search: ${response.status}`);
  const data = await response.json();
  return Array.isArray(data?.games) ? data.games : [];
};

/**
 * Get one game from the LaunchBox games database by its ID
 * @param {string} metadataId - LaunchBox database ID saved on the game
 * @returns {Promise<Object|null>} Formatted game data
 */
const getOtherPlatformGame = async metadataId => {
  if (!/^\d{1,20}$/.test(String(metadataId || ""))) return null;
  try {
    const response = await fetch(`${OTHER_PLATFORMS_GAME_URL}/${metadataId}`, {
      signal: AbortSignal.timeout(STEAM_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    return formatOtherPlatformData(await response.json());
  } catch (error) {
    console.warn("Other platforms lookup failed:", error);
    return null;
  }
};

/**
 * The other-platforms entry whose title is exactly this game's, if any. Only
 * an exact title is used without asking, so a game never gets another's info.
 */
const findOtherPlatformGame = async gameName => {
  const cached = gameApiCache.getCachedGame(gameName, "launchbox");
  if (cached) return cached;
  let matches = [];
  try {
    matches = await searchOtherPlatforms(gameName);
  } catch (error) {
    console.warn("Other platforms search failed:", error);
  }
  const exact = matches.find(entry => entry.match === "exact");
  const formatted = formatOtherPlatformData(exact);
  if (formatted) gameApiCache.cacheGame(gameName, formatted, "launchbox");
  return formatted;
};

/**
 * Get game details from Steam API
 * @param {string} gameName - Name of the game
 * @param {Object} config - `otherPlatforms` also looks beyond Steam when it has
 *   no match, for games in the library
 * @returns {Promise<Object>} Game details from Steam
 */
const getGameDetails = async (gameName, config = {}) => {
  console.log("getGameDetails for:", gameName);

  // Ascendara's own info for games Steam doesn't list or gets wrong
  const curated = curatedGameDetails(findCuratedGame(gameName));
  if (curated) return curated;

  // No API key needed - using proxy endpoints
  console.log("Using Steam proxy endpoints");

  // Check cache first
  let cachedData = gameApiCache.getCachedGame(gameName, "steam", getDetailsLanguage());
  if (cachedData) {
    console.log(`Using cached Steam data for: ${gameName}`);
    // Ensure appid field exists in cached data (migration for old cache)
    if (!cachedData.appid && cachedData.id) {
      cachedData.appid = cachedData.id;
    }
    return cachedData;
  }

  // Get Steam data via proxy
  const gameData = await getGameDetailsSteam(gameName, {
    enabled: true,
  });

  // Cache the data if we found any
  if (gameData) {
    gameApiCache.cacheGame(gameName, gameData, "steam", getDetailsLanguage());
    return gameData;
  }
  if (config.otherPlatforms) {
    const other = await findOtherPlatformGame(gameName);
    if (other) return other;
  }
  console.log(`No game data found for: ${gameName}`);
  return null;
};

/**
 * Format image URL to get the appropriate size
 * @param {string} url - Original image URL from Steam
 * @param {string} size - Size parameter (not used for Steam, kept for compatibility)
 * @returns {string} Formatted image URL
 */
// Busted URLs are remembered so the same image keeps the same URL: a fresh one
// on every call made pages reload (and re-fade) their images on each render.
const formattedImageUrls = new Map();

const formatImageUrl = (url, size = "screenshot_big") => {
  if (!url) return null;
  const cached = formattedImageUrls.get(url);
  if (cached) return cached;

  // Fix protocol-relative URLs (starting with //)
  const absolute = url.startsWith("//") ? `https:${url}` : url;

  // Add cache-busting to fix NEBULA_CACHE_OPERATION_NOT_SUPPORTED error
  // This prevents Chrome/Electron caching issues with Steam's CDN
  const separator = absolute.includes("?") ? "&" : "?";
  const formatted = `${absolute}${separator}_cb=${Date.now()}`;
  formattedImageUrls.set(url, formatted);
  return formatted;
};

// Export the service functions
export default {
  // Main function to get game details from Steam
  getGameDetails,

  // Individual API functions
  getGameDetailsSteam,
  getGameDetailByIdSteam,
  getDetailsLanguage,

  // Games on other platforms (LaunchBox games database)
  searchOtherPlatforms,
  getOtherPlatformGame,
  formatOtherPlatformData,

  // Data formatting
  formatSteamData,

  // Helper functions
  formatImageUrl,
};
