import { useEffect, useState } from "react";

/**
 * Shared "is this game running" state driven by the main process launch/close
 * events, so cards and pages don't each poll is-game-running over IPC.
 */
const runningGames = new Set();
// Store games are launched by the store-accounts module, which is_game_running
// doesn't know about, so they are tracked apart from library launches.
const runningStoreGames = new Set();
const listenersByGame = new Map();
let unsubscribeEvents = null;
let sessionsHydrated = false;
let initialSyncMutated = null;

const notifyGame = game => {
  if (!game) return;
  const listeners = listenersByGame.get(game);
  if (!listeners) return;
  for (const listener of [...listeners]) listener();
};

const setRunning = (game, running, games = runningGames) => {
  if (!game) return;
  if (games === runningGames && initialSyncMutated) {
    initialSyncMutated.add(game);
  }
  if (games.has(game) === running) return;
  if (running) games.add(game);
  else games.delete(game);
  notifyGame(game);
};

const isAnyRunning = game => runningGames.has(game) || runningStoreGames.has(game);

const ensureSubscribed = () => {
  if (unsubscribeEvents || !globalThis.window?.electron) return;
  const electron = globalThis.window.electron;
  const unsubLaunch = electron.onGameLaunchSuccess?.((_, data) =>
    setRunning(data?.game, true)
  );
  const unsubClosed = electron.onGameClosed?.((_, data) => setRunning(data?.game, false));
  const unsubError = electron.onGameLaunchError?.((_, data) =>
    setRunning(data?.game, false)
  );
  const unsubStoreLaunch = electron.storeAccounts?.onGameLaunched?.(data =>
    setRunning(data?.game, true, runningStoreGames)
  );
  const unsubStoreClosed = electron.storeAccounts?.onGameClosed?.(data =>
    setRunning(data?.game, false, runningStoreGames)
  );
  unsubscribeEvents = () => {
    unsubLaunch?.();
    unsubClosed?.();
    unsubError?.();
    unsubStoreLaunch?.();
    unsubStoreClosed?.();
  };

  // Pick up any games launched before anything was listening with a single IPC
  // call instead of one is-game-running IPC per mounted card.
  if (typeof electron.getRunningGameSessions === "function") {
    sessionsHydrated = true;
    const mutated = new Set();
    initialSyncMutated = mutated;
    Promise.resolve()
      .then(() => electron.getRunningGameSessions())
      .then(sessions => {
        if (!Array.isArray(sessions)) return;
        for (const session of sessions) {
          const name = session?.name;
          if (!name || mutated.has(name)) continue;
          if (!runningGames.has(name)) {
            runningGames.add(name);
            notifyGame(name);
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (initialSyncMutated === mutated) {
          initialSyncMutated = null;
        }
      });
  }
};

export function useGameRunning(gameName) {
  const [isRunning, setIsRunning] = useState(() => isAnyRunning(gameName));

  useEffect(() => {
    if (!gameName) {
      setIsRunning(false);
      return undefined;
    }
    ensureSubscribed();

    let active = true;
    const sync = () => {
      if (active) setIsRunning(isAnyRunning(gameName));
    };
    let listeners = listenersByGame.get(gameName);
    if (!listeners) {
      listeners = new Set();
      listenersByGame.set(gameName, listeners);
    }
    listeners.add(sync);
    sync();

    // Fallback only if getRunningGameSessions is unavailable.
    if (!sessionsHydrated) {
      globalThis.window?.electron
        ?.isGameRunning?.(gameName)
        .then(running => {
          if (active) setRunning(gameName, Boolean(running));
        })
        .catch(() => {});
    }

    return () => {
      active = false;
      const existing = listenersByGame.get(gameName);
      if (!existing) return;
      existing.delete(sync);
      if (existing.size === 0) listenersByGame.delete(gameName);
    };
  }, [gameName]);

  return isRunning;
}
