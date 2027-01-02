const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs-extra");
const os = require("node:os");
const path = require("node:path");

const {
  createImportBatch,
  createLauncherImporter,
  saveImportedGame,
  downloadImportedAssets,
} = require("../electron/modules/library/launcher-import");
const {
  applyPlaynitePlaytime,
  importPlaynite,
} = require("../electron/modules/library/playnite-import");
const { PAGE_SIZE } = require("../electron/modules/library/litedb-reader");
const { importHydraGames } = require("../electron/modules/library/hydra-import");
const {
  createLauncherDiscovery,
} = require("../electron/modules/library/launcher-discovery");

const VALID_PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function createCountingIo(base = fs) {
  const counts = {
    writeFile: 0,
    writeFileSync: 0,
    rename: 0,
    renameSync: 0,
    gamesJsonWrites: 0,
    writtenFiles: [],
  };
  const io = {
    readFile: (...args) => base.readFile(...args),
    readdir: (...args) => base.readdir(...args),
    stat: (...args) => base.stat(...args),
    ensureDir: (...args) => base.ensureDir(...args),
    mkdir: (...args) => base.mkdir(...args),
    unlink: (...args) => base.unlink(...args),
    writeFile: async (file, data, ...rest) => {
      counts.writeFile++;
      counts.writtenFiles.push(file);
      return base.writeFile(file, data, ...rest);
    },
    rename: async (from, to) => {
      counts.rename++;
      if (path.basename(to) === "games.json") counts.gamesJsonWrites++;
      return base.rename(from, to);
    },
    writeFileSync: (...args) => {
      counts.writeFileSync++;
      return base.writeFileSync(...args);
    },
    renameSync: (...args) => {
      counts.renameSync++;
      return base.renameSync(...args);
    },
  };
  return { io, counts };
}

