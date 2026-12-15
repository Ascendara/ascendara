const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const REPLAY = path.join(__dirname, "..", "electron/modules/app/replay.js");
const RealDate = Date;

// Freeze the clock at a date, so the module sees that year
function setNow(iso) {
  const fixed = new RealDate(iso).getTime();
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [fixed]));
    }
    static now() {
      return fixed;
    }
  };
}

// Load the module fresh, as one app launch, over the given config folder
function launch(configDir) {
  const handlers = {};
  const realLoad = Module._load;
  Module._load = function (request, ...rest) {
    if (request === "electron")
      return { app: { on: () => {}, isPackaged: true }, ipcMain: { on: () => {} } };
    if (request === "../core/config")
      return { TIMESTAMP_FILE: path.join(configDir, "timestamp.ascendara.json") };
    if (request === "./window") return { getMainWindow: () => null };
    return realLoad.call(this, request, ...rest);
  };
  delete require.cache[REPLAY];
  try {
    require(REPLAY).registerReplayHandlers({
      handle: (channel, handler) =>
        (handlers[channel] = (...args) => handler({}, ...args)),
    });
  } finally {
    Module._load = realLoad;
    delete require.cache[REPLAY];
  }
  return handlers;
}

async function withConfig(run) {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "ascendara-replay-"));
  const realSetInterval = globalThis.setInterval;
  // The usage timer isn't under test; keep it from holding the process open
  globalThis.setInterval = () => ({ unref() {} });
  try {
    await run(configDir);
  } finally {
    globalThis.setInterval = realSetInterval;
    globalThis.Date = RealDate;
    fs.rmSync(configDir, { recursive: true, force: true });
  }
}

const snapshot = playTime => ({
  appLaunchCount: 10,
  games: { "g:Game": { t: playTime, l: 3 } },
});

test("each launch is counted under its year", async () => {
  await withConfig(async dir => {
    setNow("2026-03-01T12:00:00Z");
    launch(dir);
    const handlers = launch(dir);
    const state = handlers["replay-get-state"](2026);
    assert.equal(state.usage.appLaunches, 2);
    assert.equal(state.baseline, null);
  });
});

test("the last snapshot of a year becomes the next year's baseline, once", async () => {
  await withConfig(async dir => {
    setNow("2026-12-20T12:00:00Z");
    launch(dir)["replay-record-snapshot"](snapshot(500));
    launch(dir)["replay-record-snapshot"](snapshot(900));

    setNow("2027-01-03T12:00:00Z");
    let handlers = launch(dir);
    handlers["replay-record-snapshot"](snapshot(1000));
    handlers["replay-record-snapshot"](snapshot(1200));
    handlers = launch(dir);

    assert.equal(handlers["replay-get-state"](2026).baseline, null);
    const baseline = handlers["replay-get-state"](2027).baseline;
    assert.equal(baseline.year, 2026);
    assert.equal(baseline.games["g:Game"].t, 900);
  });
});

test("malformed snapshots and prompt states are refused", async () => {
  await withConfig(async dir => {
    setNow("2026-12-20T12:00:00Z");
    const handlers = launch(dir);
    assert.equal(handlers["replay-record-snapshot"](null), false);
    assert.equal(handlers["replay-record-snapshot"]({ games: "nope" }), false);
    assert.equal(handlers["replay-set-prompt"](2026, "whatever"), false);
    assert.equal(handlers["replay-set-prompt"](2026, "snoozed", 123), true);
    assert.deepEqual(
      { ...handlers["replay-get-state"](2026).prompt, at: 0 },
      { status: "snoozed", until: 123, at: 0 }
    );
  });
});

test("years too old to replay are dropped", async () => {
  await withConfig(async dir => {
    setNow("2022-06-01T12:00:00Z");
    launch(dir);
    setNow("2026-06-01T12:00:00Z");
    const handlers = launch(dir);
    assert.equal(handlers["replay-get-state"](2022).usage, null);
    assert.equal(handlers["replay-get-state"](2026).usage.appLaunches, 1);
  });
});
