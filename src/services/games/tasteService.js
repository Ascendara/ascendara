// For You: what is remembered about someone's taste, and the games it is read from.
// Everything is kept in localStorage on this PC and is never sent anywhere.

import { displayPlayTime } from "@/lib/playTime";
import { tasteKey, titleOf } from "@/lib/tasteEngine";
import { readPlayLater } from "@/lib/libraryCollection";
import installedGamesService from "@/services/library/installedGamesService";

const TASTE_KEY = "for-you-taste";
const MAX_FEEDBACK = 300;

export const EMPTY_TASTE = Object.freeze({
  likes: [],
  dislikes: [],
  hidden: [],
  likedGenres: [],
  avoidedGenres: [],
  // Games that stay in the library but don't shape the page
  excluded: [],
  sources: { installed: true, saved: true, stores: true },
});

const list = value => (Array.isArray(value) ? value : []);
const strings = value => list(value).filter(item => typeof item === "string");
const games = value => list(value).filter(item => titleOf(item));

export function readTaste() {
  try {
    const saved = JSON.parse(localStorage.getItem(TASTE_KEY) || "null") || {};
    return {
      likes: games(saved.likes),
      dislikes: games(saved.dislikes),
      hidden: games(saved.hidden),
      likedGenres: strings(saved.likedGenres),
      avoidedGenres: strings(saved.avoidedGenres),
      excluded: strings(saved.excluded),
      sources: { ...EMPTY_TASTE.sources, ...(saved.sources || {}) },
    };
  } catch {
    return EMPTY_TASTE;
  }
}

export function writeTaste(taste) {
  try {
    localStorage.setItem(TASTE_KEY, JSON.stringify(taste));
  } catch (error) {
    console.error("[ForYou] Could not save taste:", error);
  }
}

// Only what the engine needs, not the whole catalog entry with its links
const remember = game => ({
  game: titleOf(game),
  gameID: game.gameID || null,
  steamAppId: game.steamAppId || null,
  category: list(game.category),
  size: game.size || null,
});

const without = (items, key) => items.filter(item => tasteKey(item) !== key);

/** @param {"like"|"dislike"|"hide"|"clear"} kind */
export function withFeedback(taste, game, kind) {
  const key = tasteKey(game);
  const next = {
    ...taste,
    likes: without(taste.likes, key),
    dislikes: without(taste.dislikes, key),
    hidden: without(taste.hidden, key),
  };
  const field = { like: "likes", dislike: "dislikes", hide: "hidden" }[kind];
  if (field) next[field] = [remember(game), ...next[field]].slice(0, MAX_FEEDBACK);
  return next;
}

/** Forget all feedback and stop reading the games that are here right now. */
export const startFresh = (taste, signals) => ({
  ...EMPTY_TASTE,
  sources: taste.sources,
  excluded: signals.map(signal => signal.key),
});

export const hasFeedback = taste =>
  [
    taste.likes,
    taste.dislikes,
    taste.hidden,
    taste.likedGenres,
    taste.avoidedGenres,
  ].some(items => items.length > 0);

function readFavorites() {
  try {
    const names = JSON.parse(localStorage.getItem("game-favorites") || "[]");
    const meta = JSON.parse(localStorage.getItem("game-favorites-meta") || "{}");
    return strings(names).map(game => ({ ...(meta?.[game] || {}), game }));
  } catch {
    return [];
  }
}

const later = (a, b) =>
  (Date.parse(b) || Number(b) || 0) > (Date.parse(a) || Number(a) || 0) ? b : a;

/** Every game someone has, played or saved, merged so each appears once. */
export async function loadTasteSignals() {
  const [installed, custom, stores] = await Promise.all([
    installedGamesService.getInstalledGames().catch(() => []),
    Promise.resolve(window.electron.getCustomGames?.()).catch(() => []),
    Promise.resolve(window.electron.storeAccounts?.state?.()).catch(() => null),
  ]);

  const signals = new Map();
  const add = (game, flags) => {
    const key = tasteKey(game);
    if (!key) return;
    const previous = signals.get(key) || { key, game: titleOf(game) };
    signals.set(key, {
      ...previous,
      ...flags,
      gameID: previous.gameID || game.gameID || null,
      steamAppId: previous.steamAppId || flags.steamAppId || game.steamAppId || null,
      category: previous.category?.length ? previous.category : list(game.category),
      size: previous.size || game.size || null,
      playTime: Math.max(previous.playTime || 0, displayPlayTime(game) || 0),
      launchCount: Math.max(previous.launchCount || 0, Number(game.launchCount) || 0),
      lastPlayed: later(previous.lastPlayed || null, game.lastPlayed || null),
      favorite: Boolean(previous.favorite || flags.favorite || game.favorite),
    });
  };

  for (const game of list(installed)) add(game, { installed: true });
  for (const game of list(custom))
    add(game, game._isDeleted ? { history: true } : { installed: true });
  const accounts = stores?.success ? list(stores.data?.accounts) : [];
  for (const account of accounts) {
    if (!account.connected) continue;
    for (const game of list(account.games))
      add(game, { owned: true, steamAppId: account.store === "steam" ? game.id : null });
  }
  for (const game of readPlayLater()) add(game, { saved: true });
  for (const game of readFavorites()) add(game, { favorite: true });

  return [...signals.values()];
}

/**
 * The signals with the switched-off sources taken out. Games stay listed as
 * owned either way, so they are never recommended back.
 */
export const applySources = (signals, sources) =>
  signals.map(signal => {
    const reads =
      ((signal.installed || signal.history) && sources.installed) ||
      ((signal.saved || signal.favorite) && sources.saved) ||
      (signal.owned && sources.stores);
    return reads ? signal : { ...signal, muted: true };
  });