test("createImportBatch matches saveImportedGame across dedup, stubs, multi-dir, and stat merges", async t => {
  const root = makeTempDir(t, "import-batch-parity-");
  const exeDir = path.join(root, "installs");
  fs.mkdirSync(exeDir, { recursive: true });
  const exeAlpha = path.join(exeDir, "alpha.exe");
  const exeUpdated = path.join(exeDir, "beta-fixed.exe");
  const exeShared = path.join(exeDir, "shared.exe");
  fs.writeFileSync(exeAlpha, "exe");
  fs.writeFileSync(exeUpdated, "exe");
  fs.writeFileSync(exeShared, "exe");

  function seedFixture(name) {
    const base = path.join(root, name);
    const primary = path.join(base, "primary");
    const extra = path.join(base, "extra");
    fs.mkdirSync(primary, { recursive: true });
    fs.mkdirSync(extra, { recursive: true });

    // Primary games.json: active record with missing exe, deleted stub, active record for tie-break
    fs.writeFileSync(
      path.join(primary, "games.json"),
      JSON.stringify(
        {
          games: [
            {
              game: "Beta Quest",
              launcher: "steam",
              launcherId: "200",
              executable: path.join(exeDir, "missing.exe"),
              playTimeAdjustment: 60,
              lastPlayed: "2024-01-01T00:00:00.000Z",
              achievementWatcher: {
                source: "steam",
                achievements: [{ achID: "A1", achieved: false }],
              },
            },
            {
              game: "Restored: Tale",
              _isDeleted: true,
              deletedAt: 12345,
              customTag: "keep-me",
              playTimeAdjustment: 300,
            },
            {
              game: "Tie Name",
              launcher: "epic",
              launcherId: "epic-1",
              executable: "",
            },
          ],
        },
        null,
        2
      )
    );

    // Installed .ascendara.json in primary
    const hadesDir = path.join(primary, "Hades");
    fs.mkdirSync(hadesDir, { recursive: true });
    fs.writeFileSync(
      path.join(hadesDir, "Hades.ascendara.json"),
      JSON.stringify({ game: "Hades", executable: exeShared })
    );

    // Additional directory games.json
    fs.writeFileSync(
      path.join(extra, "games.json"),
      JSON.stringify(
        {
          games: [
            {
              game: "Extra Only",
              launcher: "steam",
              launcherId: "999",
              executable: "",
              lastPlayed: "2024-01-01T00:00:00.000Z",
            },
          ],
        },
        null,
        2
      )
    );

    return {
      primary,
      extra,
      settings: { downloadDirectory: primary, additionalDirectories: [extra] },
    };
  }

  const candidates = [
    // New game
    {
      game: "Alpha: Zero",
      launcher: "steam",
      launcherId: "100",
      installPath: exeDir,
      executable: exeAlpha,
      playTimeAdjustment: 1200,
    },
    // Duplicate of just-added game via numeric launcherId
    {
      game: "Alpha Renamed",
      launcher: "steam",
      launcherId: 100,
      installPath: exeDir,
      executable: "",
    },
    // Existing game in primary: fills missing executable, preserves edited playtime, updates lastPlayed & achievements
    {
      game: "Beta Quest",
      launcher: "steam",
      launcherId: "200",
      installPath: exeDir,
      executable: exeUpdated,
      playTimeAdjustment: 9000,
      lastPlayed: "2025-02-01T00:00:00.000Z",
      achievementWatcher: {
        source: "steam",
        achievements: [{ achID: "A1", achieved: true }],
      },
    },
    // Matches newly updated executable from Beta Quest above
    {
      game: "Different Name Same Exe",
      launcher: "gog",
      launcherId: "555",
      installPath: exeDir,
      executable: path.join(exeDir, ".", "beta-fixed.exe"),
    },
    // Restores deleted stub, preserving customTag and user playTimeAdjustment
    {
      game: "Restored: Tale.",
      launcher: "steam",
      launcherId: "300",
      installPath: exeDir,
      executable: "",
      playTimeAdjustment: 5000,
      lastPlayed: "2025-03-01T00:00:00.000Z",
    },
    // Matches installed .ascendara.json by executable
    {
      game: "Different Hades Name",
      launcher: "steam",
      launcherId: "400",
      installPath: exeDir,
      executable: exeShared,
    },
    // Matches primary "Tie Name" (by name) AND extra "Extra Only" (by launcherId) -> primary wins!
    {
      game: "Tie Name",
      launcher: "steam",
      launcherId: "999",
      installPath: exeDir,
      executable: "",
    },
    // Updates game in additionalDirectory
    {
      game: "Extra Only",
      launcher: "steam",
      launcherId: "999",
      installPath: exeDir,
      executable: "",
      lastPlayed: "2025-04-01T00:00:00.000Z",
    },
    // Invalid Windows reserved name
    {
      game: "CON",
      launcher: "steam",
      launcherId: "888",
      installPath: exeDir,
      executable: "",
    },
  ];

  const ref = seedFixture("reference");
  const bat = seedFixture("batched");

  const refResults = [];
  const installedCache = new Map();
  for (const candidate of candidates) {
    try {
      const res = saveImportedGame(candidate, ref.settings, fs, installedCache);
      refResults.push({ status: res.status, game: res.record.game });
    } catch (err) {
      refResults.push({ error: err.message });
    }
  }

  const { io, counts } = createCountingIo();
  const batch = await createImportBatch(bat.settings, io);
  const batResults = [];
  for (const candidate of candidates) {
    try {
      const res = await batch.save(candidate);
      batResults.push({ status: res.status, game: res.record.game });
    } catch (err) {
      batResults.push({ error: err.message });
    }
  }
  assert.equal(counts.gamesJsonWrites, 0, "no disk writes before flush");
  await batch.flush();
  assert.equal(counts.writeFileSync, 0, "no synchronous writes");
  assert.equal(counts.gamesJsonWrites, 2, "one atomic write per dirty directory");

  assert.deepEqual(batResults, refResults);

  // Normalize assetDirectory prefixes (reference vs batched) before comparing persisted JSON
  const normalizeJson = (file, rootName) =>
    JSON.parse(
      fs
        .readFileSync(file, "utf8")
        .replaceAll(JSON.stringify(path.join(root, rootName)).slice(1, -1), "<ROOT>")
    );
  assert.deepEqual(
    normalizeJson(path.join(bat.primary, "games.json"), "batched"),
    normalizeJson(path.join(ref.primary, "games.json"), "reference")
  );
  assert.deepEqual(
    normalizeJson(path.join(bat.extra, "games.json"), "batched"),
    normalizeJson(path.join(ref.extra, "games.json"), "reference")
  );
});

