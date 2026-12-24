/**
 * collectionsCloudSync.js
 *
 * Keeps Play Later and the library's folders in sync across devices, so a wiped or
 * new PC gets them back. They live in the owner-only `users/{uid}/private/library`,
 * because /users docs can be read by other members.
 *
 * Works like favoritesCloudSync.js: many screens write these lists to localStorage
 * directly, so this diffs them against its own change log whenever they're saved.
 * Sync is best-effort and never throws into the UI.
 */

import {
  applyEntries,
  mergeEntryLists,
  reconcileLog,
  sameEntries,
  toEntryList,
} from "@/lib/collectionSyncLog";
import { auth, updateCloudCollections } from "../firebase/firebaseService";

const STATE_KEY = "library-collections-sync";
const PUSH_DEBOUNCE_MS = 2000;
const FOCUS_SYNC_MIN_INTERVAL_MS = 2 * 60 * 1000;
const BACKGROUND_SYNC_INTERVAL_MS = 15 * 60 * 1000;
const LOCAL_EVENTS = ["play-later-updated", "library-folders-saved"];

let activeUid = null;
let pushTimer = null;
let backgroundTimer = null;
let lastSyncAt = 0;
let syncInFlight = null;

const saveState = (uid, entries) => {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify({ uid, entries }));
  } catch (error) {
    console.warn("[collectionsCloudSync] Failed to save state:", error?.message);
  }
};

const reconcileLocal = uid => {
  let state = null;
  try {
    state = JSON.parse(localStorage.getItem(STATE_KEY));
  } catch {
    /* start over from what's on this device */
  }
  const known = state?.uid === uid && state.entries;
  const result = reconcileLog(known ? state.entries : {}, !known);
  if (result.changed) saveState(uid, result.entries);
  return result;
};

const runSync = async uid => {
  const localList = toEntryList(reconcileLocal(uid).entries);
  const result = await updateCloudCollections(cloudList => {
    const merged = mergeEntryLists(cloudList, localList);
    return {
      entries: toEntryList(merged),
      changed: !sameEntries(merged, mergeEntryLists(cloudList, [])),
    };
  });
  if (!result.success || activeUid !== uid) {
    return { success: false, restored: false, error: result.error || "cancelled" };
  }

  // Fold in anything changed while the request was in flight, and push it next
  const latest = reconcileLocal(uid);
  const entries = mergeEntryLists(result.entries, toEntryList(latest.entries));
  const applied = applyEntries(entries);
  saveState(uid, entries);
  if (applied.playLater) window.dispatchEvent(new CustomEvent("play-later-updated"));
  if (applied.folders) window.dispatchEvent(new CustomEvent("ascendara:folders-updated"));
  if (latest.changed) schedulePush();

  lastSyncAt = Date.now();
  return { success: true, restored: applied.playLater || applied.folders, error: null };
};

/**
 * Sync Play Later and folders now. Never throws; a no-op when not running.
 * @returns {Promise<{success: boolean, restored: boolean, error: string|null}>}
 *   restored is true when something on this device changed to match the cloud
 */
export const syncCollectionsNow = async () => {
  const uid = activeUid;
  if (!uid || auth?.currentUser?.uid !== uid) {
    return { success: false, restored: false, error: "Not running" };
  }
  if (!syncInFlight) {
    syncInFlight = runSync(uid)
      .catch(error => {
        console.warn("[collectionsCloudSync] Sync failed:", error?.message || error);
        return { success: false, restored: false, error: error?.message };
      })
      .finally(() => {
        syncInFlight = null;
      });
  }
  return syncInFlight;
};

function schedulePush() {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(syncCollectionsNow, PUSH_DEBOUNCE_MS);
}

// Our own writes are already in the log, so only the user's changes schedule a push
const handleLocalChange = () => {
  if (activeUid && reconcileLocal(activeUid).changed) schedulePush();
};

const handleWindowFocus = () => {
  if (Date.now() - lastSyncAt >= FOCUS_SYNC_MIN_INTERVAL_MS) syncCollectionsNow();
};

/**
 * Start syncing for the signed-in user.
 * @param {object} user - Firebase user
 * @param {boolean} hasAscendAccess - Cloud library sync requires Ascend access
 */
export const initializeCollectionsSync = (user, hasAscendAccess) => {
  stopCollectionsSync();
  if (!user?.uid || !hasAscendAccess) return;

  activeUid = user.uid;
  LOCAL_EVENTS.forEach(name => window.addEventListener(name, handleLocalChange));
  window.addEventListener("focus", handleWindowFocus);
  backgroundTimer = setInterval(syncCollectionsNow, BACKGROUND_SYNC_INTERVAL_MS);
  syncCollectionsNow();
};

// Stop syncing (sign-out / lost access). Local lists are left untouched.
export const stopCollectionsSync = () => {
  activeUid = null;
  lastSyncAt = 0;
  clearTimeout(pushTimer);
  clearInterval(backgroundTimer);
  LOCAL_EVENTS.forEach(name => window.removeEventListener(name, handleLocalChange));
  window.removeEventListener("focus", handleWindowFocus);
};
