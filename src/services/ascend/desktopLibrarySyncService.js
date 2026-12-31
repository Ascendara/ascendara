/** Keep the companion's installed library current and execute its launch queue. */
import recentGamesService from "../library/recentGamesService";

const MONITOR = "https://monitor.ascendara.app";
let timer = null;
let user = null;
let busy = false;
let lastSync = 0;
let nextSyncAttempt = 0;
let lastLibrarySignature = null;
let lastActivitySignature = null;
let lastActivityAt = 0;
let supportsHeartbeat = false;
let failures = 0;
let retryAt = 0;
let syncFailures = 0;
// The monitor tells us how soon to check for launch/stop commands: quickly
// while a companion is open, slowly otherwise. Older servers send no hint.
const DEFAULT_COMMAND_POLL_MS = 3000;
let nextCommandPoll = 0;
// Hardware doesn't change while the app runs, so specs are sent once per sign-in
let specsSent = false;
let specsBusy = false;
let specsFailures = 0;
let nextSpecsAttempt = 0;
const handled = new Map();

function scheduleCommandPoll(pollAfterMs) {
  const delay = Number.isFinite(pollAfterMs)
    ? Math.min(60000, Math.max(2000, pollAfterMs))
    : DEFAULT_COMMAND_POLL_MS;
  nextCommandPoll = Date.now() + delay;
}

