const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const fse = require("fs-extra");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const dllRepair = require("../electron/modules/downloads/dllRepair");

function makeTempDir(t, prefix) {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dir = fs.realpathSync(raw);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function loadWithMocks(modulePath, mocks, afterLoad) {
  const resolved = require.resolve(modulePath);
  const prevCache = require.cache[resolved];
  delete require.cache[resolved];
  const realLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(mocks, request)) {
      return mocks[request];
    }
    return realLoad.call(this, request, parent, isMain);
  };
  try {
    const loaded = require(resolved);
    if (afterLoad) afterLoad(loaded);
    return loaded;
  } finally {
    Module._load = realLoad;
    delete require.cache[resolved];
    if (prevCache) require.cache[resolved] = prevCache;
  }
}

test("dllRepair.safePathWithStat caches ancestors, returns leaf stat, and enforces symlink/traversal security", async t => {
  const root = makeTempDir(t, "ascendara-safepath-");
  const gameDir = path.join(root, "MyGame");
  const texDir = path.join(gameDir, "assets", "textures");
  fs.mkdirSync(texDir, { recursive: true });
  for (let i = 0; i < 40; i++) {
    fs.writeFileSync(path.join(texDir, `tex_${i}.dds`), `data-${i}`);
  }
  // A regular file used as an ancestor must be rejected
  fs.writeFileSync(path.join(gameDir, "notadir"), "plain file");

  const outsideFile = path.join(root, "secret.txt");
  fs.writeFileSync(outsideFile, "secret");
  const outsideDir = path.join(root, "outside");
  fs.mkdirSync(outsideDir);
  fs.writeFileSync(path.join(outsideDir, "a.bin"), "abc");

  const leafLink = path.join(texDir, "evil.dll");
  const dirLink = path.join(gameDir, "linked_dir");
  fs.symlinkSync(outsideFile, leafLink);
  fs.symlinkSync(outsideDir, dirLink);

  const lstatCounts = new Map();
  const realLstat = fsp.lstat;
  fsp.lstat = async target => {
    lstatCounts.set(target, (lstatCounts.get(target) || 0) + 1);
    return realLstat(target);
  };
  t.after(() => {
    fsp.lstat = realLstat;
  });

  const verifiedDirs = new Set();
  const results = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      dllRepair.safePathWithStat(gameDir, `assets/textures/tex_${i}.dds`, verifiedDirs)
    )
  );

  for (let i = 0; i < 40; i++) {
    assert.equal(results[i].path, path.join(texDir, `tex_${i}.dds`));
    assert.equal(results[i].stat.isFile(), true);
    assert.equal(results[i].stat.size, `data-${i}`.length);
    assert.equal(lstatCounts.get(path.join(texDir, `tex_${i}.dds`)), 1);
  }

  // Ancestor directories are each lstat'd exactly once even under full concurrency
  assert.equal(lstatCounts.get(gameDir), 1);
  assert.equal(lstatCounts.get(path.join(gameDir, "assets")), 1);
  assert.equal(lstatCounts.get(texDir), 1);
  assert.equal(verifiedDirs.has(texDir), true);

  // Missing leaf returns { path, stat: null }
  const missingLeaf = await dllRepair.safePathWithStat(
    gameDir,
    "assets/textures/missing.dds",
    verifiedDirs
  );
  assert.equal(missingLeaf.path, path.join(texDir, "missing.dds"));
  assert.equal(missingLeaf.stat, null);

  // Missing ancestor throws ENOENT and is not cached
  await assert.rejects(
    () => dllRepair.safePathWithStat(gameDir, "missing_dir/file.bin", verifiedDirs),
    err => err.code === "ENOENT"
  );
  assert.equal(verifiedDirs.has(path.join(gameDir, "missing_dir")), false);

  // Symlinked leaf is still rejected even when its parent directory is cached
  await assert.rejects(
    () => dllRepair.safePathWithStat(gameDir, "assets/textures/evil.dll", verifiedDirs),
    /links or junctions/
  );

  // Symlinked ancestor is rejected and never cached (even if manually pre-inserted)
  await assert.rejects(
    () => dllRepair.safePathWithStat(gameDir, "linked_dir/a.bin", verifiedDirs),
    /links or junctions/
  );
  assert.equal(verifiedDirs.has(dirLink), false);
  const forged = new Set([gameDir, dirLink]);
  await assert.rejects(
    () => dllRepair.safePathWithStat(gameDir, "linked_dir/a.bin", forged),
    /links or junctions/
  );

  // Caller-side delete() / clear() invalidates internal trust so directories are re-checked
  const beforeDeleteCount = lstatCounts.get(texDir);
  verifiedDirs.delete(path.join(gameDir, "assets"));
  await dllRepair.safePathWithStat(gameDir, "assets/textures/tex_0.dds", verifiedDirs);
  assert.equal(lstatCounts.get(texDir), beforeDeleteCount + 1);

  const beforeClearCount = lstatCounts.get(texDir);
  verifiedDirs.clear();
  await dllRepair.safePathWithStat(gameDir, "assets/textures/tex_0.dds", verifiedDirs);
  assert.equal(lstatCounts.get(texDir), beforeClearCount + 1);

  // Regular file as intermediate ancestor is rejected
  await assert.rejects(
    () => dllRepair.safePathWithStat(gameDir, "notadir/child.bin", verifiedDirs),
    /links or junctions/
  );

  // Path traversal is rejected even with populated cache
  await assert.rejects(
    () => dllRepair.safePathWithStat(gameDir, "../secret.txt", verifiedDirs),
    /Unsafe repair path/
  );
});

