const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { saveCustomGame } = require("../electron/modules/library/launcher-import");

function library(t, games) {
  const downloadDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "custom-game-"));
  t.after(() => fs.rmSync(downloadDirectory, { recursive: true, force: true }));
  const file = path.join(downloadDirectory, "games.json");
  if (games) fs.writeFileSync(file, JSON.stringify({ games }));
  return {
    settings: { downloadDirectory },
    read: () => JSON.parse(fs.readFileSync(file, "utf8")).games,
  };
}

test("a game can be added without an executable", t => {
  const { settings, read } = library(t);
  saveCustomGame({ game: "Halo: Reach", executable: "" }, settings);
  const [game] = read();
  assert.equal(game.game, "Halo Reach");
  assert.equal("executable" in game, false);
  // Artwork has to land where getCustomGameDirectory accepts it
  assert.equal(
    path.dirname(game.assetDirectory),
    path.join(settings.downloadDirectory, "games", "imported")
  );
  assert.match(path.basename(game.assetDirectory), /^[a-f0-9]{24}$/);
});

test("games without an executable don't count as duplicates of each other", t => {
  const { settings, read } = library(t);
  saveCustomGame({ game: "One" }, settings);
  saveCustomGame({ game: "Two" }, settings);
  assert.equal(read().length, 2);
  assert.notEqual(read()[0].assetDirectory, read()[1].assetDirectory);
  assert.throws(() => saveCustomGame({ game: "one" }, settings), /already/);
});

test("a game with an executable keeps its artwork beside it", t => {
  const { settings, read } = library(t, [{ game: "Old", _isDeleted: true }]);
  const executable = path.resolve("games", "old.exe");
  saveCustomGame({ game: "Old", executable }, settings);
  assert.equal(read()[1].executable, executable);
  assert.equal("assetDirectory" in read()[1], false);
});

test("a title with nothing usable in it is rejected", t => {
  const { settings } = library(t);
  for (const game of ["", " ", ":?", ".."])
    assert.throws(() => saveCustomGame({ game }, settings), /Invalid/);
});
