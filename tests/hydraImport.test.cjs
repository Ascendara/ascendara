const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  readLevelDB,
  snappyDecompress,
} = require("../electron/modules/library/leveldb-reader");
const {
  hydraDatabaseCandidates,
  detectHydra,
  readHydraData,
  hydraCandidates,
  hydraSources,
  importHydraGames,
} = require("../electron/modules/library/hydra-import");

function varint(value) {
  const bytes = [];
  while (value >= 0x80) {
    bytes.push((value & 0x7f) | 0x80);
    value >>>= 7;
  }
  bytes.push(value);
  return Buffer.from(bytes);
}

// One LevelDB write batch, framed as a single FULL log record
function logRecord(sequence, operations) {
  const header = Buffer.alloc(12);
  header.writeBigUInt64LE(BigInt(sequence), 0);
  header.writeUInt32LE(operations.length, 8);
  const body = operations.flatMap(([key, value]) => {
    const keyBuffer = Buffer.from(key);
    if (value === undefined)
      return [Buffer.from([0]), varint(keyBuffer.length), keyBuffer];
    const valueBuffer = Buffer.from(JSON.stringify(value));
    return [
      Buffer.from([1]),
      varint(keyBuffer.length),
      keyBuffer,
      varint(valueBuffer.length),
      valueBuffer,
    ];
  });
  const batch = Buffer.concat([header, ...body]);
  const frame = Buffer.alloc(7);
  frame.writeUInt16LE(batch.length, 4);
  frame[6] = 1;
  return Buffer.concat([frame, batch]);
}

function makeHydraDatabase(records) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hydra-import-"));
  const database = path.join(root, "hydra-db");
  fs.mkdirSync(database);
  fs.writeFileSync(path.join(database, "CURRENT"), "MANIFEST-000001\n");
  fs.writeFileSync(path.join(database, "000003.log"), Buffer.concat(records));
  return { root, database };
}

test("snappy decompresses literals and overlapping copies", () => {
  const compressed = Buffer.from([9, 0x08, ...Buffer.from("abc"), 0x09, 0x03]);
  assert.equal(snappyDecompress(compressed).toString(), "abcabcabc");
});

test("readLevelDB keeps the newest write and drops deleted keys", async () => {
  const { database } = makeHydraDatabase([
    logRecord(1, [
      ["a", 1],
      ["b", 2],
    ]),
    logRecord(3, [["a", 3], ["b"]]),
  ]);
  const { entries, unreadable } = await readLevelDB(database);
  assert.deepEqual(unreadable, []);
  assert.deepEqual([...entries.keys()], ["a"]);
  assert.equal(entries.get("a").toString(), "3");
});

