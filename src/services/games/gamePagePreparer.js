/**
 * Resolves everything the download page shows up top (game info, artwork
 * overrides, SteamGridDB art, the index cover) and preloads the chosen images
 * before the page opens, so its artwork appears once instead of swapping in.
 */
import artworkOverrideService from "../images/artworkOverrideService";
import steamGridImageService from "../images/steamGridImageService";
import imageCacheService from "../images/imageCacheService";
import steamService from "./gameInfoService";
import { findGameDetails } from "../../lib/steamMatch";

// Longest a click waits before opening the page with whatever is ready
const PREPARE_TIMEOUT_MS = 2500;
const COVER_IMAGE_TIMEOUT_MS = 2000;
// The banner is a large screenshot; past this it fades in on the page instead
const BANNER_IMAGE_TIMEOUT_MS = 1000;
const ENTRY_TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 60;

// key -> { promise, result, preparePromise, timedOut, at }
const entries = new Map();

const normalizeSteamAppId = value => {
  if (typeof steamService.normalizeSteamAppId === "function") {
    return steamService.normalizeSteamAppId(value);
  }
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d{1,11}$/.test(trimmed)) return null;
    const numeric = Number(trimmed);
    return Number.isSafeInteger(numeric) && numeric > 0 ? String(numeric) : null;
  }
  return null;
};

const steamPortraitCoverUrl = appId =>
  steamService.formatImageUrl(
    `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/library_600x900.jpg`,
    "cover_big"
  );

// Includes the language so switching it doesn't reuse game info in the old one
const keyFor = game =>
  `${steamService.getDetailsLanguage()}::${game?.gameID || ""}::${game?.game || ""}::${game?.imgID || ""}`;

const settle = (promise, fallback = null) =>
  Promise.resolve(promise).then(
    value => value ?? fallback,
    () => fallback
  );

// URLs already loaded and decoded this session, so the page can show them
// without any fade-in, however many times it renders or remounts
const readyImages = new Set();

export const isImageReady = url => !!url && readyImages.has(url);
export const markImageReady = url => {
  if (url) readyImages.add(url);
};

const preloadImageWithStatus = (url, timeoutMs) =>
  new Promise(resolve => {
    if (!url) return resolve("error");
    if (readyImages.has(url)) return resolve("loaded");
    const img = new Image();
    let settled = false;
    const finish = status => {
      if (settled) return;
      settled = true;
      resolve(status);
    };
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    timer?.unref?.();
    img.onload = () => {
      clearTimeout(timer);
      // Decoding up front keeps the first paint from stalling on the image
      Promise.resolve(img.decode?.())
        .catch(() => {})
        .then(() => {
          // Still recorded when it finishes after the timeout
          readyImages.add(url);
          finish("loaded");
        });
    };
    img.onerror = () => {
      clearTimeout(timer);
      finish("error");
    };
    img.src = url;
  });

const preloadImage = (url, timeoutMs) =>
  preloadImageWithStatus(url, timeoutMs).then(status => status === "loaded");

const loadIndexImage = async game => {
  if (game.imgID) return imageCacheService.getImage(game.imgID);
  // Custom-source games have no imgID, so their banner comes from SteamGridDB
  if (!game.game) return null;
  const assets =
    steamGridImageService.peek(game.game) ||
    (await steamGridImageService.getAssets(game.game));
  return steamGridImageService.pickUrl(assets, "hero");
};

// A cached answer is used right away and refreshed in the background, so a
// round trip to the API only holds the page the first time a game is opened
const resolveOverride = async (game, cachedOverride) => {
  if (!game.gameID || game.privateSource) return null;
  if (cachedOverride !== undefined) {
    artworkOverrideService.fetch(game.gameID).catch(() => {});
    return cachedOverride;
  }
  return settle(artworkOverrideService.fetch(game.gameID));
};

// Steam could not be reached: the page offers a retry instead of "not found"
const STEAM_FAILED = Symbol("steamFailed");

