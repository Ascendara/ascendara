// Keeps the startup splash up until the first page has its data and images
// on screen, so the app is revealed finished instead of filling in (or
// refreshing with a newer index) right after the logo animation.
//
// Anything still loading for the first page takes a hold; the splash leaves
// once every hold is released and nothing new has started for a short while.
// Once boot is over, holds are no-ops so later navigation is unaffected.

import { usesOfficialIndex } from "@/lib/combinedSources";

// Quiet period after the last hold is released, so work kicked off by the
// render that released it (cards mounting, section effects) can take a hold.
const SETTLE_MS = 120;
// Never keep the splash up longer than this, however slow the network is.
const MAX_WAIT_MS = 10000;
// How long boot waits for the launch index sync before giving up on it. A sync
// that outlasts this lands after the app is showing and reloads every cover in
// front of the user, so wait for it to finish; this only bounds a stalled
// network (the request itself times out after 60s).
const INDEX_SYNC_WAIT_MS = 30000;

let pending = 0;
let armed = false;
let done = false;
let settleTimer = null;
let maxWaitTimer = null;
let resolveReady = null;
const ready = new Promise(resolve => {
  resolveReady = resolve;
});
let bootIndexSync = null;

const finish = () => {
  if (done) return;
  done = true;
  clearTimeout(settleTimer);
  clearTimeout(maxWaitTimer);
  settleTimer = null;
  maxWaitTimer = null;
  resolveReady();
};

const scheduleCheck = () => {
  clearTimeout(settleTimer);
  if (!armed || done || pending > 0) return;
  settleTimer = setTimeout(() => {
    // Two frames: let the last update commit and paint before revealing it.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (pending === 0) finish();
      })
    );
  }, SETTLE_MS);
};

/** Delay the end of boot until the returned release function is called. */
export function holdLoad() {
  if (done) return () => {};
  pending++;
  clearTimeout(settleTimer);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    pending--;
    scheduleCheck();
  };
}

/** Release a hold once `url` has been fetched and decoded, so it paints immediately. */
export function releaseWhenDecoded(release, url) {
  if (!url || done) return release();
  const img = new Image();
  img.src = url;
  (img.decode ? img.decode() : Promise.resolve()).catch(() => {}).finally(release);
}

/** Resolves once the first page is ready (or MAX_WAIT_MS has passed). */
export function whenBootReady() {
  if (!armed) {
    armed = true;
    maxWaitTimer = setTimeout(finish, MAX_WAIT_MS);
    scheduleCheck();
  }
  return ready;
}

/** Resolves when boot is over, without asking it to finish. */
export const afterBoot = () => ready;

async function hasExistingLocalIndex(settings) {
  if (!settings?.usingLocalIndex || !settings?.localIndex) return false;
  if (typeof window.electron?.getLocalRefreshProgress !== "function") return false;
  try {
    const progress = await window.electron.getLocalRefreshProgress(settings.localIndex);
    return Boolean(progress?.status === "completed" || progress?.lastSuccessfulTimestamp);
  } catch {
    return false;
  }
}

/**
 * Start the launch-time community index sync during boot.
 * When a completed local index already exists on disk, Home mounts immediately
 * from the local copy while the sync runs in the background (and AutomaticIndexRefresher
 * picks up the in-flight promise via takeBootIndexSync(), with any update firing
 * "index-refreshed"). When no local index exists yet, wait up to INDEX_SYNC_WAIT_MS
 * so the initial screen isn't empty.
 */
export async function syncIndexDuringBoot(settings) {
  if (settings?.backgroundIndexSync === false || !usesOfficialIndex(settings)) {
    return null;
  }
  const hasLocal = await hasExistingLocalIndex(settings);
  bootIndexSync = window.electron.syncCommunityIndex().catch(error => ({
    success: false,
    error: error?.message || String(error),
  }));
  if (hasLocal) {
    return null;
  }
  let waitTimer = null;
  try {
    return await Promise.race([
      bootIndexSync,
      new Promise(resolve => {
        waitTimer = setTimeout(() => resolve(null), INDEX_SYNC_WAIT_MS);
      }),
    ]);
  } finally {
    clearTimeout(waitTimer);
  }
}

/** The boot-time sync, handed out once so the background refresher reuses it. */
export function takeBootIndexSync() {
  const sync = bootIndexSync;
  bootIndexSync = null;
  return sync;
}