function createDownloadsHarness(settingsRef) {
  const handlers = new Map();
  const noop = () => {};
  loadWithMocks(
    "../electron/modules/downloads/downloads",
    {
      electron: {
        ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
        app: { getPath: () => os.tmpdir() },
      },
      "../core/config": {
        isDev: true,
        isWindows: false,
        TIMESTAMP_FILE: path.join(os.tmpdir(), "ts.json"),
        getHelperPath: () => "/nonexistent",
      },
      "../core/utils": {
        sanitizeText: s => s,
        sanitizeGameName: s => s,
        getExtensionFromMimeType: () => ".jpg",
        updateTimestampFile: async () => {},
      },
      "../core/settings": {
        getSettingsManager: () => ({
          filePath: "/tmp/settings.json",
          getSettings: () => settingsRef.current,
        }),
      },
      "../core/log-safe": { linkForLog: s => s },
      "./downloaderRuntime": { prepareDownloaderRuntime: async p => p },
      "./torrentLink": {
        TORRENT_DISABLED_CODE: "TORRENT_DISABLED",
        isTorrentLink: () => false,
        assertLocalTorrentEnabled: noop,
      },
      "./downloadLiveness": {
        startDownloadWatchdog: noop,
        getDownloadStalls: () => [],
      },
      "../library/steamgrid": {
        getHeaderUrl: async () => ({ url: null }),
        previewInstallAssets: async () => ({}),
      },
      "./gameUpdateBackup": { recoverLibrary: async () => {}, finish: async () => {} },
      "../app/analytics": {
        sendAnalyticsEvent: noop,
        linkProvider: () => "direct",
        trackDownloadOutcome: noop,
      },
      "./downloadControl": {
        listHelpers: () => [],
        matchingHelpers: () => [],
        stopHelpers: async () => {},
        createOperationLock: () => (_k, fn) => fn(),
        waitForSpawn: async () => {},
        watchEarlyExit: noop,
        wasTerminated: () => false,
        missingDriveOf: () => null,
      },
      "./megadb": {
        createLinkRefresher: () => ({ isRefreshing: () => false }),
      },
      "./dllRepair": dllRepair,
      "./safekeep": { vaultRoot: () => "", stash: async () => {} },
      "./downloadManifest": { validateFileList: () => null },
      "./executableScan": { findGameExecutable: () => null },
      "./linkRefresh": {
        createLinkRefresher: () => ({ isRefreshing: () => false }),
      },
      "./autoResume": { startAutoResume: noop },
    },
    mod => mod.registerDownloadHandlers()
  );
  return (channel, ...args) => handlers.get(channel)({}, ...args);
}

