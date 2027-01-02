import { useEffect, useState } from "react";

export const STORE_ARTWORK_CACHE_MAX = 256;
export const STORE_DETAILS_CACHE_MAX = 500;
export const STORE_IPC_CONCURRENCY = 6;

const images = new Map();
const pendingArtwork = new Map();
const detailsCache = new Map();
const pendingDetails = new Map();

const activeSubscribers = new Map(); // key -> { store, id, listeners: Set<fn> }
const artworkSubscribers = new Map(); // key -> Set<fn>

let focusListener = null;
let focusRefreshPromise = null;
let artworkWindowListener = null;

// Separate bounded concurrency queues so slow HTTPS artwork downloads cannot
// head-of-line block fast local gameDetails checks.
const createLimiter = maxConcurrent => {
  let active = 0;
  const queue = [];
  const drain = () => {
    while (active < maxConcurrent && queue.length > 0) {
      const next = queue.shift();
      active += 1;
      next();
    }
  };
  return task =>
    new Promise((resolve, reject) => {
      queue.push(() => {
        Promise.resolve()
          .then(task)
          .then(resolve, reject)
          .finally(() => {
            active -= 1;
            drain();
          });
      });
      drain();
    });
};

const scheduleDetailsTask = createLimiter(STORE_IPC_CONCURRENCY);
const scheduleArtworkTask = createLimiter(STORE_IPC_CONCURRENCY);

const lruGet = (cache, key) => {
  if (!cache.has(key)) return undefined;
  const value = cache.get(key);
  cache.delete(key);
  cache.set(key, value);
  return value;
};

const lruSet = (cache, key, value, maxSize) => {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= maxSize) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, value);
};

const detailsEqual = (a, b) => {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (a[key] !== b[key]) return false;
  }
  return true;
};

const fetchGameDetails = (key, store, id) => {
  if (pendingDetails.has(key)) return pendingDetails.get(key);
  const task = scheduleDetailsTask(async () => {
    const result = await globalThis.window.electron.storeAccounts.gameDetails(store, id);
    if (!result.success) throw new Error(result.error);
    return result.data;
  })
    .then(data => {
      const previous = detailsCache.get(key);
      const changed = !detailsEqual(previous, data);
      lruSet(detailsCache, key, data, STORE_DETAILS_CACHE_MAX);
      const entry = activeSubscribers.get(key);
      if (entry) {
        for (const listener of [...entry.listeners]) {
          listener({ data, error: "", changed });
        }
      }
      return data;
    })
    .catch(failure => {
      const entry = activeSubscribers.get(key);
      if (entry) {
        for (const listener of [...entry.listeners]) {
          listener({ error: failure?.message || String(failure), changed: true });
        }
      }
      throw failure;
    })
    .finally(() => {
      pendingDetails.delete(key);
    });
  pendingDetails.set(key, task);
  return task;
};

const fetchGameArtwork = (key, store, id) => {
  if (pendingArtwork.has(key)) return pendingArtwork.get(key);
  const task = scheduleArtworkTask(async () => {
    const result = await globalThis.window.electron.storeAccounts.artwork(store, id);
    if (!result.success) throw new Error(result.error);
    lruSet(images, key, result.data, STORE_ARTWORK_CACHE_MAX);
    return result.data;
  }).finally(() => {
    pendingArtwork.delete(key);
  });
  pendingArtwork.set(key, task);
  return task;
};

const refreshAllActiveGames = () => {
  if (focusRefreshPromise) return focusRefreshPromise;
  const entries = [...activeSubscribers.entries()].map(([key, value]) => ({
    key,
    store: value.store,
    id: value.id,
  }));
  if (!entries.length) return Promise.resolve();
  focusRefreshPromise = Promise.allSettled(
    entries.map(({ key, store, id }) => fetchGameDetails(key, store, id))
  ).finally(() => {
    focusRefreshPromise = null;
  });
  return focusRefreshPromise;
};

const ensureSharedWindowListeners = () => {
  if (!focusListener && globalThis.window?.addEventListener) {
    focusListener = () => {
      void refreshAllActiveGames();
    };
    globalThis.window.addEventListener("focus", focusListener);
  }
  if (!artworkWindowListener && globalThis.window?.addEventListener) {
    artworkWindowListener = event => {
      const detail = event?.detail;
      if (!detail?.key) return;
      const listeners = artworkSubscribers.get(detail.key);
      if (!listeners) return;
      for (const listener of [...listeners]) {
        listener(detail.artwork);
      }
    };
    globalThis.window.addEventListener("store-artwork-updated", artworkWindowListener);
  }
};

const cleanupSharedWindowListeners = () => {
  if (activeSubscribers.size === 0 && focusListener) {
    globalThis.window?.removeEventListener("focus", focusListener);
    focusListener = null;
  }
  if (artworkSubscribers.size === 0 && artworkWindowListener) {
    globalThis.window?.removeEventListener(
      "store-artwork-updated",
      artworkWindowListener
    );
    artworkWindowListener = null;
  }
};

// Shares a changed cover with every card and screen showing this game.
export function updateStoreArtwork(key, artwork) {
  lruSet(images, key, artwork, STORE_ARTWORK_CACHE_MAX);
  globalThis.window?.dispatchEvent(
    new CustomEvent("store-artwork-updated", { detail: { key, artwork } })
  );
}

export function useStoreGame(game, enabled = true) {
  const key = `${game.store}:${game.id}`;
  const [artwork, setArtwork] = useState(() => lruGet(images, key) || {});
  const [details, setDetails] = useState(() => lruGet(detailsCache, key) ?? null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    ensureSharedWindowListeners();

    const onDetailsUpdate = ({ data, error: nextError, changed }) => {
      if (!active) return;
      if (nextError) {
        setError(nextError);
        return;
      }
      setError(prev => (prev ? "" : prev));
      if (changed) {
        setDetails(data);
      } else {
        setDetails(prev => (prev === null ? data : prev));
      }
    };

    let subscriberEntry = activeSubscribers.get(key);
    if (!subscriberEntry) {
      subscriberEntry = { store: game.store, id: game.id, listeners: new Set() };
      activeSubscribers.set(key, subscriberEntry);
    }
    subscriberEntry.listeners.add(onDetailsUpdate);

    const onArtworkUpdate = nextArtwork => {
      if (active) setArtwork(nextArtwork);
    };
    let artListeners = artworkSubscribers.get(key);
    if (!artListeners) {
      artListeners = new Set();
      artworkSubscribers.set(key, artListeners);
    }
    artListeners.add(onArtworkUpdate);

    const cachedDetails = lruGet(detailsCache, key);
    if (cachedDetails !== undefined) {
      setDetails(cachedDetails);
    }
    fetchGameDetails(key, game.store, game.id).catch(() => {});

    const cachedArtwork = lruGet(images, key);
    if (cachedArtwork !== undefined) {
      setArtwork(cachedArtwork);
    } else {
      fetchGameArtwork(key, game.store, game.id)
        .then(value => {
          if (active) setArtwork(value);
        })
        .catch(() => {});
    }

    return () => {
      active = false;
      const currentEntry = activeSubscribers.get(key);
      if (currentEntry) {
        currentEntry.listeners.delete(onDetailsUpdate);
        if (currentEntry.listeners.size === 0) activeSubscribers.delete(key);
      }
      const currentArt = artworkSubscribers.get(key);
      if (currentArt) {
        currentArt.delete(onArtworkUpdate);
        if (currentArt.size === 0) artworkSubscribers.delete(key);
      }
      cleanupSharedWindowListeners();
    };
  }, [enabled, game.store, game.id, key]);

  return { artwork, details, error };
}
