import { getLibraryIdentityKey } from "./libraryGames.js";

// Games in the library that aren't installed: saved in Play Later, or uninstalled
// with their data kept in History. Store-owned games come from storeLibrary.

const PLAY_LATER_KEY = "play-later-games";
export const SHOW_PLAY_LATER_KEY = "library-showPlayLater";
export const SHOW_HISTORY_KEY = "library-showHistory";

// Play Later shows unless turned off, since those games were saved on purpose.
// History shows only when turned on, since those games were uninstalled on purpose.
export const readCollectionDisplay = () => ({
  playLater: localStorage.getItem(SHOW_PLAY_LATER_KEY) !== "false",
  history: localStorage.getItem(SHOW_HISTORY_KEY) === "true",
});

const TAB_ORDER_KEY = "library-tab-order";
const DEFAULT_TABS = [
  "all",
  "favoritesGallery",
  "cloud",
  "wishlist",
  "playLater",
  "history",
];

// The saved order of the library's sidebar pages, with pages added since it was saved
export function readLibraryTabOrder() {
  let order = null;
  try {
    order = JSON.parse(localStorage.getItem(TAB_ORDER_KEY));
  } catch {
    /* use the default order */
  }
  order = Array.isArray(order) ? [...order] : [...DEFAULT_TABS];
  if (!order.includes("installed"))
    order.splice(order.indexOf("all") + 1, 0, "installed");
  if (!order.includes("hiddenFolders"))
    order.splice(order.indexOf("installed") + 1, 0, "hiddenFolders");
  // Saved orders from before the wishlist tab get it next to the cloud tab
  if (!order.includes("wishlist")) {
    const after = order.indexOf("cloud") + 1 || order.indexOf("favoritesGallery") + 1;
    order.splice(after || order.length, 0, "wishlist");
  }
  // The Installed page replaced a filter; people who had it on open the library there
  if (localStorage.getItem("library-installedOnly") === "true") {
    order = ["installed", ...order.filter(id => id !== "installed")];
    try {
      localStorage.setItem(TAB_ORDER_KEY, JSON.stringify(order));
    } catch (error) {
      console.error("Error saving library page order:", error);
      return order;
    }
  }
  localStorage.removeItem("library-installedOnly");
  return order;
}

export function readPlayLater() {
  try {
    const value = JSON.parse(localStorage.getItem(PLAY_LATER_KEY) || "[]");
    return Array.isArray(value) ? value.filter(game => game?.game) : [];
  } catch {
    return [];
  }
}

const savePlayLater = games => {
  try {
    localStorage.setItem(PLAY_LATER_KEY, JSON.stringify(games));
  } catch (error) {
    console.error("Error saving Play Later:", error);
    return;
  }
  window.dispatchEvent(new CustomEvent("play-later-updated"));
};

export function removeFromPlayLater(gameName) {
  savePlayLater(readPlayLater().filter(game => game.game !== gameName));
  localStorage.removeItem(`play-later-image-${gameName}`);
}

// The game keeps its place in Play Later until the download has become an install,
// so a canceled download doesn't lose it
export function markPlayLaterDownload(gameName) {
  savePlayLater(
    readPlayLater().map(game =>
      game.game === gameName ? { ...game, downloadStarted: true } : game
    )
  );
}

const isFullyInstalled = game => {
  const data = game.downloadingData;
  return !(
    game._isDownloading ||
    data?.downloading ||
    data?.extracting ||
    data?.updating ||
    data?.verifying ||
    data?.stopped ||
    data?.error ||
    data?.verifyError?.length
  );
};

// Drops the Play Later games whose download has finished installing
export function pruneInstalledPlayLater(records) {
  const games = readPlayLater();
  if (!games.some(game => game.downloadStarted)) return;
  const installed = new Set(records.filter(isFullyInstalled).map(getLibraryIdentityKey));
  for (const game of games) {
    if (game.downloadStarted && installed.has(getLibraryIdentityKey(game)))
      removeFromPlayLater(game.game);
  }
}

// `taken` are games already shown some other way: installed, queued or store-owned
export function collectionEntries({ playLater = [], history = [], display, taken = [] }) {
  const seen = new Set(taken.map(getLibraryIdentityKey));
  const entries = [];
  const add = (game, collection) => {
    const identity = getLibraryIdentityKey(game);
    if (!identity || seen.has(identity)) return;
    seen.add(identity);
    const entry = { ...game, _collection: collection };
    entry._storeKey = `${collection}:${identity}`;
    delete entry._isDeleted;
    entries.push(entry);
  };
  if (display.playLater) playLater.forEach(game => add(game, "playLater"));
  if (display.history) history.forEach(game => add(game, "history"));
  return entries;
}

// The game record a collection entry was made from
export function collectionSource(entry) {
  const game = { ...entry };
  for (const key of ["_collection", "_storeKey", "downloadStarted"]) delete game[key];
  return game;
}

// On this PC: installed or added, or installed through its connected store. Folders
// and downloads in progress count; queued downloads don't.
export const isInstalledGame = game =>
  !game._collection &&
  !game._isQueued &&
  (!game._isStoreOwned || Boolean(game.installed));

// A game added by hand without an executable is only tracked: it has no folder to open
export const hasGameFolder = game =>
  !game.isCustom || Boolean(game.executable || game.installPath);

// The library's source filter options, in the order they're listed
export const LIBRARY_SOURCES = [
  "ascendara",
  "steam",
  "epic",
  "gog",
  "ubisoft",
  "battlenet",
  "hydra",
  "playnite",
  "custom",
];

// Where a game came from: the launcher it was imported from, the store account that
// owns it, Ascendara's own downloads, or "custom" for games added by hand
export const gameSource = game =>
  game.launcher ||
  (game._isStoreOwned && game.store) ||
  (game.isCustom ? "custom" : "ascendara");

// Not an Ascendara install: it has no install of its own to check for updates or covers
export const isUninstalledEntry = game =>
  Boolean(game?._collection || game?._isStoreOwned);

// What a folder shows: its installed games, plus the remembered ones that are in the
// library without being installed. Anything else it remembers stays out of sight.
export function resolveFolderItems(items, entries = []) {
  const byIdentity = new Map(entries.map(entry => [getLibraryIdentityKey(entry), entry]));
  return (items || []).flatMap(item => {
    if (!item._missing) return [item];
    const entry = byIdentity.get(getLibraryIdentityKey(item));
    return entry ? [entry] : [];
  });
}