test("verify-game and keep-unverified-game verify in parallel with cached ancestors and deterministic error order", async t => {
  const root = makeTempDir(t, "ascendara-verify-");
  const libraryDir = path.join(root, "Library");
  const gameName = "SampleGame";
  const gameDir = path.join(libraryDir, gameName);
  fs.mkdirSync(path.join(gameDir, "bin"), { recursive: true });
  fs.mkdirSync(path.join(gameDir, "data", "levels"), { recursive: true });
  fs.mkdirSync(path.join(gameDir, "unexpected_dir"), { recursive: true });

  const filemap = {};
  const installTime = new Date(Date.now() - 10_000);

  for (let i = 0; i < 60; i++) {
    const rel = `data/levels/level_${String(i).padStart(2, "0")}.pak`;
    const full = path.join(gameDir, rel);
    const content = `payload-${i}`;
    fs.writeFileSync(full, content);
    fs.utimesSync(full, installTime, installTime);
    filemap[rel] = { size: content.length };
  }

  // Ignored metadata/log entries should not produce errors even if missing
  filemap["header.ascendara.jpg"] = { size: 999 };
  filemap[".ascendara_backup/old.bin"] = { size: 999 };
  filemap["bin/debug.log"] = { size: 999 };

  // File modified by the game after install (mtime > filemap.mtime + 2000) is accepted
  const configRel = "bin/user.cfg";
  fs.writeFileSync(path.join(gameDir, configRel), "updated-longer-config");
  filemap[configRel] = { size: 5 };

  // Deliberate failures in known order
  filemap["bin/missing_leaf.dll"] = { size: 123 };
  filemap["missing_subdir/nested.bin"] = { size: 456 };
  const wrongSizeRel = "bin/corrupted.dll";
  fs.writeFileSync(path.join(gameDir, wrongSizeRel), "bad");
  fs.utimesSync(path.join(gameDir, wrongSizeRel), installTime, installTime);
  filemap[wrongSizeRel] = { size: 9999 };
  filemap["unexpected_dir"] = { size: 10 };

  const filemapPath = path.join(gameDir, "filemap.ascendara.json");
  fs.writeFileSync(filemapPath, JSON.stringify(filemap));
  fs.utimesSync(filemapPath, installTime, installTime);

  const infoPath = path.join(gameDir, `${gameName}.ascendara.json`);
  fs.writeFileSync(
    infoPath,
    JSON.stringify({
      game: gameName,
      downloadingData: { verifyError: [{ file: "old" }] },
      extractionSources: ["archive.zip"],
    })
  );

  const invoke = createDownloadsHarness({
    current: { downloadDirectory: libraryDir, additionalDirectories: [] },
  });

  // Spy on fs.promises.lstat to verify no redundant leaf or ancestor lstats
  const lstatCounts = new Map();
  const realLstat = fsp.lstat;
  fsp.lstat = async target => {
    lstatCounts.set(target, (lstatCounts.get(target) || 0) + 1);
    return realLstat(target);
  };
  t.after(() => {
    fsp.lstat = realLstat;
  });

  const verifyResult = await invoke("verify-game", gameName, libraryDir);
  assert.equal(verifyResult.success, false);
  assert.deepEqual(verifyResult.errors, [
    { file: "bin/missing_leaf.dll", error: "File not found", expected_size: 123 },
    { file: "missing_subdir/nested.bin", error: "File not found", expected_size: 456 },
    { file: "bin/corrupted.dll", error: "File size mismatch", expected_size: 9999 },
    { file: "unexpected_dir", error: "File size mismatch", expected_size: 10 },
  ]);

  // Every valid game file was lstat'd exactly once (no double lstat in checkInstallation)
  assert.equal(lstatCounts.get(path.join(gameDir, "data/levels/level_00.pak")), 1);
  // Shared subdirectory was lstat'd once across all 60 files
  assert.equal(lstatCounts.get(path.join(gameDir, "data", "levels")), 1);

  // keep-unverified-game removes only the failing files and preserves filemap mtime
  const keepResult = await invoke("keep-unverified-game", gameName, libraryDir);
  assert.deepEqual(keepResult, { success: true, ignored: 4 });

  const updatedFilemap = JSON.parse(fs.readFileSync(filemapPath, "utf8"));
  assert.equal("bin/missing_leaf.dll" in updatedFilemap, false);
  assert.equal("bin/corrupted.dll" in updatedFilemap, false);
  assert.equal("data/levels/level_00.pak" in updatedFilemap, true);

  const updatedInfo = JSON.parse(fs.readFileSync(infoPath, "utf8"));
  assert.equal("downloadingData" in updatedInfo, false);
  assert.equal("extractionSources" in updatedInfo, false);

  const postKeepStat = fs.statSync(filemapPath);
  assert.ok(Math.abs(postKeepStat.mtimeMs - installTime.getTime()) < 50);

  // Subsequent verify-game passes cleanly
  const reverify = await invoke("verify-game", gameName, libraryDir);
  assert.deepEqual(reverify, { success: true });
});

test("verify-game fails when any filemap entry resolves through a symlink", async t => {
  const root = makeTempDir(t, "ascendara-verify-symlink-");
  const libraryDir = path.join(root, "Library");
  const gameName = "LinkGame";
  const gameDir = path.join(libraryDir, gameName);
  fs.mkdirSync(path.join(gameDir, "ok"), { recursive: true });
  const outside = path.join(root, "outside.txt");
  fs.writeFileSync(outside, "12345");
  fs.writeFileSync(path.join(gameDir, "ok", "good.bin"), "ok");
  fs.symlinkSync(outside, path.join(gameDir, "ok", "evil.bin"));

  fs.writeFileSync(
    path.join(gameDir, "filemap.ascendara.json"),
    JSON.stringify({
      "ok/good.bin": { size: 2 },
      "ok/evil.bin": { size: 5 },
    })
  );
  fs.writeFileSync(
    path.join(gameDir, `${gameName}.ascendara.json`),
    JSON.stringify({ game: gameName })
  );

  const invoke = createDownloadsHarness({
    current: { downloadDirectory: libraryDir, additionalDirectories: [] },
  });

  const result = await invoke("verify-game", gameName, libraryDir);
  assert.equal(result.success, false);
  assert.match(result.error, /links or junctions/);
});

test("verify-game fails when a subdirectory inside the game folder is a symlink", async t => {
  const root = makeTempDir(t, "ascendara-verify-dirlink-");
  const libraryDir = path.join(root, "Library");
  const gameName = "DirLinkGame";
  const gameDir = path.join(libraryDir, gameName);
  const outsideDir = path.join(root, "Outside");
  fs.mkdirSync(gameDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, "a.bin"), "123");
  fs.symlinkSync(outsideDir, path.join(gameDir, "mods"));

  fs.writeFileSync(
    path.join(gameDir, "filemap.ascendara.json"),
    JSON.stringify({ "mods/a.bin": { size: 3 } })
  );
  fs.writeFileSync(
    path.join(gameDir, `${gameName}.ascendara.json`),
    JSON.stringify({ game: gameName })
  );

  const invoke = createDownloadsHarness({
    current: { downloadDirectory: libraryDir, additionalDirectories: [] },
  });

  const result = await invoke("verify-game", gameName, libraryDir);
  assert.equal(result.success, false);
  assert.match(result.error, /links or junctions/);
});

