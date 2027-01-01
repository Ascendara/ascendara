const registeredPreloads = [];

/**
 * Register a lazy page preload callback so it is warmed after boot instead of
 * competing with initial paint and Home data loading.
 */
export function registerPagePreload(preload) {
  if (typeof preload === "function" && !registeredPreloads.includes(preload)) {
    registeredPreloads.push(preload);
  }
  return preload;
}

export function getRegisteredPagePreloads() {
  return [...registeredPreloads];
}

/**
 * Deduplicate concurrent calls to a lazy chunk loader and clear on failure so
 * transient errors can retry on later navigation.
 */
export function memoizeChunkLoad(load) {
  let pending = null;
  return () => {
    if (!pending) {
      pending = Promise.resolve()
        .then(load)
        .catch(error => {
          pending = null;
          throw error;
        });
    }
    return pending;
  };
}

/**
 * Warm lazy page chunks one by one after boot completes, yielding to the main
 * thread via requestIdleCallback (or setTimeout fallback) between chunks.
 * Returns a cancel function to stop scheduling further preloads.
 */
export function scheduleDeferredPagePreloads(
  preloads = registeredPreloads,
  waitForReady = () => Promise.resolve(),
  { idleTimeoutMs = 2000, fallbackDelayMs = 150 } = {}
) {
  let cancelled = false;
  let idleHandle = null;
  let timerHandle = null;
  const queue = Array.isArray(preloads) ? [...preloads] : [];
  let index = 0;

  const scheduleStep = callback => {
    if (cancelled) return;
    if (typeof globalThis.requestIdleCallback === "function") {
      idleHandle = globalThis.requestIdleCallback(
        () => {
          idleHandle = null;
          if (!cancelled) callback();
        },
        { timeout: idleTimeoutMs }
      );
      return;
    }
    timerHandle = setTimeout(() => {
      timerHandle = null;
      if (!cancelled) callback();
    }, fallbackDelayMs);
  };

  const runNext = () => {
    if (cancelled || index >= queue.length) return;
    const preload = queue[index++];
    Promise.resolve()
      .then(() => preload())
      .catch(() => {})
      .finally(() => {
        if (!cancelled && index < queue.length) {
          scheduleStep(runNext);
        }
      });
  };

  Promise.resolve()
    .then(() => waitForReady())
    .then(() => {
      if (!cancelled && queue.length > 0) {
        scheduleStep(runNext);
      }
    })
    .catch(() => {});

  return () => {
    cancelled = true;
    if (idleHandle !== null && typeof globalThis.cancelIdleCallback === "function") {
      globalThis.cancelIdleCallback(idleHandle);
      idleHandle = null;
    }
    if (timerHandle !== null) {
      clearTimeout(timerHandle);
      timerHandle = null;
    }
  };
}