test("createLauncherImporter batches games.json to a single async write and throttles emit with terminal flush", async t => {
  const root = makeTempDir(t, "importer-batch-");
  const library = path.join(root, "library");
  const { io, counts } = createCountingIo();
  const totalGames = 60;
  const published = [];

  const importer = createLauncherImporter({
    getSettings: () => ({ downloadDirectory: library, additionalDirectories: [] }),
    discover: async () => ({
      games: Array.from({ length: totalGames }, (_, i) => ({
        game: `Game ${String(i + 1).padStart(3, "0")}`,
        launcher: "steam",
        launcherId: String(1000 + i),
        installPath: path.join(root, "steam", `game-${i}`),
        executable: "",
      })),
      warnings: [],
    }),
    publish: state => published.push(state),
    downloadAssets: async () => "complete",
    emitThrottleMs: 120,
    assetConcurrency: 4,
    io,
  });

  assert.deepEqual(importer.start(["steam"]), { success: true });
  await importer.wait();

  const finalState = importer.snapshot();
  assert.equal(finalState.phase, "complete");
  assert.equal(finalState.imported, totalGames);
  assert.equal(finalState.skipped, 0);
  assert.equal(finalState.failed, 0);
  assert.equal(finalState.assetCompleted, totalGames);
  assert.equal(counts.writeFileSync, 0);
  assert.equal(counts.gamesJsonWrites, 1, "expected exactly 1 games.json write");

  const saved = JSON.parse(fs.readFileSync(path.join(library, "games.json"), "utf8"));
  assert.equal(saved.games.length, totalGames);

  // Throttling drastically cuts IPC publishes vs 3 * 60 + phases (~186 unthrottled)
  assert.ok(
    published.length < 25,
    `expected throttled publishes (<25), got ${published.length}`
  );
  // Terminal state must always be flushed immediately with complete counts
  const last = published[published.length - 1];
  assert.equal(last.phase, "complete");
  assert.equal(last.imported, totalGames);
  assert.equal(last.assetCompleted, totalGames);
  assert.equal(last.items.length, totalGames);
});

test("createLauncherImporter flushes partial batch on cancellation during import and cancels assets cleanly", async t => {
  const root = makeTempDir(t, "importer-cancel-");
  const library = path.join(root, "library");
  const { io, counts } = createCountingIo();
  const published = [];

  let cancelledAt = false;
  const importer = createLauncherImporter({
    getSettings: () => ({ downloadDirectory: library, additionalDirectories: [] }),
    discover: async () => ({
      games: Array.from({ length: 80 }, (_, i) => ({
        game: `Cancel Game ${i}`,
        launcher: "steam",
        launcherId: String(2000 + i),
        installPath: path.join(root, `g-${i}`),
        executable: "",
      })),
      warnings: [],
    }),
    publish: state => {
      published.push(state);
      if (!cancelledAt && state.phase === "importing" && state.items.length >= 1) {
        cancelledAt = true;
        importer.cancel();
      }
    },
    downloadAssets: async () => "complete",
    emitThrottleMs: 0,
    io,
  });

  importer.start(["steam"]);
  await importer.wait();

  const state = importer.snapshot();
  assert.equal(state.phase, "cancelled");
  assert.ok(state.imported >= 1 && state.imported < 80);
  assert.equal(counts.gamesJsonWrites, 1, "partial batch flushed once on cancel");
  const saved = JSON.parse(fs.readFileSync(path.join(library, "games.json"), "utf8"));
  assert.equal(saved.games.length, state.imported);
  assert.equal(published[published.length - 1].phase, "cancelled");

  // Also test cancellation during the assets phase
  const library2 = path.join(root, "library2");
  let startedAssets = 0;
  const assetPublished = [];
  const importer2 = createLauncherImporter({
    getSettings: () => ({ downloadDirectory: library2, additionalDirectories: [] }),
    discover: async () => ({
      games: Array.from({ length: 20 }, (_, i) => ({
        game: `Asset Cancel ${i}`,
        launcher: "steam",
        launcherId: String(9000 + i),
        installPath: path.join(root, `ac-${i}`),
        executable: "",
      })),
      warnings: [],
    }),
    publish: state => assetPublished.push(state),
    downloadAssets: async () => {
      startedAssets++;
      if (startedAssets === 2) importer2.cancel();
      await new Promise(resolve => setTimeout(resolve, 15));
      return "complete";
    },
    assetConcurrency: 2,
    emitThrottleMs: 100,
  });
  importer2.start(["steam"]);
  await importer2.wait();
  assert.equal(importer2.snapshot().phase, "cancelled");
  assert.ok(
    startedAssets < 20,
    `expected remaining assets skipped, started=${startedAssets}`
  );
  assert.equal(assetPublished[assetPublished.length - 1].phase, "cancelled");
});

