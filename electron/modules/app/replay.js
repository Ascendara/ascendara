/**
 * Ascendara Replay
 *
 * Playtime, launch counts and the app launch counter are all lifetime totals,
 * so a yearly recap needs a reference point. This module keeps a small file
 * with, per year, how often Ascendara was opened and how long it was open, plus
 * a rolling snapshot of every game's totals. The first time Ascendara runs in a
 * new year, the last snapshot from the year before becomes that year's
 * baseline, and the replay subtracts it.
 *
 * It also owns the replay window: a frameless page under electron/replay that
 * is handed the analysed data and never gets the app's IPC.
 */

const { app, BrowserWindow, dialog, ipcMain, screen } = require("electron");
const fs = require("fs");
const path = require("path");
const { TIMESTAMP_FILE } = require("../core/config");

const appConfigDir = path.dirname(TIMESTAMP_FILE);
const REPLAY_FILE = path.join(appConfigDir, "replay.ascendara.json");
const REPLAY_PAGE = path.join(__dirname, "..", "..", "replay", "index.html");
const REPLAY_PRELOAD = path.join(__dirname, "..", "..", "replay", "preload.js");
const TICK_MS = 60 * 1000;
const FLUSH_EVERY_TICKS = 5;
const KEEP_YEARS = 3;

let state = null;
let dirty = false;
let ticks = 0;
let replayWindow = null;
let pendingPayload = null;

const currentYear = () => new Date().getFullYear();

function load() {
  if (state) return state;
  try {
    state = JSON.parse(fs.readFileSync(REPLAY_FILE, "utf8"));
  } catch {
    state = {};
  }
  if (!state || typeof state !== "object") state = {};
  state.years ||= {};
  state.baselines ||= {};
  state.prompts ||= {};
  return state;
}

