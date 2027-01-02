export const DEFAULT_PROFILE_COVER_CONCURRENCY = 6;

const toCoverDataUrl = base64 => (base64 ? `data:image/jpeg;base64,${base64}` : null);

/**
 * Splits games (in display order) into instant cache hits and uncached IDs.
 */
export function getCachedProfileCovers(games, cache) {
  const cached = {};
  const missing = [];
  const seen = new Set();

  for (const game of games || []) {
    const gameId = game?.game || game?.name;
    if (!gameId || seen.has(gameId)) continue;
    seen.add(gameId);

    const hit = cache?.get(gameId);
    if (hit) {
      cached[gameId] = hit;
    } else {
      missing.push(gameId);
    }
  }

  return { cached, missing };
}

/**
 * Bounded-concurrency progressive cover loader for Profile game tiles.
 * Enqueued game IDs check `cache` first, fetch uncached covers with bounded
 * parallelism, populate `cache`, and flush results progressively in microtask
 * batches so above-the-fold tiles paint immediately without re-render storms.
 */
export function createProfileCoverLoader({
  fetchImage,
  cache,
  concurrency = DEFAULT_PROFILE_COVER_CONCURRENCY,
  onBatch,
}) {
  const limit = Math.max(1, Number(concurrency) || DEFAULT_PROFILE_COVER_CONCURRENCY);
  const queue = [];
  const queuedOrDone = new Set();
  let inFlight = 0;
  let cancelled = false;
  let pendingUpdates = null;
  let flushScheduled = false;

  const flush = () => {
    flushScheduled = false;
    if (cancelled || !pendingUpdates) {
      pendingUpdates = null;
      return;
    }
    const batch = pendingUpdates;
    pendingUpdates = null;
    onBatch?.(batch);
  };

  const scheduleUpdate = (gameId, dataUrl) => {
    if (cancelled || !dataUrl) return;
    if (!pendingUpdates) pendingUpdates = {};
    pendingUpdates[gameId] = dataUrl;
    if (!flushScheduled) {
      flushScheduled = true;
      queueMicrotask(flush);
    }
  };

  const pump = () => {
    while (!cancelled && inFlight < limit && queue.length > 0) {
      const gameId = queue.shift();
      const cachedUrl = cache?.get(gameId);
      if (cachedUrl) {
        scheduleUpdate(gameId, cachedUrl);
        continue;
      }

      inFlight += 1;
      Promise.resolve()
        .then(() => fetchImage(gameId))
        .then(imageBase64 => {
          if (cancelled || !imageBase64) return;
          const existing = cache?.get(gameId);
          const dataUrl = existing || toCoverDataUrl(imageBase64);
          if (dataUrl) {
            if (!existing && cache) cache.set(gameId, dataUrl);
            scheduleUpdate(gameId, dataUrl);
          }
        })
        .catch(error => {
          if (!cancelled) {
            console.error("[Profile] game cover load failed", error);
          }
        })
        .finally(() => {
          inFlight -= 1;
          if (!cancelled) pump();
        });
    }
  };

  return {
    enqueue(gameIds) {
      if (cancelled || !gameIds) return;
      for (const gameId of gameIds) {
        if (!gameId || queuedOrDone.has(gameId)) continue;
        queuedOrDone.add(gameId);
        const cachedUrl = cache?.get(gameId);
        if (cachedUrl) {
          scheduleUpdate(gameId, cachedUrl);
        } else {
          queue.push(gameId);
        }
      }
      pump();
    },
    cancel() {
      cancelled = true;
      queue.length = 0;
      pendingUpdates = null;
    },
  };
}