test("downloadImportedAssets downloads grid/hero/logo concurrently and respects AbortSignal", async t => {
  const root = makeTempDir(t, "assets-parallel-");
  const assetDir = path.join(root, "games", "imported", "abc123");

  let inFlight = 0;
  let maxInFlight = 0;
  const status = await downloadImportedAssets(
    { game: "Portal 2", assetDirectory: assetDir },
    {
      getImageUrls: async () => ({
        grid: "https://cdn2.steamgriddb.com/grid/1.png",
        hero: "https://cdn2.steamgriddb.com/hero/2.png",
        logo: "https://cdn2.steamgriddb.com/logo/3.png",
      }),
      download: async () => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise(resolve => setTimeout(resolve, 25));
        inFlight--;
        return { data: VALID_PNG };
      },
    }
  );
  assert.equal(status, "complete");
  assert.equal(maxInFlight, 3, "all 3 CDN assets should download concurrently");
  assert.ok(fs.existsSync(path.join(assetDir, "grid.ascendara.png")));
  assert.ok(fs.existsSync(path.join(assetDir, "hero.ascendara.png")));
  assert.ok(fs.existsSync(path.join(assetDir, "logo.ascendara.png")));

  // Partial failure returns "partial"
  const partialDir = path.join(root, "games", "imported", "partial123");
  const partialStatus = await downloadImportedAssets(
    { game: "Portal 2", assetDirectory: partialDir },
    {
      getImageUrls: async () => ({
        grid: "https://cdn2.steamgriddb.com/grid/1.png",
        hero: "https://cdn2.steamgriddb.com/hero/2.png",
        logo: "https://cdn2.steamgriddb.com/logo/3.png",
      }),
      download: async url => {
        if (url.includes("/hero/")) throw new Error("network");
        return { data: VALID_PNG };
      },
    }
  );
  assert.equal(partialStatus, "partial");

  // Pre-aborted signal skips network calls
  const abortedDir = path.join(root, "games", "imported", "aborted123");
  const ac = new AbortController();
  ac.abort();
  let called = 0;
  const abortedStatus = await downloadImportedAssets(
    { game: "Portal 2", assetDirectory: abortedDir },
    {
      signal: ac.signal,
      getImageUrls: async () => {
        called++;
        return { grid: "https://cdn2.steamgriddb.com/grid/1.png" };
      },
    }
  );
  assert.equal(abortedStatus, "missing");
  assert.equal(called, 0);
});

