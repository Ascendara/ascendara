import { isUninstalledEntry } from "@/lib/libraryCollection";
import { holdLoad, releaseWhenDecoded } from "@/lib/loadGate";

export const GAME_IMAGE_CACHE_MAX = 300;
export const HERO_IMAGE_CACHE_MAX = 150;
export const LOGO_IMAGE_CACHE_MAX = 200;
export const MAX_CONCURRENT_IMAGE_LOADS = 8;

export class LruMap extends Map {
  constructor(maxSize = GAME_IMAGE_CACHE_MAX) {
    super();
    this.maxSize = maxSize;
  }

  get(key) {
    if (!super.has(key)) return undefined;
    const value = super.get(key);
    super.delete(key);
    super.set(key, value);
    return value;
  }

  set(key, value) {
    if (super.has(key)) {
      super.delete(key);
    } else if (this.size >= this.maxSize) {
      const oldestKey = this.keys().next().value;
      if (oldestKey !== undefined) super.delete(oldestKey);
    }
    return super.set(key, value);
  }
}

// Module-level bounded LRU caches so game artwork survives page switches
// (Library <-> GameScreen) without re-fetching via IPC or growing unboundedly.
// Keyed by game name; values are data URLs (or null when we've confirmed the
// asset doesn't exist).
export const gameImageCache = new LruMap(GAME_IMAGE_CACHE_MAX);
export const headerImageCache = new LruMap(HERO_IMAGE_CACHE_MAX);
export const heroImageCache = new LruMap(HERO_IMAGE_CACHE_MAX);
export const logoImageCache = new LruMap(LOGO_IMAGE_CACHE_MAX);

export const clearGameImageCaches = gameId => {
  gameImageCache.delete(gameId);
  headerImageCache.delete(gameId);
  heroImageCache.delete(gameId);
  logoImageCache.delete(gameId);
};

// Bounded concurrency limiter so large library mounts don't flood IPC with
// hundreds of simultaneous get-game-image calls.
let activeImageLoads = 0;
const imageLoadQueue = [];

const drainImageLoadQueue = () => {
  while (activeImageLoads < MAX_CONCURRENT_IMAGE_LOADS && imageLoadQueue.length > 0) {
    const next = imageLoadQueue.shift();
    activeImageLoads += 1;
    next();
  }
};

export const scheduleImageTask = task =>
  new Promise((resolve, reject) => {
    const run = () => {
      Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          activeImageLoads -= 1;
          drainImageLoadQueue();
        });
    };
    imageLoadQueue.push(run);
    drainImageLoadQueue();
  });

// Shared O(1) subscription hubs for asset and cover update notifications so
// mounted cards don't register hundreds of duplicate listeners on window/IPC.
const assetUpdateSubscribers = new Map();
let unsubscribeElectronAssets = null;

const ensureAssetsSubscription = () => {
  if (unsubscribeElectronAssets) return;
  const sub = globalThis.window?.electron?.onGameAssetsUpdated?.(payload => {
    const gameId = payload?.game;
    if (!gameId) return;
    const callbacks = assetUpdateSubscribers.get(gameId);
    if (!callbacks) return;
    for (const callback of [...callbacks]) {
      callback(payload);
    }
  });
  if (typeof sub === "function") {
    unsubscribeElectronAssets = sub;
  }
};

export const subscribeGameAssetsUpdated = (gameId, callback) => {
  if (!gameId || typeof callback !== "function") return () => {};
  ensureAssetsSubscription();
  let callbacks = assetUpdateSubscribers.get(gameId);
  if (!callbacks) {
    callbacks = new Set();
    assetUpdateSubscribers.set(gameId, callbacks);
  }
  callbacks.add(callback);
  return () => {
    const existing = assetUpdateSubscribers.get(gameId);
    if (!existing) return;
    existing.delete(callback);
    if (existing.size === 0) assetUpdateSubscribers.delete(gameId);
    if (assetUpdateSubscribers.size === 0 && unsubscribeElectronAssets) {
      unsubscribeElectronAssets();
      unsubscribeElectronAssets = null;
    }
  };
};

const coverUpdateSubscribers = new Map();
let coverUpdateListener = null;

