const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { createStoreGames } = require("../electron/modules/store-accounts/games.js");

const owned = {
  steam: { games: [{ id: "10" }, { id: "20" }] },
  epic: { games: [{ id: "ns:item:App" }] },
};
const setup = (discover, records = owned) =>
  createStoreGames({
    vault: { read: store => records[store] || null },
    directory: "unused",
    discover,
    sessions: { isRunning: () => false },
  });

test("installed games are found for every connected store with one scan each", async () => {
  const scanned = [];
  const games = setup(async store => {
    scanned.push(store);
    return {
      games:
        store === "steam"
          ? [
              { launcher: "steam", launcherId: "20" },
              { launcher: "steam", launcherId: "99" },
            ]
          : [{ launcher: "epic", launcherId: "App" }],
      warnings: [],
    };
  });
  const expected = { steam: ["20"], epic: ["ns:item:App"], gog: null };
  assert.deepEqual(await games.installedGames(), expected);
  assert.equal((await games.details("steam", "20")).installed, true);
  assert.equal((await games.details("steam", "10")).installed, false);
  assert.deepEqual(scanned.sort(), ["epic", "steam"]);
});

test("a store that can't be checked is unknown, not empty", async () => {
  const games = setup(async store => {
    if (store === "steam") throw new Error("no access");
    return { games: [], warnings: ["epic: no access"] };
  });
  assert.deepEqual(await games.installedGames(), { steam: null, epic: null, gog: null });
  const none = setup(async () => ({ games: [], warnings: ["Other: odd manifest"] }));
  assert.deepEqual((await none.installedGames()).steam, []);
  const locked = createStoreGames({
    vault: {
      read: () => {
        throw new Error("locked");
      },
    },
    directory: "unused",
    discover: async () => ({ games: [], warnings: [] }),
  });
  assert.equal((await locked.installedGames()).steam, null);
});

test("an unknown store keeps its last known installed games", async () => {
  const { mergeInstalledStoreGames, markInstalledStoreGames, storeLibraryEntries } =
    await loadModule("src/lib/storeLibrary.js");
  const installed = mergeInstalledStoreGames(
    { steam: ["1"], epic: ["a"] },
    { steam: null, epic: [], gog: null }
  );
  assert.deepEqual(installed, { steam: ["1"], epic: [] });
  const accounts = markInstalledStoreGames(
    [
      {
        store: "steam",
        connected: true,
        games: [
          { id: "1", name: "A" },
          { id: "2", name: "B" },
        ],
      },
    ],
    installed
  );
  const entries = storeLibraryEntries(accounts, { enabled: true, stores: ["steam"] }, []);
  assert.deepEqual(
    entries.map(entry => [entry.game, entry.installed]),
    [
      ["A", true],
      ["B", false],
    ]
  );
});
