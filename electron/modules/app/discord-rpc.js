/**
 * Discord RPC Module
 * Handles Discord Rich Presence integration
 */

const { Client } = require("discord-rpc");
const { clientId, isDev } = require("../core/config");
const { exec } = require("child_process");
const { promisify } = require("util");
const execAsync = promisify(exec);

let rpc = null;
let rpcIsConnected = false;
let rpcConnectionAttempts = 0;
// Keep separate sessions so closing a Retro emulator cannot clear a PC game's
// presence, or another Retro game that is still running.
const playingSessions = new Map();
let retryTimeout = null;
let playingRefresh = null;
let connecting = false;
let connectionGeneration = 0;
let activityQueue = Promise.resolve();
let desiredState = "default";
let pendingPublish = null;
let pendingForce = false;
let lastSentKey = null;
let lastSentAt = 0;
// The main window is hidden to the tray
let appHidden = false;
const CLEARED_KEY = "cleared";

const PLAYING_REFRESH_MS = 20000;
const MIN_PUBLISH_INTERVAL_MS = 4000;

function scheduleRetry(delay) {
  if (retryTimeout) clearTimeout(retryTimeout);
  retryTimeout = setTimeout(() => {
    retryTimeout = null;
    initializeDiscordRPC();
  }, delay);
  retryTimeout.unref?.();
}

function syncPlayingRefresh() {
  if (playingSessions.size && !playingRefresh) {
    playingRefresh = setInterval(publishPlayingActivity, PLAYING_REFRESH_MS);
    playingRefresh.unref?.();
  } else if (!playingSessions.size && playingRefresh) {
    clearInterval(playingRefresh);
    playingRefresh = null;
  }
}

function resetPublishState() {
  if (pendingPublish) clearTimeout(pendingPublish);
  pendingPublish = null;
  lastSentKey = null;
  lastSentAt = 0;
}

// Discord drops presence updates past ~5 per 20s, so fast navigation could
// lose the final state. Space sends out and always publish the latest state
// at the end of the window; identical updates are skipped unless forced.
function publishActivity(force = false) {
  if (!rpc || !rpcIsConnected) return;
  if (force) pendingForce = true;
  if (pendingPublish) return;
  const wait = lastSentAt + MIN_PUBLISH_INTERVAL_MS - Date.now();
  if (wait > 0) {
    pendingPublish = setTimeout(() => {
      pendingPublish = null;
      publishActivity();
    }, wait);
    pendingPublish.unref?.();
    return;
  }
  const forced = pendingForce;
  pendingForce = false;
  const client = rpc;
  // Serialize writes: a pending browsing update must never land after a game starts.
  activityQueue = activityQueue
    .catch(() => {})
    .then(() => {
      if (client !== rpc || !rpcIsConnected) return;
      const session = [...playingSessions.values()].filter(isSessionShown).at(-1);
      // In the tray with no game to show, step aside for other apps' presence
      if (!session && appHidden && hideStatusInTray()) {
        if (!forced && lastSentKey === CLEARED_KEY) return;
        lastSentKey = CLEARED_KEY;
        lastSentAt = Date.now();
        return client.clearActivity();
      }
      const activity = session
        ? {
            details: session.name,
            startTimestamp: session.startedAt,
            largeImageKey: "ascendara",
            largeImageText: "Ascendara",
            buttons: [{ label: "Play on Ascendara", url: "https://ascendara.app/" }],
          }
        : {
            state:
              desiredState === "downloading"
                ? "Watching download progress..."
                : desiredState === "idle"
                  ? "Idling..."
                  : "Searching for games...",
            largeImageKey: "ascendara",
            largeImageText: "Ascendara",
          };
      const key = JSON.stringify(activity);
      if (!forced && key === lastSentKey) return;
      lastSentKey = key;
      lastSentAt = Date.now();
      return session ? sendPlayingActivity(client, activity) : client.setActivity(activity);
    })
    .catch(error => {
      console.warn("Failed to update Discord RPC activity:", error);
    });
}

function hideStatusInTray() {
  const { getSettingsManager } = require("../core/settings");
  return getSettingsManager().getSettings().rpcHideInTray !== false;
}

// A game hidden from Discord shows the app's normal status instead. A per-game
// choice wins over the mature-content default either way.
function isSessionShown(session) {
  const { getSettingsManager } = require("../core/settings");
  const settings = getSettingsManager().getSettings();
  const choice = settings.rpcGameVisibility?.[session.name];
  if (choice === "show") return true;
  if (choice === "hide") return false;
  return !(session.mature && settings.rpcHideMature !== false);
}

// discord-rpc drops fields it doesn't know, so this is sent raw to add
// status_display_type 2, which shows the game (details) in "Playing ..."
// instead of the app name.
function sendPlayingActivity(client, activity) {
  return client.request("SET_ACTIVITY", {
    pid: process.pid,
    activity: {
      details: activity.details,
      state: activity.state,
      timestamps: { start: activity.startTimestamp.getTime() },
      assets: { large_image: activity.largeImageKey, large_text: activity.largeImageText },
      buttons: activity.buttons,
      status_display_type: 2,
      instance: false,
    },
  });
}

/**
 * Check if Discord is running
 */