test("createLauncherImporter downloads assets across games with bounded concurrency", async t => {
  const root = makeTempDir(t, "importer-assets-conc-");
  const library = path.join(root, "library");
  let inFlight = 0;
  let maxInFlight = 0;

  const importer = createLauncherImporter({
    getSettings: () => ({ downloadDirectory: library, additionalDirectories: [] }),
    discover: async () => ({
      games: Array.from({ length: 12 }, (_, i) => ({
        game: `Art Game ${i}`,
        launcher: "steam",
        launcherId: String(3000 + i),
        installPath: path.join(root, `art-${i}`),
        executable: "",
      })),
      warnings: [],
    }),
    downloadAssets: async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(resolve => setTimeout(resolve, 20));
      inFlight--;
      return "complete";
    },
    assetConcurrency: 4,
  });

  importer.start(["steam"]);
  await importer.wait();

  assert.equal(importer.snapshot().phase, "complete");
  assert.equal(importer.snapshot().assetCompleted, 12);
  assert.ok(maxInFlight >= 2 && maxInFlight <= 4, `maxInFlight=${maxInFlight}`);
});

test("applyPlaynitePlaytime batches updates into a single async games.json write", async t => {
  const root = makeTempDir(t, "playnite-batch-");
  const library = path.join(root, "library");
  fs.mkdirSync(library, { recursive: true });

  const games = Array.from({ length: 40 }, (_, i) => ({
    game: `Playnite Game ${i}`,
    launcher: "steam",
    launcherId: String(4000 + i),
    ...(i % 10 === 0 ? { playTimeAdjustment: 99 } : {}),
  }));
  fs.writeFileSync(path.join(library, "games.json"), JSON.stringify({ games }, null, 2));

  const times = games.map((g, i) => ({ game: g.game, seconds: (i + 1) * 600 }));
  const { io, counts } = createCountingIo();

  const res = await applyPlaynitePlaytime(times, { downloadDirectory: library }, io);
  assert.deepEqual(res, { updated: 36, skipped: 4 });
  assert.equal(counts.writeFileSync, 0);
  assert.equal(counts.gamesJsonWrites, 1, "expected 1 batched write for 36 updates");

  const updated = JSON.parse(
    fs.readFileSync(path.join(library, "games.json"), "utf8")
  ).games;
  assert.equal(updated[0].playTimeAdjustment, 99);
  assert.equal(updated[1].playTimeAdjustment, 1200);
  assert.equal(updated[39].playTimeAdjustment, 24000);

  // Re-running changes nothing and performs zero writes
  const { io: io2, counts: counts2 } = createCountingIo();
  const res2 = await applyPlaynitePlaytime(times, { downloadDirectory: library }, io2);
  assert.deepEqual(res2, { updated: 0, skipped: 40 });
  assert.equal(counts2.gamesJsonWrites, 0);
});

