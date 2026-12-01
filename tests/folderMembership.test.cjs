const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const store = new Map();
global.localStorage = {
  getItem: key => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, value),
};

const installed = name => ({
  game: name,
  _sourceDir: "D:/Games",
  executable: `D:/Games/${name}/game.exe`,
  isCustom: false,
});

test("a game that goes missing gets its folder back", async () => {
  const { reconcileFolderItems } = await loadModule("src/lib/libraryConflicts.js");
  const [a, b] = [installed("A"), { ...installed("B"), gameID: "b1" }];
  const without = reconcileFolderItems([b, a], [a]);
  assert.deepEqual(without, [{ game: "B", name: "B", gameID: "b1", _missing: true }, a]);
  // Saving it again while it is still gone changes nothing
  assert.deepEqual(reconcileFolderItems(without, [a]), without);
  assert.deepEqual(reconcileFolderItems(without, [a, b]), [b, a]);
});

test("a missing game still belongs to its folder but is not counted as installed", async () => {
  const folders = await loadModule("src/lib/folderManager.js");
  store.set(
    "library-folders",
    JSON.stringify([
      {
        game: "F",
        isFolder: true,
        items: [{ game: "A", _missing: true }, installed("B")],
      },
    ])
  );
  assert.deepEqual(
    folders.getGamesInFolders().map(game => game.game),
    ["B"]
  );
  assert.deepEqual(
    folders.filterGamesNotInFolders([installed("A"), installed("C")]).map(g => g.game),
    ["C"]
  );
});

test("forgetting a game clears its folders and folder favorites", async () => {
  const folders = await loadModule("src/lib/folderManager.js");
  store.set(
    "library-folders",
    JSON.stringify([
      { game: "F", items: [installed("A"), installed("B")] },
      { game: "G", items: [installed("A")] },
    ])
  );
  store.set("folder-favorites", JSON.stringify({ F: ["A", "B"] }));
  folders.forgetGameInFolders("A");
  assert.deepEqual(
    folders.loadFolders().map(folder => folder.items.map(item => item.game)),
    [["B"], []]
  );
  assert.deepEqual(JSON.parse(store.get("folder-favorites")), { F: ["B"] });
});

test("folders match titles whatever their casing", async () => {
  const folders = await loadModule("src/lib/folderManager.js");
  store.set(
    "library-folders",
    JSON.stringify([{ game: "F", items: [{ game: "Some: Game", _missing: true }] }])
  );
  assert.deepEqual(folders.filterGamesNotInFolders([{ game: "some game" }]), []);
  folders.removeGameFromFolder("some game", "F");
  assert.deepEqual(folders.loadFolders()[0].items, []);
});

test("renaming a game keeps its folders and folder favorites", async () => {
  const folders = await loadModule("src/lib/folderManager.js");
  store.set(
    "library-folders",
    JSON.stringify([{ game: "F", items: [{ game: "Old", name: "Old", _missing: true }] }])
  );
  store.set("folder-favorites", JSON.stringify({ F: ["Old"] }));
  folders.renameGameInFolders("Old", "New");
  assert.deepEqual(folders.loadFolders()[0].items, [
    { game: "New", name: "New", _missing: true },
  ]);
  assert.deepEqual(JSON.parse(store.get("folder-favorites")), { F: ["New"] });
});