function save() {
  if (!state) return;
  try {
    fs.mkdirSync(appConfigDir, { recursive: true });
    const tmp = `${REPLAY_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, REPLAY_FILE);
    dirty = false;
  } catch (error) {
    console.error("[Replay] Could not save replay data:", error);
  }
}

function yearEntry(year = currentYear()) {
  const data = load();
  data.years[year] ||= { appLaunches: 0, appSeconds: 0, firstSeenAt: Date.now() };
  return data.years[year];
}

// Drop years too old to ever be replayed again
function prune() {
  const data = load();
  const oldest = currentYear() - KEEP_YEARS;
  for (const key of ["years", "baselines", "prompts"]) {
    for (const year of Object.keys(data[key])) {
      if (Number(year) < oldest) delete data[key][year];
    }
  }
}

/** Count this launch and time Ascendara while its window is on screen. */
function startTracking() {
  load();
  prune();
  yearEntry().appLaunches += 1;
  save();

  const timer = setInterval(() => {
    // Required here so loading this module early leaves the window module alone
    const window = require("./window").getMainWindow();
    if (window && !window.isDestroyed() && window.isVisible() && !window.isMinimized()) {
      yearEntry().appSeconds += TICK_MS / 1000;
      dirty = true;
    }
    if (++ticks % FLUSH_EVERY_TICKS === 0 && dirty) save();
  }, TICK_MS);
  timer.unref?.();

  app.on("before-quit", () => dirty && save());
}

/**
 * Store the renderer's snapshot of every game's totals. A snapshot left over
 * from an earlier year is first kept as the baseline of the current one.
 */
function recordSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || typeof snapshot.games !== "object") {
    return false;
  }
  const data = load();
  const year = currentYear();
  if (data.snapshot && data.snapshot.year < year && !data.baselines[year]) {
    data.baselines[year] = data.snapshot;
  }
  data.snapshot = {
    year,
    at: Date.now(),
    appLaunchCount: Number(snapshot.appLaunchCount) || 0,
    games: snapshot.games,
  };
  save();
  return true;
}

function getState(year) {
  const data = load();
  const target = Number(year) || currentYear();
  return {
    year: target,
    usage: data.years[target] || null,
    baseline: data.baselines[target] || null,
    prompt: data.prompts[target] || null,
  };
}

function setPrompt(year, status, until) {
  const data = load();
  const target = Number(year) || currentYear();
  if (!["done", "snoozed"].includes(status)) return false;
  data.prompts[target] = { status, at: Date.now(), ...(until && { until }) };
  save();
  return true;
}

function windowBounds() {
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  // 16:10, as large as fits comfortably
  const width = Math.min(1280, Math.round(workArea.width * 0.86));
  const height = Math.min(Math.round(width / 1.6), Math.round(workArea.height * 0.88));
  return {
    width: Math.round(height * 1.6),
    height,
    x: Math.round(workArea.x + (workArea.width - height * 1.6) / 2),
    y: Math.round(workArea.y + (workArea.height - height) / 2),
  };
}

function openReplayWindow(payload) {
  pendingPayload = payload;
  if (replayWindow && !replayWindow.isDestroyed()) {
    replayWindow.webContents.reload();
    replayWindow.focus();
    return true;
  }

  replayWindow = new BrowserWindow({
    ...windowBounds(),
    frame: false,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    backgroundColor: "#07040f",
    title: `Ascendara Replay ${payload?.year || ""}`.trim(),
    icon: path.join(__dirname, "..", "..", "replay", "logo.png"),
    webPreferences: {
      preload: REPLAY_PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: !app.isPackaged,
    },
  });

  const contents = replayWindow.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", event => event.preventDefault());
  replayWindow.once("ready-to-show", () => replayWindow?.show());
  replayWindow.on("closed", () => {
    replayWindow = null;
    pendingPayload = null;
  });
  replayWindow.loadFile(REPLAY_PAGE);
  return true;
}

// Messages from the replay page are only taken from the replay window itself
const fromReplay = event =>
  replayWindow &&
  !replayWindow.isDestroyed() &&
  event.sender === replayWindow.webContents;

async function saveImage(event) {
  const window = replayWindow;
  try {
    const image = await window.webContents.capturePage();
    const year = pendingPayload?.year || currentYear();
    const { canceled, filePath } = await dialog.showSaveDialog(window, {
      defaultPath: path.join(app.getPath("pictures"), `Ascendara-Replay-${year}.png`),
      filters: [{ name: "PNG", extensions: ["png"] }],
    });
    if (canceled || !filePath) return { saved: false };
    await fs.promises.writeFile(filePath, image.toPNG());
    return { saved: true };
  } catch (error) {
    console.error("[Replay] Could not save image:", error);
    return { saved: false, error: true };
  } finally {
    if (!event.sender.isDestroyed()) event.sender.focus();
  }
}

function registerReplayHandlers(ipc) {
  ipc.handle("replay-get-state", (_event, year) => getState(year));
  ipc.handle("replay-record-snapshot", (_event, snapshot) => recordSnapshot(snapshot));
  ipc.handle("replay-set-prompt", (_event, year, status, until) =>
    setPrompt(year, status, until)
  );
  // Results that finish after the window opened, such as the library value
  ipc.handle("replay-update", (_event, patch) => {
    if (!patch || typeof patch !== "object" || !pendingPayload) return false;
    Object.assign(pendingPayload, patch);
    if (replayWindow && !replayWindow.isDestroyed()) {
      replayWindow.webContents.send("replay:update", patch);
    }
    return true;
  });
  ipc.handle("replay-open", (_event, payload) => {
    if (!payload || typeof payload !== "object") return false;
    return openReplayWindow(payload);
  });

  // The replay page runs from a file with no app IPC, so it talks over these
  ipcMain.on("replay:ready", event => {
    if (fromReplay(event)) event.sender.send("replay:data", pendingPayload);
  });
  ipcMain.on("replay:close", event => {
    if (fromReplay(event)) replayWindow.close();
  });
  ipcMain.on("replay:save-image", async event => {
    if (!fromReplay(event)) return;
    const result = await saveImage(event);
    if (!event.sender.isDestroyed()) event.sender.send("replay:image-saved", result);
  });

  startTracking();
}

module.exports = { registerReplayHandlers };