async function isDiscordRunning() {
  try {
    if (process.platform === "win32") {
      const { stdout } = await execAsync("tasklist /FO CSV /NH");
      return /"discord(?:canary|ptb|development)?\.exe"/i.test(stdout);
    } else if (process.platform === "darwin") {
      const { stdout } = await execAsync(
        'pgrep -x Discord || pgrep -x "Discord Canary" || pgrep -x "Discord PTB"'
      );
      return stdout.trim().length > 0;
    } else {
      const { stdout } = await execAsync(
        'pgrep -x discord || pgrep -x "discordcanary" || pgrep -x "discordptb"'
      );
      return stdout.trim().length > 0;
    }
  } catch {
    return false;
  }
}

/**
 * Destroy the Discord RPC connection
 */
function destroyDiscordRPC() {
  ++connectionGeneration;
  connecting = false;
  rpcConnectionAttempts = 0;
  if (retryTimeout) {
    clearTimeout(retryTimeout);
    retryTimeout = null;
  }
  if (playingRefresh) {
    clearInterval(playingRefresh);
    playingRefresh = null;
  }
  const client = rpc;
  rpc = null;
  rpcIsConnected = false;
  activityQueue = Promise.resolve();
  resetPublishState();
  if (!client) return;
  client.removeAllListeners();
  Promise.resolve(client.destroy()).catch(() => {});
  console.log("Discord RPC has been destroyed");
}

/**
 * Initialize Discord RPC connection
 */
async function initializeDiscordRPC() {
  if (isDev) {
    console.log("Discord RPC is disabled in development mode");
    return;
  }

  const { getSettingsManager } = require("../core/settings");
  const settingsManager = getSettingsManager();
  const settings = settingsManager.getSettings();
  if (settings.rpcEnabled === false) {
    console.log("Discord RPC is disabled in settings");
    return;
  }

  if (connecting || rpcIsConnected) return;
  connecting = true;
  const generation = connectionGeneration;
  if (retryTimeout) {
    clearTimeout(retryTimeout);
    retryTimeout = null;
  }

  let discordRunning;
  try {
    discordRunning = await isDiscordRunning();
  } catch (error) {
    console.warn("Discord process check failed:", error);
    discordRunning = false;
  }
  if (generation !== connectionGeneration) return;
  if (!discordRunning) {
    connecting = false;
    scheduleRetry(30000);
    return;
  }

  let client;
  try {
    client = new Client({ transport: "ipc" });
  } catch (error) {
    connecting = false;
    scheduleRetry(30000);
    console.warn("Discord RPC client could not start:", error);
    return;
  }
  rpc = client;
  const failed = error => {
    if (client !== rpc || generation !== connectionGeneration) return;
    console.warn("Discord RPC connection lost:", error?.message || error);
    client.removeAllListeners();
    rpc = null;
    rpcIsConnected = false;
    connecting = false;
    activityQueue = Promise.resolve();
    resetPublishState();
    Promise.resolve(client.destroy()).catch(() => {});
    const delay = Math.min(2000 * 2 ** rpcConnectionAttempts++, 30000);
    scheduleRetry(delay);
  };

  client.on("ready", () => {
    if (client !== rpc || generation !== connectionGeneration) return;
    rpcConnectionAttempts = 0;
    rpcIsConnected = true;
    connecting = false;
    activityQueue = Promise.resolve();
    resetPublishState();
    console.log("Discord RPC is ready");
    syncPlayingRefresh();
    publishActivity();
  });
  client.on("error", failed);
  client.on("disconnected", failed);
  client.login({ clientId }).catch(failed);
}

/**
 * Update Discord RPC to library state
 */
function updateDiscordRPCToLibrary(sessionId = "pc") {
  playingSessions.delete(sessionId);
  syncPlayingRefresh();
  publishActivity();
}

/**
 * Set Discord RPC activity for playing a game
 * @param {string} gameName - Name of the game being played
 * @param {string} sessionId - Session key, so separate launches don't clear each other
 * @param {{ mature?: boolean }} options - mature: the game has mature/adult genres
 */
function setPlayingActivity(gameName, sessionId = "pc", { mature = false } = {}) {
  playingSessions.delete(sessionId);
  playingSessions.set(sessionId, { name: gameName, startedAt: new Date(), mature });
  syncPlayingRefresh();
  if (!rpc && !connecting) initializeDiscordRPC();
  publishPlayingActivity();
}

function publishPlayingActivity() {
  // Forced so the periodic refresh re-asserts presence even when unchanged
  if (playingSessions.size) publishActivity(true);
}

/**
 * Set Discord RPC activity based on state
 * @param {string} state - State to set ("default", "downloading")
 */
function setRPCState(state) {
  if (!["default", "downloading", "idle"].includes(state)) return;
  desiredState = state;
  if (!playingSessions.size) publishActivity();
}

/**
 * Re-publish after a visibility setting changes, so a game hidden or shown
 * mid-session updates at once.
 */
function refreshDiscordRPC() {
  publishActivity();
}

/**
 * Track whether the main window is hidden to the tray
 * @param {boolean} hidden
 */
function setAppHidden(hidden) {
  if (appHidden === hidden) return;
  appHidden = hidden;
  publishActivity();
}

/**
 * Get the RPC instance
 */
function getRPC() {
  return rpc;
}

/**
 * Check if RPC is connected
 */
function isRPCConnected() {
  return rpcIsConnected;
}

module.exports = {
  initializeDiscordRPC,
  destroyDiscordRPC,
  updateDiscordRPCToLibrary,
  setPlayingActivity,
  setRPCState,
  refreshDiscordRPC,
  setAppHidden,
  getRPC,
  isRPCConnected,
};
