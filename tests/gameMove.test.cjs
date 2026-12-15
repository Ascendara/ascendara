const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const fse = require("fs-extra");

const handlers = new Map();
const progress = [];
let settings = {};

const realLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === "electron") {
    return {
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
      BrowserWindow: {
        getAllWindows: () => [
          {
            isDestroyed: () => false,
            webContents: { send: (_channel, data) => progress.push(data) },
          },
        ],
      },
    };
  }
  if (request === "../core/settings") {
    return { getSettingsManager: () => ({ getSettings: () => settings }) };
  }
  return realLoad.call(this, request, ...rest);
};
const {
  registerGameMoveHandlers,
  rewritePaths,
  isInstallBusy,
} = require("../electron/modules/library/gameMove");
Module._load = realLoad;

const state = { running: false, downloading: false, shortcuts: [] };
registerGameMoveHandlers({
  isGameRunning: () => state.running,
  isDownloading: () => state.downloading,
  refreshShortcuts: async info => state.shortcuts.push(info),
});
const invoke = (channel, ...args) => handlers.get(channel)({}, ...args);

const readJson = file => JSON.parse(fs.readFileSync(file, "utf8"));

function seed() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ascendara-move-"));
  const from = path.join(root, "LibraryA");
  const to = path.join(root, "LibraryB");
  const game = path.join(from, "Cool Game");
  fs.mkdirSync(path.join(game, "bin"), { recursive: true });
  fs.mkdirSync(to);
  fs.writeFileSync(path.join(game, "bin", "game.exe"), Buffer.alloc(64 * 1024, 1));
  fs.writeFileSync(path.join(game, "data.pak"), "data");
  fs.writeFileSync(
    path.join(game, "Cool Game.ascendara.json"),
    JSON.stringify({
      game: "Cool Game",
      executable: path.join(game, "bin", "game.exe"),
      executables: [path.join(game, "bin", "game.exe")],
      launchCommands: "--fast",
      downloadingData: { downloading: false, extracting: false },
    })
  );
  const backup = path.join(from, ".ascendara-updates", "Cool Game", "original");
  fs.mkdirSync(backup, { recursive: true });
  fs.writeFileSync(
    path.join(backup, "Cool Game.ascendara.json"),
    JSON.stringify({ executable: path.join(game, "bin", "game.exe") })
  );
  settings = { downloadDirectory: from, additionalDirectories: [to] };
  return { root, from, to, game };
}

const installation = from => ({ _sourceDir: from, _folderName: "Cool Game" });

beforeEach(() => {
  state.running = false;
  state.downloading = false;
  state.shortcuts = [];
  progress.length = 0;
});

test("rewritePaths moves only paths inside the old folder", () => {
  const from = path.join(os.tmpdir(), "Lib", "Game");
  const to = path.join(os.tmpdir(), "Other", "Game");
  const result = rewritePaths(
    {
      executable: path.join(from, "a.exe"),
      list: [from, path.join(from, "b", "c.exe"), `${from} Two/x.exe`],
      nested: { keep: "C:/elsewhere/game.exe", count: 3 },
    },
    from,
    to
  );
  assert.equal(result.executable, path.join(to, "a.exe"));
  assert.deepEqual(result.list, [to, path.join(to, "b", "c.exe"), `${from} Two/x.exe`]);
  assert.deepEqual(result.nested, { keep: "C:/elsewhere/game.exe", count: 3 });
});

test("isInstallBusy ignores a finished download's leftover flags", () => {
  assert.equal(isInstallBusy({ downloadingData: { downloading: false } }), false);
  assert.equal(isInstallBusy({ downloadingData: { extracting: true } }), true);
  assert.equal(isInstallBusy({ isRunning: true }), true);
});

test("lists every library with the current one marked", async () => {
  const { from, to } = seed();
  const result = await invoke("get-game-move-targets", "Cool Game", installation(from));
  assert.equal(result.success, true);
  assert.ok(result.size > 64 * 1024);
  assert.deepEqual(
    result.targets.map(t => [t.path, t.current, t.exists, t.available]),
    [
      [from, true, true, true],
      [to, false, false, true],
    ]
  );
});

