const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const store = new Map();
global.localStorage = {
  getItem: key => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, value),
  removeItem: key => store.delete(key),
};
global.window = { dispatchEvent: () => {} };
beforeEach(() => store.clear());

const load = () => loadModule("src/lib/libraryCollection.js");
const names = games => games.map(game => game.game);

test("Play Later shows by default, removed games only when asked for", async () => {
  const { readCollectionDisplay, collectionEntries } = await load();
  const sources = {
    playLater: [{ game: "Saved" }],
    history: [{ game: "Removed", _isDeleted: true }],
  };
  const shown = () =>
    names(collectionEntries({ ...sources, display: readCollectionDisplay() }));
  assert.deepEqual(shown(), ["Saved"]);
  store.set("library-showHistory", "true");
  assert.deepEqual(shown(), ["Saved", "Removed"]);
  store.set("library-showPlayLater", "false");
  assert.deepEqual(shown(), ["Removed"]);
  store.set("library-installedOnly", "true");
  assert.deepEqual(shown(), []);
});

test("a game already in the library is not listed twice", async () => {
  const { collectionEntries } = await load();
  const entries = collectionEntries({
    playLater: [{ game: "Installed: Game" }, { game: "Both" }],
    history: [
      { game: "both", _isDeleted: true },
      { game: "Old", _isDeleted: true },
    ],
    display: { playLater: true, history: true },
    taken: [{ game: "installed game" }],
  });
  assert.deepEqual(names(entries), ["Both", "Old"]);
  assert.equal(entries[1]._isDeleted, undefined);
});

test("a Play Later game stays until its download is installed", async () => {
  const lib = await load();
  store.set("play-later-games", JSON.stringify([{ game: "A" }, { game: "B" }]));
  lib.markPlayLaterDownload("A");
  for (const record of [
    { game: "A", _isDownloading: true },
    { game: "A", downloadingData: { error: true } },
    { game: "A", downloadingData: { verifying: true } },
    { game: "Other" },
  ]) {
    lib.pruneInstalledPlayLater([record]);
    assert.deepEqual(names(lib.readPlayLater()), ["A", "B"]);
  }
  // B was saved but never downloaded from Play Later, so it is left alone
  lib.pruneInstalledPlayLater([{ game: "A" }, { game: "B" }]);
  assert.deepEqual(names(lib.readPlayLater()), ["B"]);
});

test("a collection entry gives back the saved game", async () => {
  const { collectionEntries, collectionSource } = await load();
  const game = { game: "A", gameID: "1", download_links: { x: ["y"] } };
  const [entry] = collectionEntries({
    playLater: [{ ...game, downloadStarted: true }],
    display: { playLater: true },
  });
  assert.deepEqual(collectionSource(entry), game);
});

test("a folder shows remembered games only while they are in the library", async () => {
  const { resolveFolderItems } = await load();
  const items = [
    { game: "Live" },
    { game: "Saved", _missing: true },
    { game: "Gone", _missing: true },
  ];
  const entry = { game: "saved", _collection: "playLater" };
  assert.deepEqual(resolveFolderItems(items, [entry]), [items[0], entry]);
  assert.deepEqual(resolveFolderItems(items), [items[0]]);
});

test("a damaged Play Later list is treated as empty", async () => {
  const { readPlayLater } = await load();
  store.set("play-later-games", "{oops");
  assert.deepEqual(readPlayLater(), []);
  store.set("play-later-games", JSON.stringify([null, { game: "A" }]));
  assert.deepEqual(names(readPlayLater()), ["A"]);
});