async function gameId(game, isCustom) {
  const identity = JSON.stringify([
    isCustom,
    game.game || game.name,
    game._sourceDir || "",
    game._folderName || "",
    isCustom ? game.executable || "" : "",
  ]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  return Array.from(new Uint8Array(hash).slice(0, 16), byte =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

async function localGames() {
  const [installed, custom] = await Promise.all([
    window.electron.getGames(),
    window.electron.getCustomGames(),
  ]);
  const entries = [
    ...(installed || [])
      .filter(
        game =>
          !game._isDeleted &&
          !game.downloadingData?.downloading &&
          !game.downloadingData?.extracting
      )
      .map(game => ({ game, isCustom: false })),
    ...(custom || [])
      .filter(game => !game._isDeleted)
      .map(game => ({ game, isCustom: true })),
  ];
  const resolved = await Promise.all(
    entries.map(async ({ game, isCustom }) => ({
      id: await gameId(game, isCustom),
      game,
      isCustom,
    }))
  );
  return resolved.filter(({ game }) => game.game || game.name);
}

async function authorizedFetch(path, options = {}) {
  const requestUser = user;
  if (!requestUser) throw new Error("Monitor sync stopped");
  const token = await requestUser.getIdToken();
  if (requestUser !== user) throw new Error("Monitor account changed");
  const response = await fetch(`${MONITOR}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(12000),
  });
  const result = await response.json();
  if (!response.ok)
    throw new Error(result.error || `Monitor returned ${response.status}`);
  return result;
}

/** Send this PC's specs so the companion can compare them with a game's minimum. */
async function syncSpecs() {
  if (specsSent || specsBusy || !user || !window.electron?.fetchSystemSpecs) return;
  if (Date.now() < nextSpecsAttempt) return;
  const currentUser = user;
  specsBusy = true;
  try {
    const specs = await window.electron.fetchSystemSpecs();
    if (currentUser !== user) return;
    await authorizedFetch("/desktop/specs", {
      method: "POST",
      body: JSON.stringify({
        specs: {
          os: specs.os,
          platform: specs.platform,
          osRelease: specs.osRelease,
          arch: specs.arch,
          cpu: specs.cpu,
          gpu: specs.gpu,
          directx: specs.directx,
          totalMemory: specs.totalMemory,
          cpuCores: specs.cpuCores,
          cpuSpeedMhz: specs.cpuSpeedMhz,
        },
      }),
    });
    if (currentUser === user) specsSent = true;
  } catch (error) {
    if (currentUser !== user) return;
    // A monitor without this route keeps failing, so back off up to an hour
    specsFailures += 1;
    nextSpecsAttempt =
      Date.now() + Math.min(3600000, 60000 * 2 ** Math.min(specsFailures - 1, 6));
    console.error("[DesktopLibrary] Specs sync failed:", error);
  } finally {
    specsBusy = false;
  }
}

async function tick() {
  if (busy || !user || !window.electron || Date.now() < retryAt) return;
  busy = true;
  try {
    const currentUser = user;
    for (const [id, outcome] of handled) {
      if (Date.now() - outcome.at > 5 * 60 * 1000) handled.delete(id);
      else if (!outcome.acknowledged) {
        try {
          await authorizedFetch("/library/commands/acknowledge", {
            method: "POST",
            body: JSON.stringify({
              commandId: id,
              status: outcome.status,
              error: outcome.error,
            }),
          });
          outcome.acknowledged = true;
        } catch (error) {
          console.error("[DesktopLibrary] Could not acknowledge launch:", error);
        }
      }
    }
    let games = null;
    if (Date.now() >= nextSyncAttempt && Date.now() - lastSync >= 15000) {
      try {
        games = await localGames();
        if (currentUser !== user) return;
        const body = JSON.stringify({
          games: games.map(({ id, game, isCustom }) => ({
            id,
            name: game.game || game.name,
            isCustom,
            version: game.version || "",
            playTime: game.playTime || 0,
            launchCount: game.launchCount || 0,
            lastPlayed: game.lastPlayed || "",
            favorite: Boolean(game.favorite),
            description: game.desc || game.description || "",
            size: game.size || "",
            categories: game.category || game.categories || [],
            online: game.online === true,
            dlc: game.dlc === true,
          })),
        });
        if (
          body !== lastLibrarySignature ||
          Date.now() - lastSync >= (supportsHeartbeat ? 300000 : 30000)
        ) {
          await authorizedFetch("/library/sync", { method: "POST", body });
          if (currentUser !== user) return;
          lastLibrarySignature = body;
          lastSync = Date.now();
          syncFailures = 0;
        }
        nextSyncAttempt = Date.now() + 15000;
      } catch (error) {
        syncFailures += 1;
        nextSyncAttempt =
          Date.now() + Math.min(300000, 15000 * 2 ** Math.min(syncFailures, 5));
        console.error("[DesktopLibrary] Library sync failed:", error);
      }
    }
    const sessions = await window.electron.getRunningGameSessions();
    if (currentUser !== user) return;
    // Sessions are matched to library games; with none running, skip reading the library
    if (!games && sessions.length) games = await localGames();
    if (currentUser !== user) return;
    const activityBody = JSON.stringify({
      sessions: sessions.flatMap(session => {
        const entry = games.find(
          ({ game, isCustom }) =>
            isCustom === session.isCustom &&
            (game.game || game.name) === session.name &&
            (!session.sourceDir || game._sourceDir === session.sourceDir) &&
            (!isCustom || game.executable === session.executable)
        );
        return entry
          ? [
              {
                gameId: entry.id,
                sessionId: session.sessionId,
                startedAt: session.startedAt,
                canStop: session.canStop,
              },
            ]
          : [];
      }),
    });
    if (activityBody !== lastActivitySignature || Date.now() - lastActivityAt >= 15000) {
      const activity = await authorizedFetch("/library/activity", {
        method: "POST",
        body: activityBody,
      });
      if (currentUser !== user) return;
      supportsHeartbeat = activity.libraryHeartbeat === true;
      // A faster hint (a companion just opened) applies right away
      if (Number.isFinite(activity.pollAfterMs)) {
        nextCommandPoll = Math.min(nextCommandPoll, Date.now() + activity.pollAfterMs);
      }
      if (activity.syncRequired) {
        lastLibrarySignature = null;
        lastSync = 0;
        nextSyncAttempt = 0;
      }
      lastActivitySignature = activityBody;
      lastActivityAt = Date.now();
    }
    if (Date.now() < nextCommandPoll) {
      failures = 0;
      retryAt = 0;
      return;
    }
    const { commands, pollAfterMs } = await authorizedFetch(
      `/library/commands/${encodeURIComponent(user.uid)}?actions=launch,stop`
    );
    if (currentUser !== user) return;
    scheduleCommandPoll(pollAfterMs);
    failures = 0;
    retryAt = 0;
    if (commands.length && !games) games = await localGames();
    for (const command of commands) {
      let outcome = handled.get(command.id);
      if (!outcome) {
        try {
          await authorizedFetch("/library/commands/claim", {
            method: "POST",
            body: JSON.stringify({ commandId: command.id }),
          });
        } catch (error) {
          // Another signed-in desktop may have claimed this request.
          continue;
        }
        let status = "completed";
        let error = "";
        try {
          const entry = games.find(game => game.id === command.gameId);
          if (!entry) throw new Error("Game is no longer installed.");
          const { game, isCustom } = entry;
          const name = game.game || game.name;
          if (command.action === "stop") {
            await window.electron.stopGame(name, command.sessionId);
          } else if (command.action === "launch" || !command.action) {
            if (await window.electron.isGameRunning(name))
              throw new Error("This game is already running.");
            if (game.online && !game.launchCount)
              throw new Error(
                "Launch this game once in Ascendara before using remote play."
              );
            if (
              game.online &&
              (await window.electron.isOnWindows()) &&
              !(await window.electron.isSteamRunning())
            ) {
              throw new Error("Start Steam on your desktop before launching this game.");
            }
            if (game.isVr)
              throw new Error(
                "Open this VR game in Ascendara to review its launch options."
              );
            const result = await window.electron.playGame(
              name,
              isCustom,
              game.backups === true,
              false,
              null,
              false,
              game._sourceDir
                ? { _sourceDir: game._sourceDir, executable: game.executable }
                : null
            );
            if (result === false || result?.success === false)
              throw new Error(result?.error || "Game launch failed.");
            recentGamesService.addRecentGame({
              game: name,
              name: game.name,
              imgID: game.imgID,
              version: game.version,
              isCustom,
              online: game.online,
              dlc: game.dlc,
            });
          } else {
            throw new Error("Unknown game command.");
          }
        } catch (cause) {
          status = "failed";
          error = cause instanceof Error ? cause.message : "Game launch failed.";
        }
        outcome = { status, error, at: Date.now(), acknowledged: false };
        handled.set(command.id, outcome);
      }
      try {
        await authorizedFetch("/library/commands/acknowledge", {
          method: "POST",
          body: JSON.stringify({
            commandId: command.id,
            status: outcome.status,
            error: outcome.error,
          }),
        });
        outcome.acknowledged = true;
      } catch (cause) {
        console.error("[DesktopLibrary] Could not acknowledge launch:", cause);
      }
    }
  } catch (error) {
    failures += 1;
    retryAt = Date.now() + Math.min(300000, 3000 * 2 ** Math.min(failures, 7));
    console.error("[DesktopLibrary] Sync or command check failed:", error);
  } finally {
    busy = false;
  }
}

export function initializeDesktopLibrarySync(signedInUser) {
  stopDesktopLibrarySync();
  if (!signedInUser) return;
  user = signedInUser;
  void tick();
  void syncSpecs();
  timer = setInterval(() => {
    void tick();
    void syncSpecs();
  }, 3000);
}

export function stopDesktopLibrarySync() {
  if (timer) clearInterval(timer);
  timer = null;
  user = null;
  lastSync = 0;
  nextSyncAttempt = 0;
  lastLibrarySignature = null;
  lastActivitySignature = null;
  lastActivityAt = 0;
  supportsHeartbeat = false;
  failures = 0;
  retryAt = 0;
  syncFailures = 0;
  nextCommandPoll = 0;
  specsSent = false;
  specsFailures = 0;
  nextSpecsAttempt = 0;
  handled.clear();
}