test("Hydra installed games and sources become Ascendara imports", async () => {
  const { root, database } = makeHydraDatabase([]);
  const gameFolder = path.join(root, "Downloads", "Celeste");
  fs.mkdirSync(path.join(gameFolder, "bin"), { recursive: true });
  const executable = path.join(gameFolder, "bin", "Celeste.exe");
  fs.writeFileSync(executable, "");
  fs.writeFileSync(
    path.join(database, "000003.log"),
    Buffer.concat([
      logRecord(1, [
        [
          "!games!steam:504230",
          {
            title: "Celeste",
            shop: "steam",
            objectId: "504230",
            executablePath: executable,
            playTimeInMilliseconds: 7_200_500,
            lastTimePlayed: "2026-01-02T03:04:05.000Z",
            favorite: true,
            isDeleted: false,
          },
        ],
        [
          "!games!steam:1",
          { title: "Wishlisted", shop: "steam", objectId: "1", isDeleted: false },
        ],
        [
          "!games!steam:2",
          {
            title: "Removed",
            shop: "steam",
            objectId: "2",
            executablePath: executable,
            isDeleted: true,
          },
        ],
        [
          "!downloads!steam:504230",
          { downloadPath: path.join(root, "Downloads"), folderName: "Celeste" },
        ],
        [
          "!downloadSources!s1",
          {
            id: "s1",
            name: "Source One",
            url: "https://example.com/one.json",
            downloadCount: 42,
          },
        ],
        ["!downloadSources!s2", { id: "s2", name: "Bad", url: "file:///etc/passwd" }],
      ]),
    ])
  );

  const data = await readHydraData(database);
  const { candidates, notInstalled } = await hydraCandidates(data);
  assert.equal(notInstalled, 1);
  assert.deepEqual(candidates, [
    {
      game: "Celeste",
      launcher: "hydra",
      launcherId: "steam:504230",
      installPath: gameFolder,
      executable,
      executables: [executable],
      playTimeAdjustment: 7200,
      lastPlayed: "2026-01-02T03:04:05.000Z",
      favorite: true,
    },
  ]);
  assert.deepEqual(hydraSources(data), [
    { id: "s1", name: "Source One", url: "https://example.com/one.json", gamesCount: 42 },
  ]);

  const library = path.join(root, "Library");
  const settings = { downloadDirectory: library };
  const assets = [];
  const options = { database, downloadAssets: async record => assets.push(record.game) };
  assert.deepEqual(await importHydraGames(settings, options), {
    success: true,
    imported: 1,
    skipped: 0,
    failed: 0,
  });
  const saved = JSON.parse(
    fs.readFileSync(path.join(library, "games.json"), "utf8")
  ).games;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].launcher, "hydra");
  assert.equal(saved[0].playTimeAdjustment, 7200);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(assets, ["Celeste"]);

  // Running it again doesn't duplicate the game
  const again = await importHydraGames(settings, options);
  assert.equal(again.imported, 0);
  assert.equal(again.skipped, 1);
});

test("Hydra's database is looked for in each platform's userData folder", () => {
  assert.deepEqual(
    hydraDatabaseCandidates(
      "win32",
      { APPDATA: "C:\\Users\\me\\AppData\\Roaming" },
      "C:\\Users\\me"
    ),
    [
      "C:\\Users\\me\\AppData\\Roaming\\hydralauncher-native\\hydra-db",
      "C:\\Users\\me\\AppData\\Roaming\\hydralauncher\\hydra-db",
      "C:\\Users\\me\\AppData\\Roaming\\Hydra\\hydra-db",
    ]
  );
  assert.deepEqual(hydraDatabaseCandidates("linux", {}, "/home/me"), [
    "/home/me/.config/hydralauncher-native/hydra-db",
    "/home/me/.config/hydralauncher/hydra-db",
    "/home/me/.config/Hydra/hydra-db",
    "/home/me/snap/hydralauncher/current/.config/hydralauncher-native/hydra-db",
    "/home/me/snap/hydralauncher/current/.config/hydralauncher/hydra-db",
    "/home/me/snap/hydralauncher/current/.config/Hydra/hydra-db",
  ]);
  assert.equal(
    hydraDatabaseCandidates("linux", { XDG_CONFIG_HOME: "/cfg" }, "/home/me")[0],
    "/cfg/hydralauncher-native/hydra-db"
  );
  assert.equal(
    hydraDatabaseCandidates("darwin", {}, "/Users/me")[0],
    "/Users/me/Library/Application Support/hydralauncher-native/hydra-db"
  );
});

// Windows LevelDB opens its live log exclusively, so a running Hydra shows up
// as a log file that exists but can't be read
test(
  "a locked log reports Hydra as running instead of importing stale data",
  { skip: process.platform === "win32" || process.getuid?.() === 0 },
  async () => {
    const { root, database } = makeHydraDatabase([
      logRecord(1, [
        ["!downloadSources!s1", { id: "s1", url: "https://example.com/a.json" }],
      ]),
    ]);
    const log = path.join(database, "000003.log");
    fs.chmodSync(log, 0);
    try {
      assert.deepEqual(await detectHydra({ database }), { found: true, running: true });
      assert.deepEqual(
        await importHydraGames(
          { downloadDirectory: path.join(root, "Library") },
          { database }
        ),
        { success: false, error: "hydraRunning" }
      );
    } finally {
      fs.chmodSync(log, 0o644);
    }
  }
);
