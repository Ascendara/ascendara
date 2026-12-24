const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const store = new Map();
global.localStorage = {
  getItem: key => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, value),
};
const LATER = "play-later-games";
const FOLDERS = "library-folders";
const write = (key, value) => store.set(key, JSON.stringify(value));
const read = key => JSON.parse(store.get(key));
const load = () => loadModule("src/lib/collectionSyncLog.js");
const folder = (game, items, extra) => ({
  game,
  isFolder: true,
  isCustom: true,
  items: items.map(name => ({ game: name, name })),
  ...extra,
});
const names = game =>
  read(FOLDERS)
    .find(f => f.game === game)
    .items.map(i => i.game);

// One device's sync pass against the cloud, returning the new cloud list
async function sync(cloud, previous, isBaseline, now) {
  const log = await load();
  const { entries } = log.reconcileLog(previous, isBaseline, now);
  const merged = log.mergeEntryLists(cloud, log.toEntryList(entries), now);
  log.applyEntries(merged);
  return { cloud: log.toEntryList(merged), entries: merged };
}

beforeEach(() => store.clear());

test("a wiped PC gets Play Later and folders back", async () => {
  write(LATER, [
    { game: "A", gameID: "a1", addedAt: 5, download_links: { x: ["y"] }, dlc: undefined },
  ]);
  write(FOLDERS, [folder("RPG", ["B", "C"]), folder("Secret", [], { hidden: true })]);
  const { cloud } = await sync([], {}, true, 1000);

  store.clear();
  // The library page saves an empty folder list before the first sync
  write(FOLDERS, []);
  const { entries } = await sync(cloud, {}, true, 2000);
  assert.deepEqual(read(LATER), [{ game: "A", gameID: "a1", addedAt: 5 }]);
  assert.deepEqual(names("RPG"), ["B", "C"]);
  assert.equal(read(FOLDERS)[0].items[0]._missing, true);
  assert.equal(read(FOLDERS).find(f => f.game === "Secret").hidden, true);
  const { reconcileLog } = await load();
  assert.equal(reconcileLog(entries).changed, false);
});

test("two PCs that never synced keep everything from both", async () => {
  write(FOLDERS, [folder("RPG", ["A"])]);
  const { cloud } = await sync([], {}, true, 1000);
  write(FOLDERS, [folder("RPG", ["B"]), folder("Racing", [])]);
  await sync(cloud, {}, true, 2000);
  assert.deepEqual(names("RPG"), ["B", "A"]);
  assert.equal(read(FOLDERS).length, 2);
});

test("removals reach other devices instead of coming back", async () => {
  write(LATER, [{ game: "A" }, { game: "B" }]);
  write(FOLDERS, [folder("RPG", ["C", "D"]), folder("Old", ["E"])]);
  const first = await sync([], {}, true, 1000);
  const other = new Map(store);

  write(LATER, [{ game: "B" }]);
  write(FOLDERS, [folder("RPG", ["D"], { hidden: true })]);
  const second = await sync(first.cloud, first.entries, false, 2000);

  store.clear();
  other.forEach((value, key) => store.set(key, value));
  await sync(second.cloud, first.entries, false, 3000);
  assert.deepEqual(read(LATER), [{ game: "B" }]);
  assert.deepEqual(names("RPG"), ["D"]);
  assert.equal(read(FOLDERS).length, 1);
  assert.equal(read(FOLDERS)[0].hidden, true);
});

test("a lost or unreadable list is restored, not deleted everywhere", async () => {
  write(LATER, [{ game: "A" }]);
  write(FOLDERS, [folder("RPG", ["B"])]);
  const { cloud, entries } = await sync([], {}, true, 1000);
  store.delete(LATER);
  store.set(FOLDERS, "{broken");
  await sync(cloud, entries, false, 2000);
  assert.deepEqual(read(LATER), [{ game: "A" }]);
  assert.deepEqual(names("RPG"), ["B"]);
});

test("private-source games stay on this PC and out of the cloud", async () => {
  write(LATER, [{ game: "P", privateSource: true }]);
  write(FOLDERS, [
    { ...folder("RPG", ["A"]), items: [{ game: "Q", gameID: "private-1" }] },
  ]);
  const { cloud } = await sync([], {}, true, 1000);
  assert.deepEqual(
    cloud.map(entry => entry.key),
    ["folder:RPG"]
  );
  assert.equal(read(LATER).length, 1);
  assert.deepEqual(names("RPG"), ["Q"]);
});

test("Firestore returning fields in another order is not a change", async () => {
  const { sameEntries } = await load();
  const entry = data => ({ k: { active: true, updatedAt: 1, data } });
  assert.ok(sameEntries(entry({ a: 1, b: 2 }), entry({ b: 2, a: 1 })));
  assert.ok(!sameEntries(entry({ a: 1 }), entry({ a: 2 })));
});
