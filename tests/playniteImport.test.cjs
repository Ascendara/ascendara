const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { parseLiteDB, PAGE_SIZE } = require("../electron/modules/library/litedb-reader");
const {
  playniteDatabaseCandidates,
  playActionPath,
  detectPlaynite,
  importPlaynite,
} = require("../electron/modules/library/playnite-import");

// BSON as LiteDB 4 writes it: strings, Guids (binary subtype 4, .NET byte
// order), dates as UTC milliseconds, longs for ulong
const guid = text => {
  const hex = Buffer.from(text.replace(/-/g, ""), "hex");
  return {
    guid: Buffer.from([
      hex[3],
      hex[2],
      hex[1],
      hex[0],
      hex[5],
      hex[4],
      hex[7],
      hex[6],
      ...hex.subarray(8),
    ]),
  };
};
const long = value => ({ long: BigInt(value) });

function bson(value, isArray = Array.isArray(value)) {
  const parts = [];
  const entries = isArray
    ? value.map((item, index) => [String(index), item])
    : Object.entries(value);
  for (const [name, item] of entries) {
    const key = Buffer.concat([Buffer.from(name), Buffer.from([0])]);
    if (typeof item === "string") {
      const text = Buffer.from(item);
      const length = Buffer.alloc(4);
      length.writeInt32LE(text.length + 1);
      parts.push(Buffer.from([0x02]), key, length, text, Buffer.from([0]));
    } else if (typeof item === "boolean") {
      parts.push(Buffer.from([0x08]), key, Buffer.from([item ? 1 : 0]));
    } else if (typeof item === "number") {
      const number = Buffer.alloc(4);
      number.writeInt32LE(item);
      parts.push(Buffer.from([0x10]), key, number);
    } else if (item instanceof Date) {
      const date = Buffer.alloc(8);
      date.writeBigInt64LE(BigInt(item.getTime()));
      parts.push(Buffer.from([0x09]), key, date);
    } else if (item?.long !== undefined) {
      const number = Buffer.alloc(8);
      number.writeBigInt64LE(item.long);
      parts.push(Buffer.from([0x12]), key, number);
    } else if (item?.guid) {
      const header = Buffer.alloc(5);
      header.writeInt32LE(16);
      header[4] = 0x04;
      parts.push(Buffer.from([0x05]), key, header, item.guid);
    } else if (Array.isArray(item)) {
      parts.push(Buffer.from([0x04]), key, bson(item, true));
    } else {
      parts.push(Buffer.from([0x03]), key, bson(item));
    }
  }
  const body = Buffer.concat(parts);
  const length = Buffer.alloc(4);
  length.writeInt32LE(body.length + 5);
  return Buffer.concat([length, body, Buffer.from([0])]);
}

function page(
  id,
  type,
  { next = 0xffffffff, itemCount = 0, content = Buffer.alloc(0) } = {}
) {
  const buffer = Buffer.alloc(PAGE_SIZE);
  buffer.writeUInt32LE(id, 0);
  buffer[4] = type;
  buffer.writeUInt32LE(0xffffffff, 5);
  buffer.writeUInt32LE(next, 9);
  buffer.writeUInt16LE(itemCount, 13);
  content.copy(buffer, 25);
  return buffer;
}

// A LiteDB 4 file: header, a collection page, an index page (ignored), data
// pages, and documents over a page long continued in extend pages
function liteDBFile(documents) {
  const pages = [];
  const header = Buffer.concat([
    Buffer.from("** This is a LiteDB file **"),
    Buffer.from([7]),
  ]);
  pages.push(page(0, 1, { content: header }));
  pages.push(page(1, 2));
  pages.push(page(2, 3, { itemCount: 1, content: Buffer.from("index noise") }));
  const blocks = [];
  for (const document of documents) {
    const data = bson(document);
    const block = Buffer.alloc(8);
    block.writeUInt16LE(blocks.length, 0);
    if (data.length + 8 > PAGE_SIZE - 25) {
      const chunks = [];
      for (let offset = 0; offset < data.length; offset += PAGE_SIZE - 25)
        chunks.push(data.subarray(offset, offset + PAGE_SIZE - 25));
      block.writeUInt16LE(0, 6);
      blocks.push({ block, chunks });
    } else {
      block.writeUInt32LE(0xffffffff, 2);
      block.writeUInt16LE(data.length, 6);
      blocks.push({ block: Buffer.concat([block, data]) });
    }
  }
  // One data page per block keeps extend page ids simple to place
  for (const entry of blocks) {
    const dataPageId = pages.length;
    // Its extend pages follow right after it
    if (entry.chunks) entry.block.writeUInt32LE(dataPageId + 1, 2);
    pages.push(page(dataPageId, 4, { itemCount: 1, content: entry.block }));
    entry.chunks?.forEach((chunk, index) => {
      const id = pages.length;
      const last = index === entry.chunks.length - 1;
      pages.push(
        page(id, 5, {
          next: last ? 0xffffffff : id + 1,
          itemCount: chunk.length,
          content: chunk,
        })
      );
    });
  }
  return Buffer.concat(pages);
}

test("reads LiteDB 4 documents, including ones continued in extend pages", () => {
  const long = "x".repeat(9000);
  const { documents, unreadable } = parseLiteDB(
    liteDBFile([
      { _id: guid("01020304-0506-0708-090a-0b0c0d0e0f10"), Name: "Small", Count: 3 },
      { Name: "Big", Description: long, Tags: ["a", "b"] },
    ])
  );
  assert.equal(unreadable, 0);
  assert.deepEqual(documents[0], {
    _id: "01020304-0506-0708-090a-0b0c0d0e0f10",
    Name: "Small",
    Count: 3,
  });
  assert.equal(documents[1].Description, long);
  assert.deepEqual(documents[1].Tags, ["a", "b"]);
  assert.throws(() => parseLiteDB(Buffer.alloc(PAGE_SIZE)), /Not a LiteDB file/);
});