test("moves within a drive and rewrites the stored paths", async () => {
  const { from, to, game } = seed();
  const result = await invoke("move-game", "Cool Game", installation(from), to);
  assert.equal(result.success, true);

  const moved = path.join(to, "Cool Game");
  const info = readJson(path.join(moved, "Cool Game.ascendara.json"));
  assert.equal(info.executable, path.join(moved, "bin", "game.exe"));
  assert.deepEqual(info.executables, [path.join(moved, "bin", "game.exe")]);
  assert.equal(info.launchCommands, "--fast");
  assert.equal(result.executable, info.executable);
  assert.equal(result._sourceDir, to);
  assert.equal(fs.existsSync(game), false);
  assert.equal(
    readJson(
      path.join(to, ".ascendara-updates", "Cool Game", "original", "Cool Game.ascendara.json")
    ).executable,
    path.join(moved, "bin", "game.exe")
  );
  assert.equal(fs.existsSync(path.join(from, ".ascendara-updates", "Cool Game")), false);
  assert.equal(state.shortcuts.length, 1);
});

test("copies across drives with progress and removes the original", async t => {
  const { from, to, game } = seed();
  const realStat = fse.stat;
  // Report the target as another device so the copy path runs
  t.mock.method(fse, "stat", async file => {
    const stats = await realStat(file);
    if (path.resolve(file) === path.resolve(to)) stats.dev += 1;
    return stats;
  });

  const result = await invoke("move-game", "Cool Game", installation(from), to);
  assert.equal(result.success, true);

  const moved = path.join(to, "Cool Game");
  assert.equal(fs.readFileSync(path.join(moved, "data.pak"), "utf8"), "data");
  assert.equal(fs.statSync(path.join(moved, "bin", "game.exe")).size, 64 * 1024);
  assert.equal(
    readJson(path.join(moved, "Cool Game.ascendara.json")).executable,
    path.join(moved, "bin", "game.exe")
  );
  assert.equal(fs.existsSync(game), false);
  assert.equal(fs.existsSync(path.join(to, ".ascendara-moving-Cool Game")), false);
  assert.ok(fs.existsSync(path.join(to, ".ascendara-updates", "Cool Game", "original")));
  assert.deepEqual(
    [...new Set(progress.map(p => p.phase))],
    ["preparing", "copying", "finishing", "done"]
  );
  const last = progress.filter(p => p.phase === "copying").at(-1);
  assert.equal(last.copied, last.total);
});

test("a cancelled copy leaves the game where it was", async t => {
  const { from, to, game } = seed();
  const realStat = fse.stat;
  t.mock.method(fse, "stat", async file => {
    const stats = await realStat(file);
    if (path.resolve(file) === path.resolve(to)) stats.dev += 1;
    return stats;
  });

  const pending = invoke("move-game", "Cool Game", installation(from), to);
  // The dialog offers Cancel once the move reports it has started
  while (!progress.length) await new Promise(resolve => setImmediate(resolve));
  assert.equal(await invoke("cancel-game-move", "Cool Game", installation(from)), true);
  const result = await pending;
  assert.deepEqual(result, { success: false, error: "cancelled" });
  assert.ok(fs.existsSync(path.join(game, "Cool Game.ascendara.json")));
  assert.deepEqual(fs.readdirSync(to), []);
});

test("refuses moves that would clash or disturb a running game", async () => {
  const { from, to } = seed();
  const move = target => invoke("move-game", "Cool Game", installation(from), target);

  assert.equal((await move(from)).error, "sameDirectory");
  assert.equal((await move(path.join(from, "..", "Unlisted"))).error, "invalidTarget");

  state.running = true;
  assert.equal((await move(to)).error, "busy");
  state.running = false;

  fs.mkdirSync(path.join(to, "Cool Game"));
  assert.equal((await move(to)).error, "exists");
  assert.ok(fs.existsSync(path.join(from, "Cool Game", "data.pak")));
});