const resolveGamePage = async game => {
  const usesOverrides = !!(game.gameID && !game.privateSource);
  const cachedOverride = usesOverrides
    ? artworkOverrideService.peek(game.gameID)
    : undefined;
  const overridePromise = resolveOverride(game, cachedOverride);
  const steamAppId = normalizeSteamAppId(game.steamAppId);
  const lookupSteam = steamAppId
    ? name =>
        steamService.getGameDetails(name, name === game.game ? { steamAppId } : undefined)
    : steamService.getGameDetails;

  const steamPromise = game.game
    ? findGameDetails(game.game, lookupSteam).catch(error => {
        console.error("Steam lookup failed:", error);
        return STEAM_FAILED;
      })
    : Promise.resolve(null);
  const indexImagePromise = settle(loadIndexImage(game));

  // Pipeline banner preloading immediately once override + steam (and
  // indexImage only when needed) settle, instead of waiting on cover lookups.
  const bannerPreloadPromise = (async () => {
    const override = await overridePromise;
    if (override?.heroUrl) {
      return preloadImage(override.heroUrl, BANNER_IMAGE_TIMEOUT_MS);
    }
    const steamResult = await steamPromise;
    const steamData = steamResult === STEAM_FAILED ? null : steamResult;
    const screenshot = steamData?.screenshots?.[0]
      ? steamService.formatImageUrl(steamData.screenshots[0].url, "screenshot_huge")
      : null;
    const banner = screenshot || (await indexImagePromise);
    return preloadImage(banner, BANNER_IMAGE_TIMEOUT_MS);
  })();

  // Start cover resolution/preloading at t=0:
  // - Cached override gridUrl -> preload directly, skip Steam/SGDB.
  // - Cached SGDB cover -> preload in parallel with overridePromise.
  // - Known steamAppId -> preload Steam's official 600x900 portrait cover
  //   directly from Steam CDN (avoiding the slow 2-step throttled SteamGridDB
  //   lookup); fall back to SteamGridDB if Steam returns an image error (404).
  // - Otherwise -> start SteamGridDB getCover() in parallel with overridePromise
  //   and preload as soon as the cover URL resolves.
  const cachedSgdbCover =
    !cachedOverride?.gridUrl && game.game
      ? steamGridImageService.peekCover?.(game.game)
      : undefined;
  const steamPortraitUrl =
    !cachedOverride?.gridUrl && !cachedSgdbCover && steamAppId
      ? steamPortraitCoverUrl(steamAppId)
      : null;
  const steamPortraitPreload = steamPortraitUrl
    ? preloadImageWithStatus(steamPortraitUrl, COVER_IMAGE_TIMEOUT_MS)
    : null;
  const cachedCoverPreload = cachedOverride?.gridUrl
    ? preloadImage(cachedOverride.gridUrl, COVER_IMAGE_TIMEOUT_MS)
    : cachedSgdbCover
      ? preloadImage(cachedSgdbCover, COVER_IMAGE_TIMEOUT_MS)
      : null;
  const gridCoverPromise =
    cachedOverride?.gridUrl || cachedSgdbCover || steamPortraitUrl || !game.game
      ? Promise.resolve(null)
      : settle(steamGridImageService.getCover(game.game));

  const coverPromise = (async () => {
    const override = await overridePromise;
    if (override?.gridUrl) {
      await (override.gridUrl === cachedOverride?.gridUrl
        ? cachedCoverPreload
        : preloadImage(override.gridUrl, COVER_IMAGE_TIMEOUT_MS));
      return override.gridUrl;
    }
    if (cachedSgdbCover) {
      await cachedCoverPreload;
      return cachedSgdbCover;
    }
    if (steamPortraitUrl) {
      const status = await steamPortraitPreload;
      if (status !== "error") {
        return steamPortraitUrl;
      }
      // Older Steam title without a 600x900 library capsule: fall back to SGDB
      const sgdbCover = game.game
        ? await settle(steamGridImageService.getCover(game.game))
        : null;
      if (sgdbCover) {
        await preloadImage(sgdbCover, COVER_IMAGE_TIMEOUT_MS);
        return sgdbCover;
      }
    } else {
      const sgdbCover = await gridCoverPromise;
      if (sgdbCover) {
        await preloadImage(sgdbCover, COVER_IMAGE_TIMEOUT_MS);
        return sgdbCover;
      }
    }
    const steamResult = await steamPromise;
    const steamData = steamResult === STEAM_FAILED ? null : steamResult;
    const steamCover = steamData?.cover
      ? steamService.formatImageUrl(steamData.cover.url, "cover_big")
      : null;
    if (steamCover) {
      await preloadImage(steamCover, COVER_IMAGE_TIMEOUT_MS);
    }
    return null;
  })();

  const [override, steamResult, indexImage, coverGridUrl] = await Promise.all([
    overridePromise,
    steamPromise,
    indexImagePromise,
    coverPromise,
    bannerPreloadPromise,
  ]);

  const steamFailed = steamResult === STEAM_FAILED;
  const steamData = steamFailed ? null : steamResult;

  return {
    key: keyFor(game),
    usesOverrides,
    override: override || null,
    steamData: steamData || null,
    steamFailed,
    cachedImage: indexImage || null,
    coverGridUrl: coverGridUrl || null,
  };
};