test("importHydraGames and importPlaynite batch games.json writes", async t => {
  const root = makeTempDir(t, "hydra-playnite-batch-");
  const library = path.join(root, "library");
  const installs = path.join(root, "installs");
  fs.mkdirSync(installs, { recursive: true });

  // Build a minimal Hydra LevelDB log with 25 installed games
  function varint(value) {
    const bytes = [];
    while (value >= 0x80) {
      bytes.push((value & 0x7f) | 0x80);
      value >>>= 7;
    }
    bytes.push(value);
    return Buffer.from(bytes);
  }
  const ops = [];
  for (let i = 0; i < 25; i++) {
    const exe = path.join(installs, `hydra-${i}.exe`);
    fs.writeFileSync(exe, "");
    ops.push([
      `!games!steam:${5000 + i}`,
      {
        title: `Hydra Game ${i}`,
        shop: "steam",
        objectId: String(5000 + i),
        executablePath: exe,
        playTimeInMilliseconds: 3_600_000,
        isDeleted: false,
      },
    ]);
  }
  const header = Buffer.alloc(12);
  header.writeBigUInt64LE(1n, 0);
  header.writeUInt32LE(ops.length, 8);
  const body = ops.flatMap(([key, value]) => {
    const k = Buffer.from(key);
    const v = Buffer.from(JSON.stringify(value));
    return [Buffer.from([1]), varint(k.length), k, varint(v.length), v];
  });
  const batchBuf = Buffer.concat([header, ...body]);
  const frame = Buffer.alloc(7);
  frame.writeUInt16LE(batchBuf.length, 4);
  frame[6] = 1;
  const hydraDb = path.join(root, "hydra-db");
  fs.mkdirSync(hydraDb, { recursive: true });
  fs.writeFileSync(path.join(hydraDb, "CURRENT"), "MANIFEST-000001\n");
  fs.writeFileSync(path.join(hydraDb, "000003.log"), Buffer.concat([frame, batchBuf]));

  const { io, counts } = createCountingIo();
  const hydraRes = await importHydraGames(
    { downloadDirectory: library },
    { database: hydraDb, downloadAssets: async () => {}, io }
  );
  assert.deepEqual(hydraRes, { success: true, imported: 25, skipped: 0, failed: 0 });
  assert.equal(counts.writeFileSync, 0);
  assert.equal(counts.gamesJsonWrites, 1, "Hydra import writes games.json once");

  // Build a minimal LiteDB 4 fixture with 15 launchable Playnite games + playtime
  function bsonDoc(value, isArray = Array.isArray(value)) {
    const parts = [];
    const entries = isArray
      ? value.map((item, idx) => [String(idx), item])
      : Object.entries(value);
    for (const [name, item] of entries) {
      const key = Buffer.concat([Buffer.from(name), Buffer.from([0])]);
      if (typeof item === "string") {
        const text = Buffer.from(item);
        const len = Buffer.alloc(4);
        len.writeInt32LE(text.length + 1);
        parts.push(Buffer.from([0x02]), key, len, text, Buffer.from([0]));
      } else if (typeof item === "boolean") {
        parts.push(Buffer.from([0x08]), key, Buffer.from([item ? 1 : 0]));
      } else if (typeof item === "number") {
        const num = Buffer.alloc(4);
        num.writeInt32LE(item);
        parts.push(Buffer.from([0x10]), key, num);
      } else if (Array.isArray(item)) {
        parts.push(Buffer.from([0x04]), key, bsonDoc(item, true));
      } else {
        parts.push(Buffer.from([0x03]), key, bsonDoc(item));
      }
    }
    const body = Buffer.concat(parts);
    const len = Buffer.alloc(4);
    len.writeInt32LE(body.length + 5);
    return Buffer.concat([len, body, Buffer.from([0])]);
  }
  function litePage(id, type, itemCount, content = Buffer.alloc(0)) {
    const buf = Buffer.alloc(PAGE_SIZE);
    buf.writeUInt32LE(id, 0);
    buf[4] = type;
    buf.writeUInt32LE(0xffffffff, 5);
    buf.writeUInt32LE(0xffffffff, 9);
    buf.writeUInt16LE(itemCount, 13);
    content.copy(buf, 25);
    return buf;
  }
  const playnitePages = [
    litePage(
      0,
      1,
      0,
      Buffer.concat([Buffer.from("** This is a LiteDB file **"), Buffer.from([7])])
    ),
    litePage(1, 2, 0),
  ];
  for (let i = 0; i < 15; i++) {
    const exe = path.join(installs, `playnite-${i}.exe`);
    fs.writeFileSync(exe, "");
    const doc = bsonDoc({
      _id: `playnite-${i}`,
      Name: `Playnite Batch Game ${i}`,
      IsInstalled: true,
      InstallDirectory: installs,
      Playtime: (i + 1) * 600,
      GameActions: [{ Type: "File", Path: `playnite-${i}.exe`, IsPlayAction: true }],
    });
    const block = Buffer.alloc(8);
    block.writeUInt16LE(i, 0);
    block.writeUInt32LE(0xffffffff, 2);
    block.writeUInt16LE(doc.length, 6);
    playnitePages.push(litePage(playnitePages.length, 4, 1, Buffer.concat([block, doc])));
  }
  const playniteDb = path.join(root, "playnite-db");
  fs.mkdirSync(playniteDb, { recursive: true });
  fs.writeFileSync(path.join(playniteDb, "games.db"), Buffer.concat(playnitePages));

  const playniteLibrary = path.join(root, "playnite-library");
  const { io: playniteIo, counts: playniteCounts } = createCountingIo();
  const playniteRes = await importPlaynite(
    { downloadDirectory: playniteLibrary },
    { database: playniteDb, downloadAssets: async () => {}, io: playniteIo }
  );
  assert.deepEqual(playniteRes, {
    success: true,
    games: { imported: 15, skipped: 0, failed: 0 },
    playtime: { updated: 0, skipped: 15 },
  });
  assert.equal(playniteCounts.writeFileSync, 0);
  assert.equal(
    playniteCounts.gamesJsonWrites,
    1,
    "Playnite import writes games.json once for 15 games"
  );
});

