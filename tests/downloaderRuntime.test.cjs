const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");

const {
  SIBLING_HELPERS,
  prepareDownloaderRuntime,
} = require("../electron/modules/downloads/downloaderRuntime.js");

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "downloader-runtime-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("stages AscendaraDownloader and existing sibling helpers with 0700 permissions", async t => {
  const sourceDir = makeTempDir(t);
  const cacheRoot = makeTempDir(t);
  const downloaderSrc = path.join(sourceDir, "AscendaraDownloader");
  const notifSrc = path.join(sourceDir, "AscendaraNotificationHelper");
  const crashSrc = path.join(sourceDir, "AscendaraCrashReporter");

  fs.writeFileSync(downloaderSrc, "downloader-binary-v1", { mode: 0o755 });
  fs.writeFileSync(notifSrc, "notification-helper-v1", { mode: 0o755 });
  fs.writeFileSync(crashSrc, "crash-reporter-v1", { mode: 0o755 });

  const runtimeExe = await prepareDownloaderRuntime(downloaderSrc, cacheRoot);
  const runtimeDir = path.dirname(runtimeExe);

  assert.equal(path.basename(runtimeExe), "AscendaraDownloader");
  assert.equal(fs.readFileSync(runtimeExe, "utf8"), "downloader-binary-v1");
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(runtimeExe).mode & 0o777, 0o700);
    assert.equal(fs.statSync(runtimeDir).mode & 0o777, 0o700);
  }

  for (const helper of SIBLING_HELPERS) {
    const helperPath = path.join(runtimeDir, helper);
    assert.equal(fs.existsSync(helperPath), true);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(helperPath).mode & 0o777, 0o700);
    }
  }
  assert.equal(
    fs.readFileSync(path.join(runtimeDir, "AscendaraNotificationHelper"), "utf8"),
    "notification-helper-v1"
  );
  assert.equal(
    fs.readFileSync(path.join(runtimeDir, "AscendaraCrashReporter"), "utf8"),
    "crash-reporter-v1"
  );
  // No leftover temp files in runtime or shared helper dirs.
  const helpersDir = path.join(cacheRoot, "helpers");
  const allEntries = [
    ...fs.readdirSync(runtimeDir),
    ...fs
      .readdirSync(helpersDir)
      .flatMap(digestDir => fs.readdirSync(path.join(helpersDir, digestDir))),
  ];
  assert.equal(
    allEntries.some(name => name.endsWith(".tmp")),
    false
  );
});

test("deduplicates unchanged sibling helpers across downloader versions via hard links", async t => {
  const sourceDir1 = makeTempDir(t);
  const sourceDir2 = makeTempDir(t);
  const cacheRoot = makeTempDir(t);

  fs.writeFileSync(path.join(sourceDir1, "AscendaraDownloader"), "downloader-v1");
  fs.writeFileSync(
    path.join(sourceDir1, "AscendaraNotificationHelper"),
    "shared-helper-payload"
  );
  const exe1 = await prepareDownloaderRuntime(
    path.join(sourceDir1, "AscendaraDownloader"),
    cacheRoot
  );

  fs.writeFileSync(path.join(sourceDir2, "AscendaraDownloader"), "downloader-v2");
  fs.writeFileSync(
    path.join(sourceDir2, "AscendaraNotificationHelper"),
    "shared-helper-payload"
  );
  const exe2 = await prepareDownloaderRuntime(
    path.join(sourceDir2, "AscendaraDownloader"),
    cacheRoot
  );

  assert.notEqual(path.dirname(exe1), path.dirname(exe2));
  const stat1 = fs.statSync(path.join(path.dirname(exe1), "AscendaraNotificationHelper"));
  const stat2 = fs.statSync(path.join(path.dirname(exe2), "AscendaraNotificationHelper"));
  assert.equal(stat1.ino, stat2.ino);
  assert.equal(stat1.dev, stat2.dev);
});

test("skips missing sibling helpers and updates changed sibling helpers cleanly", async t => {
  const sourceDir1 = makeTempDir(t);
  const sourceDir2 = makeTempDir(t);
  const cacheRoot = makeTempDir(t);

  fs.writeFileSync(path.join(sourceDir1, "AscendaraDownloader"), "same-downloader");
  const exe1 = await prepareDownloaderRuntime(
    path.join(sourceDir1, "AscendaraDownloader"),
    cacheRoot
  );
  assert.equal(
    fs.existsSync(path.join(path.dirname(exe1), "AscendaraNotificationHelper")),
    false
  );

  // New mount path with same downloader binary now also ships notification helper v1 -> v2.
  fs.writeFileSync(path.join(sourceDir2, "AscendaraDownloader"), "same-downloader");
  fs.writeFileSync(
    path.join(sourceDir2, "AscendaraNotificationHelper"),
    "helper-version-1"
  );
  const exe2 = await prepareDownloaderRuntime(
    path.join(sourceDir2, "AscendaraDownloader"),
    cacheRoot
  );
  assert.equal(exe1, exe2);
  assert.equal(
    fs.readFileSync(path.join(path.dirname(exe2), "AscendaraNotificationHelper"), "utf8"),
    "helper-version-1"
  );

  const sourceDir3 = makeTempDir(t);
  fs.writeFileSync(path.join(sourceDir3, "AscendaraDownloader"), "same-downloader");
  fs.writeFileSync(
    path.join(sourceDir3, "AscendaraNotificationHelper"),
    "helper-version-2"
  );
  const exe3 = await prepareDownloaderRuntime(
    path.join(sourceDir3, "AscendaraDownloader"),
    cacheRoot
  );
  assert.equal(exe2, exe3);
  assert.equal(
    fs.readFileSync(path.join(path.dirname(exe3), "AscendaraNotificationHelper"), "utf8"),
    "helper-version-2"
  );
});