test("finds the play action's executable", () => {
  const installDir = path.resolve("/games/Celeste");
  assert.equal(
    playActionPath({
      InstallDirectory: installDir,
      GameActions: [
        { Type: "URL", Path: "https://example.com", IsPlayAction: true },
        { Type: "File", Path: "{InstallDir}/Celeste.exe", IsPlayAction: true },
      ],
    }),
    path.join(installDir, "Celeste.exe")
  );
  assert.equal(
    playActionPath({
      InstallDirectory: installDir,
      GameActions: [{ Type: "File", Path: "bin/game.exe" }],
    }),
    path.join(installDir, "bin", "game.exe")
  );
  assert.equal(
    playActionPath({
      GameActions: [{ Type: "Emulator", Path: "rom.iso", IsPlayAction: true }],
    }),
    null
  );
  assert.equal(
    playActionPath({ GameActions: [{ Type: "File", Path: "{PlayniteDir}/x.exe" }] }),
    null
  );
  assert.equal(playActionPath({}), null);
});

test("uses the library folder from Playnite's config", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "playnite-config-"));
  const env = { APPDATA: root };
  assert.deepEqual(await playniteDatabaseCandidates(env), [
    path.join(root, "Playnite", "library"),
  ]);
  fs.mkdirSync(path.join(root, "Playnite"));
  fs.writeFileSync(
    path.join(root, "Playnite", "config.json"),
    JSON.stringify({ DatabasePath: "D:\\Playnite Library" })
  );
  assert.deepEqual(await playniteDatabaseCandidates(env), [
    "D:\\Playnite Library",
    path.join(root, "Playnite", "library"),
  ]);
});

test("imports launchable games and brings playtime over to matching games", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "playnite-import-"));
  const gameFolder = path.join(root, "Installs", "Celeste");
  fs.mkdirSync(gameFolder, { recursive: true });
  fs.writeFileSync(path.join(gameFolder, "Celeste.exe"), "");

  // Already in Ascendara: a downloaded game and one with a playtime the user set
  const library = path.join(root, "Library");
  for (const [name, extra] of [
    ["Hades", {}],
    ["Hollow Knight", { playTimeAdjustment: 60 }],
  ]) {
    fs.mkdirSync(path.join(library, name), { recursive: true });
    fs.writeFileSync(
      path.join(library, name, `${name}.ascendara.json`),
      JSON.stringify({ game: name, playTime: 120, ...extra })
    );
  }

  const database = path.join(root, "playnite-library");
  fs.mkdirSync(database);
  fs.writeFileSync(
    path.join(database, "games.db"),
    liteDBFile([
      {
        _id: guid("11111111-2222-3333-4444-555555555555"),
        Name: "Celeste",
        IsInstalled: true,
        InstallDirectory: gameFolder,
        Playtime: long(7200),
        Favorite: true,
        LastActivity: new Date("2026-01-02T03:04:05Z"),
        GameActions: [
          {
            Type: "File",
            Path: "{InstallDir}\\Celeste.exe".replace(/\\/g, path.sep),
            IsPlayAction: true,
          },
        ],
      },
      // Launched through Playnite's Steam plugin: playtime only
      { Name: "Hades", IsInstalled: true, Playtime: long(3600) },
      { Name: "Hollow Knight", IsInstalled: true, Playtime: long(5400) },
      { Name: "Not In Ascendara", IsInstalled: false, Playtime: long(900) },
      { Name: "Never Played", IsInstalled: false },
    ])
  );

  const settings = { downloadDirectory: library };
  assert.deepEqual(await detectPlaynite({ database, settings }), {
    found: true,
    games: ["Celeste"],
    notLaunchable: 2,
    playtimeGames: 3,
  });

  const options = { database, downloadAssets: async () => {} };
  assert.deepEqual(await importPlaynite(settings, options), {
    success: true,
    games: { imported: 1, skipped: 0, failed: 0 },
    playtime: { updated: 1, skipped: 2 },
  });

  const [celeste] = JSON.parse(
    fs.readFileSync(path.join(library, "games.json"), "utf8")
  ).games;
  assert.equal(celeste.launcher, "playnite");
  assert.equal(celeste.launcherId, "11111111-2222-3333-4444-555555555555");
  assert.equal(celeste.playTimeAdjustment, 7200);
  assert.equal(celeste.playTime, undefined);
  assert.equal(celeste.favorite, true);
  assert.equal(celeste.lastPlayed, "2026-01-02T03:04:05.000Z");

  const read = name =>
    JSON.parse(
      fs.readFileSync(path.join(library, name, `${name}.ascendara.json`), "utf8")
    );
  // Tracked playtime is left alone; Playnite's goes in the local adjustment
  assert.deepEqual(read("Hades"), {
    game: "Hades",
    playTime: 120,
    playTimeAdjustment: 3600,
  });
  assert.equal(read("Hollow Knight").playTimeAdjustment, 60);

  // Running it again changes nothing
  assert.deepEqual(await importPlaynite(settings, options), {
    success: true,
    games: { imported: 0, skipped: 1, failed: 0 },
    playtime: { updated: 0, skipped: 3 },
  });

  assert.deepEqual(await importPlaynite(settings, { ...options, games: false }), {
    success: true,
    games: null,
    playtime: { updated: 0, skipped: 3 },
  });
});