function createMiscHandlersHarness(settingsRef) {
  const handlers = new Map();
  const noop = () => {};
  loadWithMocks(
    "../electron/modules/app/ipc-handlers",
    {
      electron: {
        ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on: noop },
        shell: { openExternal: noop, openPath: noop, showItemInFolder: noop },
        dialog: {},
        app: { getPath: () => os.tmpdir(), relaunch: noop, exit: noop },
        BrowserWindow: { getAllWindows: () => [] },
        Notification: class {},
      },
      "../core/config": {
        API_URL: "https://api.test",
        isDev: true,
        isWindows: false,
        appDirectory: os.tmpdir(),
        APIKEY: "",
        analyticsAPI: "",
        imageKey: "",
        steamWebApiKey: "",
        TIMESTAMP_FILE: path.join(os.tmpdir(), "ts.json"),
        appBranch: "development",
        testingVersion: "",
      },
      "../core/settings": {
        getSettingsManager: () => ({
          getSettings: () => settingsRef.current,
        }),
      },
      "../core/utils": {
        sanitizeText: s => s,
        sanitizeGameName: s => s,
        getExtensionFromMimeType: () => ".jpg",
      },
      "./discord-rpc": {
        initializeDiscordRPC: noop,
        destroyDiscordRPC: noop,
        setRPCState: noop,
      },
      "../library/steamgrid": {},
      "./soundPacks": {},
      "../library/achievementFolderSearch": { searchAchievementFolders: async () => [] },
      "../core/security": {
        isSafeExternalUrl: () => true,
        isTrustedIpcSender: () => true,
      },
      "../downloads/megadb": { setWaitSeconds: noop, resolveLink: async () => "" },
      "../core/onboarding": {
        completeOnboarding: noop,
        hasCompletedOnboarding: () => true,
        resetOnboarding: noop,
      },
      "../core/auth-helper": { generateAuthHeaders: () => ({}) },
    },
    mod => mod.registerMiscHandlers()
  );
  return (channel, ...args) => handlers.get(channel)({}, ...args);
}