const prune = () => {
  const now = Date.now();
  for (const [key, entry] of entries) {
    if (entry.result && now - entry.at > ENTRY_TTL_MS) entries.delete(key);
  }
  while (entries.size > MAX_ENTRIES) {
    entries.delete(entries.keys().next().value);
  }
};

const start = game => {
  const key = keyFor(game);
  const existing = entries.get(key);
  if (existing && (!existing.result || Date.now() - existing.at < ENTRY_TTL_MS)) {
    return existing;
  }
  const entry = {
    promise: null,
    result: null,
    preparePromise: null,
    timedOut: false,
    at: Date.now(),
  };
  entry.promise = resolveGamePage(game)
    .then(result => {
      entry.result = result;
      entry.timedOut = false;
      entry.at = Date.now();
      // A failed Steam lookup is not kept: the next open asks again
      if (result.steamFailed && entries.get(key) === entry) entries.delete(key);
      return result;
    })
    .catch(error => {
      console.error("Failed to prepare game page:", error);
      entries.delete(key);
      return null;
    });
  entries.set(key, entry);
  prune();
  return entry;
};

const gamePagePreparer = {
  /** The finished preparation for a game, or null if it isn't ready yet. */
  peek(game) {
    if (!game) return null;
    const entry = entries.get(keyFor(game));
    return entry?.result && Date.now() - entry.at < ENTRY_TTL_MS ? entry.result : null;
  },

  /**
   * True when an in-flight preparation already exceeded PREPARE_TIMEOUT_MS so
   * the destination page renders progressively instead of waiting a second time.
   */
  hasTimedOut(game) {
    if (!game) return false;
    const entry = entries.get(keyFor(game));
    return Boolean(entry && !entry.result && entry.timedOut);
  },

  /** The still-in-flight preparation promise for a game, or null. */
  pending(game) {
    if (!game) return null;
    const entry = entries.get(keyFor(game));
    return entry && !entry.result ? entry.promise : null;
  },

  /** Starts preparing in the background, e.g. when a card is hovered. */
  prefetch(game) {
    if (game?.game || game?.gameID) start(game);
  },

  /**
   * Resolves once the page is ready, or after a short ceiling so a slow
   * network never blocks opening a game. Resolves null on timeout or failure.
   * Subsequent calls for the same timed-out preparation return null immediately
   * instead of starting a second timeout window.
   */
  prepare(game) {
    if (!game?.game && !game?.gameID) return Promise.resolve(null);
    const entry = start(game);
    if (entry.result && Date.now() - entry.at < ENTRY_TTL_MS) {
      return Promise.resolve(entry.result);
    }
    if (!entry.preparePromise) {
      entry.preparePromise = new Promise(resolve => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          entry.timedOut = true;
          resolve(null);
        }, PREPARE_TIMEOUT_MS);
        timer?.unref?.();
        entry.promise.then(result => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(result);
        });
      });
    }
    return entry.preparePromise;
  },

  matches(result, game) {
    return !!result && result.key === keyFor(game);
  },
};

export default gamePagePreparer;