test("memoizes repeated calls and recovers after a failed preparation", async t => {
  const sourceDir = makeTempDir(t);
  const cacheRoot = makeTempDir(t);
  const missingSource = path.join(sourceDir, "AscendaraDownloader");

  await assert.rejects(() => prepareDownloaderRuntime(missingSource, cacheRoot), {
    code: "ENOENT",
  });

  // Once the source appears, a retry must succeed instead of replaying the rejected promise.
  fs.writeFileSync(missingSource, "recovered-downloader");
  const first = await prepareDownloaderRuntime(missingSource, cacheRoot);
  // Remove the source before the second call to prove the memoized result is reused.
  fs.rmSync(missingSource);
  const second = await prepareDownloaderRuntime(missingSource, cacheRoot);
  assert.equal(first, second);
  assert.equal(fs.readFileSync(first, "utf8"), "recovered-downloader");
});

test("optional sibling helper staging errors warn without blocking the downloader", async t => {
  const sourceDir = makeTempDir(t);
  const cacheRoot = makeTempDir(t);
  const downloaderSrc = path.join(sourceDir, "AscendaraDownloader");
  fs.writeFileSync(downloaderSrc, "main-downloader");
  // Make AscendaraNotificationHelper a directory so hashing/copying it fails with EISDIR.
  fs.mkdirSync(path.join(sourceDir, "AscendaraNotificationHelper"));

  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  try {
    const runtimeExe = await prepareDownloaderRuntime(downloaderSrc, cacheRoot);
    assert.equal(fs.readFileSync(runtimeExe, "utf8"), "main-downloader");
    assert.ok(
      warnings.some(msg => msg.includes("AscendaraNotificationHelper")),
      "expected a warning when optional helper staging fails"
    );
  } finally {
    console.warn = originalWarn;
  }
});

test("retry-download stages Linux downloader runtime in packaged builds and handles spawn errors", async t => {
  const root = makeTempDir(t);
  const handlers = new Map();
  const spawns = [];
  const runtimeCalls = [];
  const preparedPath = path.join(root, "prepared", "AscendaraDownloader");
  const control = require("../electron/modules/downloads/downloadControl");
  const { validateFileList } = require("../electron/modules/downloads/downloadManifest");

  const mocked = {
    electron: {
      ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
      app: { getPath: () => root },
    },
    child_process: {
      spawn: (command, args) => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.pid = 4242;
        spawns.push({ command, args, child });
        return child;
      },
    },
    "../core/config": {
      isDev: false,
      isWindows: false,
      TIMESTAMP_FILE: path.join(root, "timestamp.json"),
      getHelperPath: () => "/tmp/.mount_Ascend/resources/AscendaraDownloader",
    },
    "../core/settings": {
      getSettingsManager: () => ({
        getSettings: () => ({
          downloadDirectory: path.join(root, "Games"),
          torrentEnabled: false,
        }),
      }),
    },
    "../core/log-safe": { linkForLog: link => link },
    "../core/utils": {
      sanitizeText: x => x,
      sanitizeGameName: x => x,
      updateTimestampFile: async () => {},
    },
    "../library/steamgrid": { fetchGameAssets: async () => {} },
    "../app/analytics": {
      sendAnalyticsEvent() {},
      trackDownloadOutcome() {},
      linkProvider: () => "direct",
    },
    "./downloadControl": control,
    "./downloadLiveness": { startDownloadWatchdog() {} },
    "./megadb": require("../electron/modules/downloads/megadb"),
    "./torrentLink": require("../electron/modules/downloads/torrentLink"),
    "./privateSources": { resume: async () => null },
    "./usenet": { stop: async () => false, resume: async () => null },
    "./executableScan": require("../electron/modules/downloads/executableScan"),
    "./dllRepair": {},
    "./safekeep": { vaultRoot: () => "", stash: async () => ({ stashed: 0 }) },
    "./downloaderRuntime": {
      prepareDownloaderRuntime: async (source, cacheRoot) => {
        runtimeCalls.push({ source, cacheRoot });
        return preparedPath;
      },
    },
    "./gameUpdateBackup": {},
    "./downloadManifest": { validateFileList },
  };

  const fakeProcess = Object.create(process, {
    platform: { value: "linux" },
  });
  const context = {
    require: name => mocked[name] || require(name),
    module: { exports: {} },
    process: fakeProcess,
    console: { log() {}, error() {}, warn() {} },
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(
    fs.readFileSync(
      path.join(__dirname, "../electron/modules/downloads/downloads.js"),
      "utf8"
    ),
    context
  );
  context.module.exports.registerDownloadHandlers();

  const retryDownload = handlers.get("retry-download");
  const ok = await retryDownload(
    {},
    "https://example.invalid/game.zip",
    "SampleGame",
    "false",
    "false",
    "1.0"
  );
  assert.equal(ok, true);
  assert.deepEqual(runtimeCalls, [
    {
      source: "/tmp/.mount_Ascend/resources/AscendaraDownloader",
      cacheRoot: path.join(root, "downloader-runtime"),
    },
  ]);
  assert.equal(spawns.length, 1);
  assert.equal(spawns[0].command, preparedPath);
  // Spawn error must be handled instead of throwing an unhandled EventEmitter error.
  assert.doesNotThrow(() => spawns[0].child.emit("error", new Error("ENOENT")));
});