test("get-achievement-stamps and get-achievements-leaderboard read each games.json once asynchronously", async t => {
  const root = makeTempDir(t, "ascendara-ach-");
  const primaryDir = path.join(root, "Primary");
  const extraDir = path.join(root, "Extra");
  fs.mkdirSync(primaryDir, { recursive: true });
  fs.mkdirSync(extraDir, { recursive: true });

  // Standard games in primary & extra directories (one with legacy achievementWater)
  const stdGameA = path.join(primaryDir, "StandardA");
  fs.mkdirSync(stdGameA, { recursive: true });
  const stdFileA = path.join(stdGameA, "achievements.ascendara.json");
  fs.writeFileSync(
    stdFileA,
    JSON.stringify({
      achievementWater: { source: "legacy" },
      achievements: [
        { achID: "1", achieved: true },
        { achID: "2", achieved: true },
        { achID: "3", achieved: false },
      ],
    })
  );

  const stdGameB = path.join(extraDir, "StandardB");
  fs.mkdirSync(stdGameB, { recursive: true });
  const stdFileB = path.join(stdGameB, "achievements.ascendara.json");
  fs.writeFileSync(
    stdFileB,
    JSON.stringify({
      achievements: [{ achID: "1", unlocked: true }],
    })
  );

  // 40 custom games in primary games.json (2 with legacy achievementWater, 1 with sidecar file)
  const sidecarDir = path.join(root, "SidecarCustom");
  fs.mkdirSync(sidecarDir, { recursive: true });
  const sidecarAch = path.join(sidecarDir, "achievements.ascendara.json");
  fs.writeFileSync(
    sidecarAch,
    JSON.stringify({
      achievements: [
        { achID: "s1", isUnlocked: true },
        { achID: "s2", isUnlocked: true },
        { achID: "s3", isUnlocked: true },
        { achID: "s4", isUnlocked: true },
      ],
    })
  );

  const primaryCustomGames = [];
  for (let i = 0; i < 39; i++) {
    const unlockedCount = i % 5;
    const achievements = Array.from({ length: 5 }, (_, k) => ({
      achID: `a${k}`,
      achieved: k < unlockedCount,
    }));
    if (i < 2) {
      primaryCustomGames.push({
        game: `CustomPrimary_${i}`,
        achievementWater: { appid: 1000 + i, achievements },
      });
    } else {
      primaryCustomGames.push({
        game: `CustomPrimary_${i}`,
        achievementWatcher: { appid: 1000 + i, achievements },
      });
    }
  }
  primaryCustomGames.push({
    game: "CustomSidecar",
    executable: path.join(sidecarDir, "game.exe"),
  });

  const primaryGamesJson = path.join(primaryDir, "games.json");
  fs.writeFileSync(primaryGamesJson, JSON.stringify({ games: primaryCustomGames }));

  // 10 custom games in extra games.json
  const extraCustomGames = Array.from({ length: 10 }, (_, i) => ({
    game: `CustomExtra_${i}`,
    achievementWatcher: {
      appid: 2000 + i,
      achievements: [
        { achID: "e1", achieved: true },
        { achID: "e2", achieved: i === 0 },
      ],
    },
  }));
  const extraGamesJson = path.join(extraDir, "games.json");
  fs.writeFileSync(extraGamesJson, JSON.stringify({ games: extraCustomGames }));

  const invoke = createMiscHandlersHarness({
    current: { downloadDirectory: primaryDir, additionalDirectories: [extraDir] },
  });

  const allGames = [
    { name: "StandardA", isCustom: false },
    { name: "StandardB", isCustom: false },
    { name: "MissingStandard", isCustom: false },
    ...primaryCustomGames.map(g => ({ name: g.game, isCustom: true })),
    ...extraCustomGames.map(g => ({ name: g.game, isCustom: true })),
    { name: "MissingCustom", isCustom: true },
  ];

  // Spy on fse.readFileSync, fse.promises.readFile, fse.promises.writeFile, fse.promises.rename
  let syncReadsOfGamesJson = 0;
  const asyncReadCounts = new Map();
  const asyncRenameCounts = new Map();
  const realReadFileSync = fse.readFileSync;
  const realReadFile = fse.promises.readFile;
  const realRename = fse.promises.rename;

  fse.readFileSync = function (target, ...args) {
    if (String(target).endsWith("games.json")) syncReadsOfGamesJson++;
    return realReadFileSync.call(this, target, ...args);
  };
  fse.promises.readFile = async function (target, ...args) {
    const key = String(target);
    asyncReadCounts.set(key, (asyncReadCounts.get(key) || 0) + 1);
    return realReadFile.call(this, target, ...args);
  };
  fse.promises.rename = async function (src, dest, ...args) {
    const key = String(dest);
    asyncRenameCounts.set(key, (asyncRenameCounts.get(key) || 0) + 1);
    return realRename.call(this, src, dest, ...args);
  };
  t.after(() => {
    fse.readFileSync = realReadFileSync;
    fse.promises.readFile = realReadFile;
    fse.promises.rename = realRename;
  });

  // 1. get-achievement-stamps: reads each games.json ONCE, zero sync reads
  const stamps = await invoke("get-achievement-stamps", allGames);
  assert.equal(syncReadsOfGamesJson, 0);
  assert.equal(asyncReadCounts.get(primaryGamesJson), 1);
  assert.equal(asyncReadCounts.get(extraGamesJson), 1);

  assert.equal(stamps.StandardA, fs.statSync(stdFileA).mtimeMs);
  assert.equal(stamps.StandardB, fs.statSync(stdFileB).mtimeMs);
  assert.equal(stamps.CustomSidecar, fs.statSync(sidecarAch).mtimeMs);
  assert.equal(stamps.CustomPrimary_5, fs.statSync(primaryGamesJson).mtimeMs);
  assert.equal(stamps.CustomExtra_0, fs.statSync(extraGamesJson).mtimeMs);
  assert.equal("MissingStandard" in stamps, false);
  assert.equal("MissingCustom" in stamps, false);

  // Non-custom-only stamps call must not read games.json at all
  asyncReadCounts.clear();
  const stdOnlyStamps = await invoke("get-achievement-stamps", [
    { name: "StandardA", isCustom: false },
  ]);
  assert.equal(asyncReadCounts.get(primaryGamesJson) || 0, 0);
  assert.equal(asyncReadCounts.get(extraGamesJson) || 0, 0);
  assert.equal(stdOnlyStamps.StandardA, fs.statSync(stdFileA).mtimeMs);

  // 2. get-achievements-leaderboard: reads each games.json ONCE (+ 1 locked re-read for migration),
  //    migrates & atomically rewrites ONCE
  asyncReadCounts.clear();
  asyncRenameCounts.clear();
  const leaderboard = await invoke("get-achievements-leaderboard", allGames, {
    limit: 5,
  });

  assert.equal(syncReadsOfGamesJson, 0);
  // 1 initial read + 1 locked fresh re-read to avoid clobbering concurrent writes during migration
  assert.equal(asyncReadCounts.get(primaryGamesJson), 2);
  // Unmigrated extraGamesJson is read strictly once
  assert.equal(asyncReadCounts.get(extraGamesJson), 1);
  // Both legacy primary custom games migrated in a single atomic write
  assert.equal(asyncRenameCounts.get(primaryGamesJson), 1);
  assert.equal(asyncRenameCounts.get(extraGamesJson) || 0, 0);
  assert.equal(asyncRenameCounts.get(stdFileA), 1);

  // Subsequent leaderboard call (no pending migrations) reads each games.json strictly once
  asyncReadCounts.clear();
  asyncRenameCounts.clear();
  await invoke("get-achievements-leaderboard", allGames, { limit: 5 });
  assert.equal(asyncReadCounts.get(primaryGamesJson), 1);
  assert.equal(asyncReadCounts.get(extraGamesJson), 1);
  assert.equal(asyncRenameCounts.size, 0);

  assert.equal(leaderboard.length, 5);
  // CustomSidecar has 4/4 (100%), outranking 4/5 (80%) custom games
  assert.deepEqual(leaderboard[0], {
    gameName: "CustomSidecar",
    unlocked: 4,
    total: 4,
    percentage: 100,
  });
  assert.equal(leaderboard[1].unlocked, 4);
  assert.equal(leaderboard[1].total, 5);
  assert.equal(leaderboard[1].percentage, 80);

  // Verify legacy migrations persisted cleanly
  const migratedPrimary = JSON.parse(realReadFileSync(primaryGamesJson, "utf8")).games;
  assert.equal("achievementWater" in migratedPrimary[0], false);
  assert.ok(migratedPrimary[0].achievementWatcher);
  assert.equal("achievementWater" in migratedPrimary[1], false);
  assert.ok(migratedPrimary[1].achievementWatcher);

  const migratedStdA = JSON.parse(realReadFileSync(stdFileA, "utf8"));
  assert.equal("achievementWater" in migratedStdA, false);
  assert.deepEqual(migratedStdA.watcher, { source: "legacy" });

  // String entries and limit defaults also work properly
  const strLeaderboard = await invoke("get-achievements-leaderboard", [
    "StandardA",
    "StandardB",
  ]);
  assert.deepEqual(strLeaderboard, [
    { gameName: "StandardA", unlocked: 2, total: 3, percentage: 67 },
    { gameName: "StandardB", unlocked: 1, total: 1, percentage: 100 },
  ]);
});

