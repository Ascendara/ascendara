// Interface sounds for Big Picture, loaded from public/sounds. Every file is
// decoded into memory as soon as sounds are enabled, so a button press is heard
// right away. Files play as mixed, scaled only by the user's volume.

const SOUND_FILES = {
  enter: "sounds/bigpicture.mp3",
  move: "sounds/bigpicture/move.wav",
  confirm: "sounds/bigpicture/confirm.wav",
  back: "sounds/bigpicture/back.wav",
  open: "sounds/bigpicture/open.wav",
  pageNext: "sounds/bigpicture/page-next.wav",
  pagePrevious: "sounds/bigpicture/page-previous.wav",
};

let ctx = null;
let master = null;
let enabled = false;
let volume = 1;
let lastMoveAt = 0;

function audio() {
  if (ctx) return ctx;
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  if (!AudioContext) return null;
  ctx = new AudioContext({ latencyHint: "interactive" });
  master = ctx.createGain();
  master.gain.value = volume;
  master.connect(ctx.destination);
  return ctx;
}

// Name -> promise of the decoded buffer, or null if it failed to load
const buffers = new Map();

function loadSound(name) {
  if (!buffers.has(name)) {
    const loading = (async () => {
      const dataUrl = await window.electron.getAudioAsset(SOUND_FILES[name]);
      if (!dataUrl) throw new Error(`${SOUND_FILES[name]} not found`);
      const data = await (await fetch(dataUrl)).arrayBuffer();
      return await ctx.decodeAudioData(data);
    })().catch(error => {
      console.error(`Big Picture sound "${name}" failed to load:`, error);
      buffers.delete(name);
      return null;
    });
    buffers.set(name, loading);
  }
  return buffers.get(name);
}

async function play(name) {
  const buffer = await loadSound(name);
  if (!buffer || !enabled) return;
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(master);
  source.start();
}

const ACTION_SOUNDS = {
  UP: "move",
  DOWN: "move",
  LEFT: "move",
  RIGHT: "move",
  CONFIRM: "confirm",
  BACK: "back",
  MENU: "open",
  SEARCH: "open",
  X: "open",
  PREVIOUS_PAGE: "pagePrevious",
  NEXT_PAGE: "pageNext",
};

export function playBigPictureSound(name) {
  if (!enabled || !SOUND_FILES[name]) return;
  try {
    if (!audio()) return;
    if (ctx.state === "suspended") ctx.resume();
    if (name === "move") {
      // Held directions repeat every 90ms; skip anything closer than that
      const now = performance.now();
      if (now - lastMoveAt < 60) return;
      lastMoveAt = now;
    }
    play(name);
  } catch (error) {
    console.error("Big Picture sound failed:", error);
  }
}

export function playControllerActionSound(action) {
  const name = ACTION_SOUNDS[action];
  if (name) playBigPictureSound(name);
}

// The same keys Big Picture navigates with (see useBigPicturePage)
const KEY_ACTIONS = {
  ArrowUp: "UP",
  ArrowDown: "DOWN",
  ArrowLeft: "LEFT",
  ArrowRight: "RIGHT",
  Enter: "CONFIRM",
  Escape: "BACK",
  Backspace: "BACK",
  Tab: "MENU",
  m: "MENU",
  M: "MENU",
  ContextMenu: "MENU",
  " ": "SEARCH",
  PageUp: "PREVIOUS_PAGE",
  PageDown: "NEXT_PAGE",
};

const isTyping = target =>
  target instanceof Element &&
  (target.isContentEditable ||
    !!target.closest("input, textarea, select, [contenteditable]"));

function playKeyboardActionSound(event) {
  // Screens that fake key presses for the controller already played a sound
  if (!event.isTrusted || event.ctrlKey || event.altKey || event.metaKey) return;
  const action = KEY_ACTIONS[event.key];
  if (!action) return;
  if (event.repeat && !event.key.startsWith("Arrow")) return;
  // In a text field only Enter and Escape act on the page, everything else is typing
  if (isTyping(event.target) && event.key !== "Enter" && event.key !== "Escape") return;
  playControllerActionSound(action);
}

export function setBigPictureSoundsEnabled(value) {
  enabled = !!value;
  if (!enabled && ctx?.state === "running") ctx.suspend();
  // Decode everything ahead of time so sounds play the moment they're asked for
  if (enabled && audio()) Object.keys(SOUND_FILES).forEach(loadSound);
}

// 0-100 from settings
export function setBigPictureSoundsVolume(value) {
  const number = Number(value);
  volume = Number.isFinite(number) ? Math.min(Math.max(number, 0), 100) / 100 : 1;
  if (master) master.gain.setValueAtTime(volume, ctx.currentTime);
}

// Registered once when this module loads, before any Big Picture screen
// mounts, so it runs ahead of every dialog's capture-phase key handler (some
// stop propagation). It stays silent outside Big Picture since sounds are
// only enabled while it is open.
window.addEventListener("keydown", playKeyboardActionSound, { capture: true });