const ensureCoverUpdateSubscription = () => {
  if (coverUpdateListener || !globalThis.window?.addEventListener) return;
  coverUpdateListener = event => {
    const detail = event?.detail;
    const gameName = detail?.gameName;
    if (!gameName) return;
    const callbacks = coverUpdateSubscribers.get(gameName);
    if (!callbacks) return;
    for (const callback of [...callbacks]) {
      callback(detail);
    }
  };
  globalThis.window.addEventListener("game-cover-updated", coverUpdateListener);
};

export const subscribeGameCoverUpdated = (gameId, callback) => {
  if (!gameId || typeof callback !== "function") return () => {};
  ensureCoverUpdateSubscription();
  let callbacks = coverUpdateSubscribers.get(gameId);
  if (!callbacks) {
    callbacks = new Set();
    coverUpdateSubscribers.set(gameId, callbacks);
  }
  callbacks.add(callback);
  return () => {
    const existing = coverUpdateSubscribers.get(gameId);
    if (!existing) return;
    existing.delete(callback);
    if (existing.size === 0) coverUpdateSubscribers.delete(gameId);
    if (coverUpdateSubscribers.size === 0 && coverUpdateListener) {
      globalThis.window?.removeEventListener("game-cover-updated", coverUpdateListener);
      coverUpdateListener = null;
    }
  };
};

const toDataUrl = base64 => (base64 ? `data:image/jpeg;base64,${base64}` : null);

// Prefer the portrait grid, then any banner already on disk
const readCoverFromDisk = async gameId => {
  for (const type of ["grid", "hero", undefined]) {
    try {
      const image = toDataUrl(await window.electron.getGameImage(gameId, type));
      if (image) return image;
    } catch (error) {
      console.warn("Could not load game image:", error);
    }
  }
  return null;
};

const resolveGameCover = async (gameId, isCustom) => {
  const onDisk = await readCoverFromDisk(gameId);
  if (onDisk) return onDisk;

  // Same artwork download the game page runs, so covers don't depend on
  // the page having been opened once
  try {
    if (await window.electron.ensureGameAssets(gameId)) {
      const downloaded = await readCoverFromDisk(gameId);
      if (downloaded) return downloaded;
    }
  } catch (error) {
    console.warn("Could not download game artwork:", error);
  }

  // Still nothing: installed games re-download their header, custom and
  // imported games look up SteamGridDB by name
  if (!isCustom) {
    try {
      return toDataUrl(await window.electron.repairGameImage(gameId));
    } catch (error) {
      console.warn("Could not repair game image:", error);
      return null;
    }
  }
  try {
    const { default: sgSvc } = await import("@/services/images/steamGridImageService");
    return sgSvc.pickUrl(await sgSvc.getAssets(gameId), "card") || null;
  } catch {
    return null;
  }
};

// Games that aren't installed have nothing on disk to read or repair
const resolveUninstalledCover = async game => {
  if (game.coverUrl) return game.coverUrl;
  if (game.imgID) {
    try {
      const { default: images } = await import("@/services/images/imageCacheService");
      const url = await images.getImage(game.imgID, {
        priority: "low",
        quality: "high",
      });
      if (url) return url;
    } catch (error) {
      console.warn("Could not load game image:", error);
    }
  }
  try {
    const { default: sgSvc } = await import("@/services/images/steamGridImageService");
    return sgSvc.pickUrl(await sgSvc.getAssets(game.game), "card") || null;
  } catch {
    return null;
  }
};

const pendingCovers = new Map();

// Shared by every library surface so folder previews get the same repair and
// SteamGridDB fallbacks as the main grid, even when no library card mounts
export const loadGameCover = game => {
  const gameId = game?.game || game?.name;
  if (!gameId) return Promise.resolve(null);
  const cached = gameImageCache.get(gameId);
  if (cached) return Promise.resolve(cached);
  // The startup splash waits for covers on the first page (no-op after boot)
  const releaseLoad = holdLoad();
  if (!pendingCovers.has(gameId)) {
    pendingCovers.set(
      gameId,
      scheduleImageTask(() =>
        isUninstalledEntry(game)
          ? resolveUninstalledCover(game)
          : resolveGameCover(gameId, game.isCustom)
      )
        .then(image => {
          if (image) gameImageCache.set(gameId, image);
          return image;
        })
        .finally(() => pendingCovers.delete(gameId))
    );
  }
  const cover = pendingCovers.get(gameId);
  cover.then(
    image => releaseWhenDecoded(releaseLoad, image),
    () => releaseLoad()
  );
  return cover;
};