test("achievement handlers skip _isDeleted stubs, handle malformed executable, deduplicate directories, and preserve concurrent games.json writes", async t => {
  const root = makeTempDir(t, "ascendara-ach-edge-");
  const primaryDir = path.join(root, "Primary");
  const extraDir = path.join(root, "Extra");
  fs.mkdirSync(primaryDir, { recursive: true });
  fs.mkdirSync(extraDir, { recursive: true });

  // Standard game for merge-game-achievements test
  const stdDir = path.join(primaryDir, "StdMerge");
  fs.mkdirSync(stdDir, { recursive: true });
  const stdAchPath = path.join(stdDir, "achievements.ascendara.json");
  fs.writeFileSync(
    stdAchPath,
    JSON.stringify({
      appid: "99001",
      achievements: [{ achID: "ACH_1", achieved: false, unlockTime: "0" }],
    })
  );

  // Primary games.json has:
  // - a _isDeleted stub for "ReinstalledCustom" (must NOT shadow active entry in Extra or later in Primary)
  // - a malformed entry with non-string executable (must NOT crash the batch)
  // - a legacy achievementWater entry to test concurrent-write preservation during migration
  const primaryGamesPath = path.join(primaryDir, "games.json");
  fs.writeFileSync(
    primaryGamesPath,
    JSON.stringify({
      games: [
        { game: "ReinstalledCustom", _isDeleted: true },
        { game: "CorruptExec", executable: { bad: true } },
        {
          game: "LegacyMigrate",
          achievementWater: {
            appid: "99002",
            achievements: [{ achID: "M1", achieved: true }],
          },
        },
      ],
    })
  );

  // Active "ReinstalledCustom" lives in extraDir/games.json after a deleted stub
  const extraGamesPath = path.join(extraDir, "games.json");
  fs.writeFileSync(
    extraGamesPath,
    JSON.stringify({
      games: [
        { game: "ReinstalledCustom", _isDeleted: true },
        {
          game: "ReinstalledCustom",
          achievementWatcher: {
            appid: "99003",
            achievements: [
              { achID: "C1", achieved: true, unlockTime: "100" },
              { achID: "C2", achieved: false, unlockTime: "0" },
            ],
          },
        },
      ],
    })
  );

  // Pass duplicate primaryDir with trailing separator to verify normalized deduplication
  const prevAppData = process.env.APPDATA;
  const fakeAppData = path.join(root, "AppData");
  process.env.APPDATA = fakeAppData;
  t.after(() => {
    if (prevAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = prevAppData;
  });

  const invoke = createMiscHandlersHarness({
    current: {
      downloadDirectory: primaryDir,
      additionalDirectories: [`${primaryDir}${path.sep}`, extraDir],
    },
  });

  const readCounts = new Map();
  const realReadFile = fse.promises.readFile;
  fse.promises.readFile = async function (target, ...args) {
    const key = String(target);
    readCounts.set(key, (readCounts.get(key) || 0) + 1);
    return realReadFile.call(this, target, ...args);
  };
  t.after(() => {
    fse.promises.readFile = realReadFile;
  });

  // Stamps: skips _isDeleted stub, ignores malformed executable, deduplicates primaryDir
  const stamps = await invoke("get-achievement-stamps", [
    { name: "ReinstalledCustom", isCustom: true },
    { name: "CorruptExec", isCustom: true },
    { name: "StdMerge", isCustom: false },
  ]);
  assert.equal(readCounts.get(primaryGamesPath), 1);
  assert.equal(readCounts.get(extraGamesPath), 1);
  assert.equal(stamps.ReinstalledCustom, fs.statSync(extraGamesPath).mtimeMs);
  assert.equal(stamps.StdMerge, fs.statSync(stdAchPath).mtimeMs);
  assert.equal("CorruptExec" in stamps, false);

  // Simulate a concurrent write to primaryGamesPath occurring while leaderboard is reading
  // standard games, and ensure the deferred legacy migration does NOT clobber the new entry.
  fse.promises.readFile = async function (target, ...args) {
    const result = await realReadFile.call(this, target, ...args);
    if (String(target) === stdAchPath) {
      const current = JSON.parse(fs.readFileSync(primaryGamesPath, "utf8"));
      if (!current.games.some(g => g.game === "AddedMidFlight")) {
        current.games.push({ game: "AddedMidFlight", version: "1.0" });
        fs.writeFileSync(primaryGamesPath, JSON.stringify(current, null, 4));
      }
    }
    return result;
  };

  const leaderboard = await invoke("get-achievements-leaderboard", [
    { name: "ReinstalledCustom", isCustom: true },
    { name: "CorruptExec", isCustom: true },
    { name: "LegacyMigrate", isCustom: true },
    { name: "StdMerge", isCustom: false },
  ]);
  fse.promises.readFile = realReadFile;

  assert.deepEqual(
    leaderboard.map(e => e.gameName),
    ["LegacyMigrate", "ReinstalledCustom", "StdMerge"]
  );
  const afterMigrate = JSON.parse(fs.readFileSync(primaryGamesPath, "utf8")).games;
  assert.equal(
    afterMigrate.some(g => g.game === "AddedMidFlight"),
    true
  );
  const migratedEntry = afterMigrate.find(g => g.game === "LegacyMigrate");
  assert.equal("achievementWater" in migratedEntry, false);
  assert.ok(migratedEntry.achievementWatcher);

  // merge-game-achievements works with async locateAchievementDisplay for both standard and custom
  const stdMergeRes = await invoke("merge-game-achievements", "StdMerge", false, [
    { achID: "ACH_1", unlockTime: 1700000500 },
  ]);
  assert.deepEqual(stdMergeRes, { success: true, merged: 1 });
  const updatedStd = JSON.parse(fs.readFileSync(stdAchPath, "utf8"));
  assert.equal(updatedStd.achievements[0].achieved, true);

  const customMergeRes = await invoke(
    "merge-game-achievements",
    "ReinstalledCustom",
    true,
    [{ achID: "C2", unlockTime: 1700000600 }]
  );
  assert.deepEqual(customMergeRes, { success: true, merged: 1 });
  const updatedExtra = JSON.parse(fs.readFileSync(extraGamesPath, "utf8")).games;
  assert.equal(updatedExtra[1].achievementWatcher.achievements[1].achieved, true);
});

function createGamesHarness(settingsRef, spies = {}, extraMocks = {}) {
  const handlers = new Map();
  const noop = () => {};
  loadWithMocks(
    "../electron/modules/library/games",
    {
      electron: {
        app: { getPath: () => os.tmpdir() },
        ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
        shell: {},
        dialog: {},
        BrowserWindow: { getAllWindows: () => [] },
      },
      "../core/config": {
        isDev: true,
        isWindows: false,
        isLinux: true,
        appDirectory: os.tmpdir(),
      },
      "../core/utils": {
        sanitizeGameName: s => s,
        sanitizeText: s => s,
        getExtensionFromMimeType: () => ".jpg",
        shouldLogError: () => false,
      },
      "../core/settings": {
        getSettingsManager: () => ({
          getSettings: () => settingsRef.current,
        }),
      },
      "../app/discord-rpc": {
        setPlayingActivity: noop,
        updateDiscordRPCToLibrary: noop,
      },
      "../core/mature-content": { isMatureGame: () => false },
      "../app/window": { hideWindow: noop, showWindow: noop },
      "./gameExitMonitor": { createGameExitMonitor: () => ({}) },
      "./installSize": { ensureInstallSize: noop },
      "./sessionHistory": { mergeSessions: a => a },
      "./launchExecutable": {
        recommendedExecutable: async () => null,
        reportLaunchOutcome: noop,
      },
      "./dllGuard": {},
      "./steamgrid": {},
      "../core/onboarding": {
        resetOnboarding: () => {
          spies.resetOnboardingCalls = (spies.resetOnboardingCalls || 0) + 1;
        },
      },
      "../compat/onlinefix-parser": {
        parseOnlineFix: () => null,
        scanModLoaderOverrides: () => null,
        SCAN_VERSION: 1,
      },
      "../compat/proton": {
        deleteGamePrefix: async game => {
          spies.deletedPrefixes = spies.deletedPrefixes || [];
          spies.deletedPrefixes.push(game);
        },
      },
      "../compat/highball": {
        isSupported: () => false,
        resetBottle: async () => {},
      },
      "./macShortcuts": { createMacShortcut: async () => {} },
      "./linuxShortcuts": {
        desktopDirectory: () => path.join(os.tmpdir(), "nonexistent-desktop"),
        applicationsDirectory: () => path.join(os.tmpdir(), "nonexistent-apps"),
        deleteLinuxShortcut: () => false,
        createLinuxShortcut: async () => {},
      },
      "./gameMove": { registerGameMoveHandlers: noop },
      ...extraMocks,
    },
    mod => mod.registerGameHandlers()
  );
  return (channel, ...args) => handlers.get(channel)({}, ...args);
}

test("delete-game prefers original-fs.promises.rm when available (asar-safe on Windows) and never calls rmSync", async t => {
  const root = makeTempDir(t, "ascendara-delete-origfs-");
  const libraryDir = path.join(root, "Library");
  const gameName = "ElectronGame";
  const gameDir = path.join(libraryDir, gameName);
  fs.mkdirSync(path.join(gameDir, "resources"), { recursive: true });
  fs.writeFileSync(path.join(gameDir, `${gameName}.ascendara.json`), "{}");
  fs.writeFileSync(path.join(gameDir, "resources", "app.asar"), "asar-bytes");

  const realRmSync = fse.rmSync;
  const realRm = fse.promises.rm;

  const originalFsRmCalls = [];
  let timerFiredDuringDelete = false;
  let releaseRm;
  const rmGate = new Promise(resolve => {
    releaseRm = resolve;
  });
  const mockOriginalFs = {
    promises: {
      access: (...args) => fsp.access(...args),
      rm: async (target, opts) => {
        originalFsRmCalls.push({ target, opts });
        await rmGate;
        return realRm.call(fsp, target, opts);
      },
    },
  };

  let fseRmSyncCalled = false;
  let fseAsyncRmCalled = false;
  fse.rmSync = function (...args) {
    fseRmSyncCalled = true;
    return realRmSync.apply(this, args);
  };
  fse.promises.rm = async function (...args) {
    fseAsyncRmCalled = true;
    return realRm.apply(this, args);
  };
  t.after(() => {
    fse.rmSync = realRmSync;
    fse.promises.rm = realRm;
  });

  const spies = {};
  const invoke = createGamesHarness(
    { current: { downloadDirectory: libraryDir, additionalDirectories: [] } },
    spies,
    { "original-fs": mockOriginalFs }
  );

  setImmediate(() => {
    timerFiredDuringDelete = true;
    releaseRm();
  });

  const result = await invoke("delete-game", gameName, null, { deleteSaves: true });

  assert.equal(result, true);
  assert.equal(fseRmSyncCalled, false);
  assert.equal(fseAsyncRmCalled, false);
  assert.equal(timerFiredDuringDelete, true);
  assert.deepEqual(originalFsRmCalls, [
    { target: gameDir, opts: { recursive: true, force: true } },
  ]);
  assert.equal(fs.existsSync(gameDir), false);
  assert.deepEqual(spies.deletedPrefixes, [gameName]);

  // Propagates errors from original-fs.promises.rm without swallowing them
  const failingGame = "LockedAsarGame";
  const failingDir = path.join(libraryDir, failingGame);
  fs.mkdirSync(failingDir, { recursive: true });
  fs.writeFileSync(path.join(failingDir, `${failingGame}.ascendara.json`), "{}");
  mockOriginalFs.promises.rm = async () => {
    const err = new Error("EBUSY: resource busy");
    err.code = "EBUSY";
    throw err;
  };
  await assert.rejects(() => invoke("delete-game", failingGame), /EBUSY/);
});

test("delete-game removes game directory asynchronously via fs.promises.rm without blocking or calling rmSync", async t => {
  const root = makeTempDir(t, "ascendara-delete-");
  const libraryDir = path.join(root, "Library");
  const gameName = "LargeGame";
  const gameDir = path.join(libraryDir, gameName);
  fs.mkdirSync(path.join(gameDir, "nested", "dir"), { recursive: true });
  fs.writeFileSync(path.join(gameDir, `${gameName}.ascendara.json`), "{}");
  for (let i = 0; i < 50; i++) {
    fs.writeFileSync(path.join(gameDir, "nested", "dir", `file_${i}.bin`), "data");
  }

  const spies = {};
  const invoke = createGamesHarness(
    { current: { downloadDirectory: libraryDir, additionalDirectories: [] } },
    spies
  );

  // Spy on fse.rmSync and fse.promises.rm
  let rmSyncCalled = false;
  let asyncRmCalls = 0;
  let timerFiredDuringDelete = false;
  let releaseRm;
  const rmGate = new Promise(resolve => {
    releaseRm = resolve;
  });
  const realRmSync = fse.rmSync;
  const realRm = fse.promises.rm;

  fse.rmSync = function (...args) {
    rmSyncCalled = true;
    return realRmSync.apply(this, args);
  };
  fse.promises.rm = async function (target, opts) {
    asyncRmCalls++;
    await rmGate;
    return realRm.call(this, target, opts);
  };
  t.after(() => {
    fse.rmSync = realRmSync;
    fse.promises.rm = realRm;
  });

  setImmediate(() => {
    timerFiredDuringDelete = true;
    releaseRm();
  });

  const result = await invoke("delete-game", gameName, null, { deleteSaves: true });

  assert.equal(result, true);
  assert.equal(rmSyncCalled, false);
  assert.equal(asyncRmCalls, 1);
  assert.equal(timerFiredDuringDelete, true);
  assert.equal(fs.existsSync(gameDir), false);
  assert.deepEqual(spies.deletedPrefixes, [gameName]);

  // Deleting an unmanaged folder (missing metadata) throws safely
  const unmanagedDir = path.join(libraryDir, "Unmanaged");
  fs.mkdirSync(unmanagedDir, { recursive: true });
  await assert.rejects(
    () => invoke("delete-game", "Unmanaged"),
    /Game directory not found/
  );
  assert.equal(fs.existsSync(unmanagedDir), true);

  // Special "local" game resets onboarding without touching disk
  await invoke("delete-game", "local");
  assert.equal(spies.resetOnboardingCalls, 1);

  // Propagates errors from fs.promises.rm without swallowing them
  const failingGame = "LockedGame";
  const failingDir = path.join(libraryDir, failingGame);
  fs.mkdirSync(failingDir, { recursive: true });
  fs.writeFileSync(path.join(failingDir, `${failingGame}.ascendara.json`), "{}");
  const rmBeforeError = fse.promises.rm;
  fse.promises.rm = async () => {
    const err = new Error("EBUSY: resource busy");
    err.code = "EBUSY";
    throw err;
  };
  try {
    await assert.rejects(() => invoke("delete-game", failingGame), /EBUSY/);
  } finally {
    fse.promises.rm = rmBeforeError;
  }
});
