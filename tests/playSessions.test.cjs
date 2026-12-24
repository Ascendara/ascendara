const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");
const { mergeSessions } = require("../electron/modules/library/sessionHistory.js");
const {
  createPlaytimeStore,
  createStoreSessions,
} = require("../electron/modules/store-accounts/sessions.js");

const at = (day, minutes, extra = {}) => ({
  startedAt: `2026-01-${String(day).padStart(2, "0")}T20:00:00+01:00`,
  seconds: minutes * 60,
  ...extra,
});

test("usual session is the median of real sessions", async () => {
  const { sessionStats } = await loadModule("src/lib/playSessions.js");
  const sessions = [
    at(1, 40),
    at(2, 2),
    at(3, 50),
    at(4, 600),
    at(5, 90, { crashed: true }),
  ];
  assert.deepEqual(sessionStats({ sessions }), {
    count: 3,
    usual: 50 * 60,
    longest: 600 * 60,
  });
  assert.equal(sessionStats({ sessions: [at(1, 2)] }), null);
  assert.equal(sessionStats({ sessions: "broken" }), null);
  assert.equal(sessionStats({}), null);
});

test("recorded sessions replace the average once there are enough", async () => {
  const { usualSession } = await loadModule("src/lib/tonight.js");
  const game = { playTime: 10 * 3600, launchCount: 10 };
  assert.equal(usualSession({ ...game, sessions: [at(1, 30), at(2, 30)] }), 60);
  assert.equal(
    usualSession({ ...game, sessions: [at(1, 30), at(2, 30), at(3, 40)] }),
    30
  );
});

test("histories merge without repeats and keep the newest", () => {
  const merged = mergeSessions([at(2, 30), at(1, 20)], undefined, [
    at(2, 45),
    at(3, 10),
    { startedAt: "never", seconds: 900 },
    at(4, 0.5),
  ]);
  assert.deepEqual(merged, [at(1, 20), at(2, 45), at(3, 10)]);
  const many = Array.from({ length: 250 }, (_, i) => ({
    startedAt: new Date(i * 1e7).toISOString(),
    seconds: 600,
  }));
  const kept = mergeSessions(many);
  assert.equal(kept.length, 200);
  assert.equal(kept.at(-1).startedAt, many.at(-1).startedAt);
});

test("store games record their sessions too", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ascendara-sessions-"));
  try {
    let clock = Date.parse("2026-01-01T20:00:00Z");
    const playtime = createPlaytimeStore(path.join(directory, "playtime.json"));
    const sessions = createStoreSessions({
      playtime,
      now: () => clock,
      spawn: () => ({
        once: (event, run) => event === "spawn" && run(),
        unref() {},
      }),
    });
    const play = async seconds => {
      await sessions.launch("steam:1", "Game", {
        installPath: "C:/g",
        executable: "C:/g/a.exe",
      });
      clock += seconds * 1000;
      sessions.shutdown();
    };
    await play(1800);
    await play(20);
    const record = playtime.get("steam:1");
    assert.equal(record.playTime, 1820);
    assert.deepEqual(record.sessions, [
      { startedAt: "2026-01-01T20:00:00.000Z", seconds: 1800 },
    ]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