test("bounded parallel Steam, Epic, and GOG discovery preserves deterministic order and matches sequential output", async t => {
  const root = makeTempDir(t, "discovery-parallel-");

  // 1. Steam fixture with 24 manifests, including a duplicate name and a bad manifest
  const steamHome = path.join(root, "steam-home");
  const steamRoot = path.join(steamHome, ".steam", "steam");
  const steamApps = path.join(steamRoot, "steamapps");
  fs.mkdirSync(path.join(steamApps, "common"), { recursive: true });
  for (let i = 0; i < 24; i++) {
    const appid = String(10000 + i);
    const name = i === 12 ? "Steam Game 005" : `Steam Game ${String(i).padStart(3, "0")}`;
    const dirName = `GameDir_${i}`;
    fs.writeFileSync(
      path.join(steamApps, `appmanifest_${appid}.acf`),
      `"AppState"\n{\n\t"appid"\t"${appid}"\n\t"name"\t"${name}"\n\t"installdir"\t"${dirName}"\n\t"StateFlags"\t"4"\n}\n`
    );
    const installDir = path.join(steamApps, "common", dirName);
    fs.mkdirSync(installDir, { recursive: true });
    fs.writeFileSync(path.join(installDir, `game_${i}.exe`), "bin");
  }
  fs.writeFileSync(path.join(steamApps, "appmanifest_99999.acf"), "broken{{{");

  // Wrap fs.promises with inverted delays so later manifests finish before earlier ones
  let steamInFlight = 0;
  let steamMaxInFlight = 0;
  const basePromises = fs.promises;
  const delayedSteamFs = {
    stat: (...args) => basePromises.stat(...args),
    realpath: (...args) => basePromises.realpath(...args),
    readdir: (...args) => basePromises.readdir(...args),
    readFile: async (file, ...rest) => {
      if (path.basename(file).startsWith("appmanifest_")) {
        steamInFlight++;
        steamMaxInFlight = Math.max(steamMaxInFlight, steamInFlight);
        const match = /(\d+)/.exec(path.basename(file));
        const delay = match ? 20 - (Number(match[1]) % 15) : 5;
        await new Promise(resolve => setTimeout(resolve, delay));
        steamInFlight--;
      }
      return basePromises.readFile(file, ...rest);
    },
  };

  const seqSteam = await createLauncherDiscovery({
    platform: "linux",
    homedir: steamHome,
    env: {},
    concurrency: 1,
  }).discoverLauncherGames("steam");
  const parSteam = await createLauncherDiscovery({
    platform: "linux",
    homedir: steamHome,
    env: {},
    fs: delayedSteamFs,
    concurrency: 6,
  }).discoverLauncherGames("steam");

  assert.deepEqual(parSteam, seqSteam);
  assert.equal(parSteam.games.length, 23); // 24 minus 1 duplicate name
  assert.ok(
    steamMaxInFlight >= 2 && steamMaxInFlight <= 6,
    `steamMaxInFlight=${steamMaxInFlight}`
  );

  // 2. Epic fixture (win32 simulation using POSIX temp paths via custom fs)
  const programData = path.join(root, "ProgramData");
  const epicManifests = path.join(
    programData,
    "Epic",
    "EpicGamesLauncher",
    "Data",
    "Manifests"
  );
  fs.mkdirSync(epicManifests, { recursive: true });
  for (let i = 0; i < 16; i++) {
    const installDir = path.join(root, "epic-games", `E${i}`);
    fs.mkdirSync(installDir, { recursive: true });
    fs.writeFileSync(path.join(installDir, `epic_${i}.exe`), "bin");
    fs.writeFileSync(
      path.join(epicManifests, `item_${String(i).padStart(2, "0")}.item`),
      JSON.stringify({
        DisplayName: `Epic Game ${String(i).padStart(2, "0")}`,
        AppName: `app_${i}`,
        InstallLocation: installDir,
        LaunchExecutable: `epic_${i}.exe`,
      })
    );
  }
  let epicInFlight = 0;
  let epicMaxInFlight = 0;
  const delayedEpicFs = {
    stat: (...args) => basePromises.stat(...args),
    realpath: (...args) => basePromises.realpath(...args),
    readdir: (...args) => basePromises.readdir(...args),
    readFile: async (file, ...rest) => {
      if (file.endsWith(".item")) {
        epicInFlight++;
        epicMaxInFlight = Math.max(epicMaxInFlight, epicInFlight);
        await new Promise(resolve => setTimeout(resolve, 15));
        epicInFlight--;
      }
      return basePromises.readFile(file, ...rest);
    },
  };
  const seqEpic = await createLauncherDiscovery({
    platform: "win32",
    env: { ProgramData: programData },
    concurrency: 1,
  }).discoverLauncherGames("epic");
  const parEpic = await createLauncherDiscovery({
    platform: "win32",
    env: { ProgramData: programData },
    fs: delayedEpicFs,
    concurrency: 4,
  }).discoverLauncherGames("epic");
  assert.deepEqual(parEpic, seqEpic);
  assert.equal(parEpic.games.length, 16);
  assert.ok(
    epicMaxInFlight >= 2 && epicMaxInFlight <= 4,
    `epicMaxInFlight=${epicMaxInFlight}`
  );

  // 3. GOG fixture via mock registry
  const gogInstallDirs = [];
  for (let i = 0; i < 12; i++) {
    const dir = path.join(root, "gog-games", `G${i}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `gog_${i}.exe`), "bin");
    gogInstallDirs.push(dir);
  }
  const gogRegistry = {
    keys: async ({ arch }) =>
      arch === "x64"
        ? gogInstallDirs.map((_, i) => `\\SOFTWARE\\GOG.com\\Games\\${7000 + i}`)
        : [],
    values: async ({ key }) => {
      const idx = Number(key.split("\\").pop()) - 7000;
      return {
        gameName: `GOG Game ${String(idx).padStart(2, "0")}`,
        path: gogInstallDirs[idx],
        gameID: String(7000 + idx),
      };
    },
  };
  let gogInFlight = 0;
  let gogMaxInFlight = 0;
  const delayedGogFs = {
    stat: (...args) => basePromises.stat(...args),
    realpath: (...args) => basePromises.realpath(...args),
    readFile: (...args) => basePromises.readFile(...args),
    readdir: async (dir, ...rest) => {
      gogInFlight++;
      gogMaxInFlight = Math.max(gogMaxInFlight, gogInFlight);
      await new Promise(resolve => setTimeout(resolve, 15));
      gogInFlight--;
      return basePromises.readdir(dir, ...rest);
    },
  };
  const seqGog = await createLauncherDiscovery({
    platform: "win32",
    env: {},
    registry: gogRegistry,
    concurrency: 1,
  }).discoverLauncherGames("gog");
  const parGog = await createLauncherDiscovery({
    platform: "win32",
    env: {},
    registry: gogRegistry,
    fs: delayedGogFs,
    concurrency: 4,
  }).discoverLauncherGames("gog");
  assert.deepEqual(parGog, seqGog);
  assert.equal(parGog.games.length, 12);
  assert.ok(
    gogMaxInFlight >= 2 && gogMaxInFlight <= 4,
    `gogMaxInFlight=${gogMaxInFlight}`
  );
});
