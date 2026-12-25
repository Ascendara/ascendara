const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const small = {
  version: "1.39.12.0",
  size: "1.26 GB",
  download_links: { megadb: ["//megadb.net/a"], gofile: [] },
};
const fix = {
  kind: "fix",
  version: "3.0",
  size: "20 MB",
  download_links: { gofile: ["https://gofile.io/d/f"] },
};
const game = {
  game: "Game",
  gameID: "abc",
  version: "1.19.9.0",
  size: "111 GB",
  installSize: 5,
  isUpdating: true,
  download_links: { buzzheavier: ["https://bzzhr.to/b"] },
  other_files: [small, fix, { size: "1 GB", download_links: {} }],
};

test("only files with a usable link are offered", async () => {
  const { otherFiles } = await loadModule("src/lib/otherFiles.js");
  assert.deepEqual(otherFiles(game), [small, fix]);
  assert.deepEqual(otherFiles({}), []);
  assert.deepEqual(otherFiles(null), []);
});

test("hosts without a link are left out and links get a protocol", async () => {
  const { fileHosts } = await loadModule("src/lib/otherFiles.js");
  assert.deepEqual(fileHosts(small), [{ host: "megadb", link: "https://megadb.net/a" }]);
});

test("a picked file replaces the main download but keeps the game", async () => {
  const { withFile } = await loadModule("src/lib/otherFiles.js");
  const picked = withFile(game, small);
  assert.equal(picked.gameID, "abc");
  assert.equal(picked.version, "1.39.12.0");
  assert.equal(picked.size, "1.26 GB");
  assert.equal(picked.download_links, small.download_links);
  assert.equal(picked.installSize, undefined);
  assert.equal(picked.isUpdating, false);
  assert.equal(withFile(game, null), game);
});

test("the install guide follows the picked file", async () => {
  const { installGuide, withFile } = await loadModule("src/lib/otherFiles.js");
  const main = { ...game, installGuide: ["Extract", " ", 5] };
  assert.deepEqual(installGuide(main), ["Extract"]);
  assert.deepEqual(installGuide(withFile(main, small)), []);
  assert.deepEqual(installGuide(withFile(main, { ...small, installGuide: ["Run it"] })), [
    "Run it",
  ]);
  assert.deepEqual(installGuide(null), []);
});

test("an installed smaller version is not outdated, but a fix's version is no game", async () => {
  const { offersVersion } = await loadModule("src/lib/otherFiles.js");
  assert.equal(offersVersion(game, "1.39.12.0"), true);
  assert.equal(offersVersion(game, "1.19.9.0"), true);
  assert.equal(offersVersion(game, "3.0"), false);
  assert.equal(offersVersion(game, "1.39.12.0/v1.19.9.0"), true);
  assert.equal(offersVersion(game, "1.39.12.0/v1.0"), false);
  assert.equal(offersVersion(game, ""), false);
});
