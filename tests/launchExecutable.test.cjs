const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const MODULE = require.resolve("../electron/modules/library/launchExecutable.js");

// Loads a fresh copy with the API answering `picks` and recording reports
function load(picks, { reportStatus = 200 } = {}) {
  const reports = [];
  const realLoad = Module._load;
  Module._load = function (request, ...rest) {
    if (request === "fs-extra") return fs;
    if (request === "../core/auth-helper") {
      return {
        authenticatedFetch: async () => ({
          ok: true,
          json: async () => ({ token: "t" }),
        }),
      };
    }
    if (request === "../core/config") return { API_URL: "https://api.test" };
    return realLoad.call(this, request, ...rest);
  };
  delete require.cache[MODULE];
  const mod = require(MODULE);
  Module._load = realLoad;
  global.fetch = async (url, options = {}) => {
    if (url.endsWith("/app/launch/executables")) {
      return { ok: true, json: async () => ({ executables: picks }) };
    }
    reports.push(JSON.parse(options.body));
    return { ok: reportStatus < 400, status: reportStatus };
  };
  return { ...mod, reports };
}

function gameFolder(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ascendara-launch-"));
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), "");
  }
  return dir;
}

test("uses the recommended executable when it is in the game folder", async () => {
  const dir = gameFolder(["BlackOps3.exe", "bin/boiii.exe"]);
  const { recommendedExecutable } = load({
    7: { executable: "bin/boiii.exe", source: "community" },
  });
  const info = { gameID: "7", executable: path.join(dir, "BlackOps3.exe") };
  assert.deepEqual(await recommendedExecutable(info, dir), {
    executable: path.join(dir, "bin", "boiii.exe"),
    source: "community",
  });
});

test("keeps the current executable when it is already the pick", async () => {
  const dir = gameFolder(["bin/boiii.exe"]);
  const { recommendedExecutable } = load({ 7: { executable: "BIN/boiii.exe" } });
  const info = { gameID: "7", executable: path.join(dir, "bin", "boiii.exe") };
  assert.equal(await recommendedExecutable(info, dir), null);
});

test("never replaces a chosen or working executable", async () => {
  const dir = gameFolder(["Game.exe", "launcher.exe"]);
  const { recommendedExecutable } = load({ 7: { executable: "launcher.exe" } });
  const executable = path.join(dir, "Game.exe");
  assert.equal(
    await recommendedExecutable(
      { gameID: "7", executable, executableUserSet: true },
      dir
    ),
    null
  );
  assert.equal(
    await recommendedExecutable(
      { gameID: "7", executable, launchOutcomes: { "game.exe": "ok" } },
      dir
    ),
    null
  );
});

test("ignores picks missing from this release or outside the folder", async () => {
  const dir = gameFolder(["Game.exe"]);
  const info = { gameID: "7", executable: path.join(dir, "Game.exe") };
  assert.equal(
    await load({ 7: { executable: "missing.exe" } }).recommendedExecutable(info, dir),
    null
  );
  assert.equal(
    await load({ 7: { executable: "../Game.exe" } }).recommendedExecutable(info, dir),
    null
  );
});

test("reports quick exits and working sessions once each", async () => {
  const dir = gameFolder(["bin/game.exe"]);
  const gameInfoPath = path.join(dir, "game.ascendara.json");
  fs.writeFileSync(gameInfoPath, JSON.stringify({ gameID: "7" }));
  const { reportLaunchOutcome, reports } = load({});
  const session = {
    gameInfoPath,
    gameDirectory: dir,
    executable: path.join(dir, "bin", "game.exe"),
  };

  await reportLaunchOutcome({ ...session, durationMs: 2000, quickExit: true });
  await reportLaunchOutcome({ ...session, durationMs: 1500, quickExit: true });
  await reportLaunchOutcome({ ...session, durationMs: 20000, quickExit: false });
  await reportLaunchOutcome({ ...session, durationMs: 120000, quickExit: false });

  assert.deepEqual(reports, [
    { gameID: "7", executable: "bin/game.exe", outcome: "fail" },
    { gameID: "7", executable: "bin/game.exe", outcome: "ok" },
  ]);
  const info = JSON.parse(fs.readFileSync(gameInfoPath, "utf8"));
  assert.deepEqual(info.launchOutcomes, { "bin/game.exe": "ok" });
});

test("retries a report the API could not take", async () => {
  const dir = gameFolder(["game.exe"]);
  const gameInfoPath = path.join(dir, "game.ascendara.json");
  fs.writeFileSync(gameInfoPath, JSON.stringify({ gameID: "7" }));
  const { reportLaunchOutcome } = load({}, { reportStatus: 503 });
  await reportLaunchOutcome({
    gameInfoPath,
    gameDirectory: dir,
    executable: path.join(dir, "game.exe"),
    durationMs: 90000,
    quickExit: false,
  });
  assert.equal(
    JSON.parse(fs.readFileSync(gameInfoPath, "utf8")).launchOutcomes,
    undefined
  );
});

test("goes back to the detected executable when the pick crashed here", async () => {
  const dir = gameFolder(["BlackOps3.exe", "boiii.exe"]);
  const { recommendedExecutable } = load({ 7: { executable: "boiii.exe" } });
  const info = {
    gameID: "7",
    executable: path.join(dir, "boiii.exe"),
    detectedExecutable: path.join(dir, "BlackOps3.exe"),
    launchOutcomes: { "boiii.exe": "fail" },
  };
  assert.deepEqual(await recommendedExecutable(info, dir), {
    executable: path.join(dir, "BlackOps3.exe"),
    source: "detected",
  });
  // Once back, the failed pick is not used again
  info.executable = path.join(dir, "BlackOps3.exe");
  assert.equal(await recommendedExecutable(info, dir), null);
});

test("stays put when both the pick and the detected executable crashed", async () => {
  const dir = gameFolder(["BlackOps3.exe", "boiii.exe"]);
  const { recommendedExecutable } = load({ 7: { executable: "boiii.exe" } });
  const info = {
    gameID: "7",
    executable: path.join(dir, "boiii.exe"),
    detectedExecutable: path.join(dir, "BlackOps3.exe"),
    launchOutcomes: { "boiii.exe": "fail", "blackops3.exe": "fail" },
  };
  assert.equal(await recommendedExecutable(info, dir), null);
});
