/**
 * Downloads Module
 * Handles game download operations
 */

const fs = require("fs-extra");
const path = require("path");
const axios = require("axios");
const { spawn } = require("child_process");
const { ipcMain, app } = require("electron");
const { isDev, isWindows, TIMESTAMP_FILE, getHelperPath } = require("../core/config");
const {
  sanitizeText,
  sanitizeGameName,
  getExtensionFromMimeType,
  updateTimestampFile,
} = require("../core/utils");
const { getSettingsManager } = require("../core/settings");
const { linkForLog } = require("../core/log-safe");
const { prepareDownloaderRuntime } = require("./downloaderRuntime");

async function resolveDownloaderExecutable(
  sourcePath = getHelperPath("AscendaraDownloader")
) {
  if (process.platform === "linux" && !isDev) {
    return prepareDownloaderRuntime(
      sourcePath,
      path.join(app.getPath("userData"), "downloader-runtime")
    );
  }
  return sourcePath;
}
const {
  TORRENT_DISABLED_CODE,
  isTorrentLink,
  assertLocalTorrentEnabled,
} = require("./torrentLink");
const { startDownloadWatchdog, getDownloadStalls } = require("./downloadLiveness");

const steamgrid = require("../library/steamgrid");
const gameUpdateBackup = require("./gameUpdateBackup");
const {
  sendAnalyticsEvent,
  linkProvider,
  trackDownloadOutcome,
} = require("../app/analytics");

const {
  listHelpers,
  matchingHelpers,
  stopHelpers,
  createOperationLock,
  waitForSpawn,
  watchEarlyExit,
  wasTerminated,
  missingDriveOf,
} = require("./downloadControl");
const megadb = require("./megadb");
const withDownloadOperation = createOperationLock();
const downloadProcesses = new Map();
// Helpers the user stopped, so their exit is not reported as a failed start.
const stoppedProcesses = new WeakSet();
const earlyExitMessage = code =>
  `The downloader quit right after starting (exit code ${code}). It may be outdated or blocked; check downloadmanager.log.`;

// Records an early downloader exit in the game file, the way the downloader reports its own errors.
async function recordEarlyExit(jsonFile, code) {
  try {
    if (!(await fs.pathExists(jsonFile))) return;
    const current = await fs.readJson(jsonFile);
    if (!current.downloadingData || current.downloadingData.stopped) return;
    current.downloadingData = {
      ...current.downloadingData,
      downloading: false,
      error: true,
      message: earlyExitMessage(code),
    };
    await fs.writeJson(jsonFile, current, { spaces: 4 });
  } catch (error) {
    console.error("Could not record early downloader exit:", error);
  }
}
const retryDownloadProcesses = new Map();

/**
 * End a download whose folder failed the online-fix check that ran alongside it,
 * and show why on its card.
 */
async function stopForFolderCheck(result, context) {
  if (result.ok) return;
  const { downloadProcess, sanitizedGame, gameDirectory, targetDirectory, sender } =
    context;
  console.error(`[Folder check] ${result.reason} in ${gameDirectory}: ${result.error}`);
  const action =
    process.platform === "win32"
      ? "Turn on folder protection in Settings > Downloads, or add the folder as an exclusion in your antivirus"
      : "Add the folder as an exclusion in your security software";
  const message = `Security software ${{ locked: "locked", blocked: "blocked" }[result.reason] || "removed"} an online-fix test file in ${targetDirectory}, so it would also delete this game's online-fix files. ${action}, then download again.`;
  stoppedProcesses.add(downloadProcess);
  if (downloadProcess.exitCode === null && downloadProcess.signalCode === null) {
    const exited = new Promise(resolve => downloadProcess.once("exit", resolve));
    downloadProcess.kill();
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 10000))]);
  }
  if (downloadProcesses.get(sanitizedGame) === downloadProcess)
    downloadProcesses.delete(sanitizedGame);
  const jsonFile = path.join(gameDirectory, `${sanitizedGame}.ascendara.json`);
  try {
    const info = await fs.readJson(jsonFile);
    const previous = info.downloadingData || {};
    info.downloadingData = {
      error: true,
      message,
      progressCompleted: previous.progressCompleted || "0.00",
      progressDownloadSpeeds: "0.00 KB/s",
      timeUntilComplete: "0s",
    };
    await fs.writeJson(jsonFile, info, { spaces: 4 });
  } catch (error) {
    console.error("Could not record the folder check failure:", error);
  }
  if (!sender.isDestroyed())
    sender.send("download-error", { game: sanitizedGame, error: message });
}
const dllRepair = require("./dllRepair");
const safekeep = require("./safekeep");
const { validateFileList } = require("./downloadManifest");
const { findGameExecutable } = require("./executableScan");

// After a successful install, keep a spare copy of the online-fix/emulator DLLs
// so Ascendara Safekeep can restore them if antivirus later removes them. Best
// effort: it never blocks or fails a download, and does nothing unless the user
// turned Safekeep on.
async function safekeepStash(game, gameDirectory) {
  const settings = getSettingsManager().getSettings();
  if (!settings.safekeep) return;
  await withDownloadOperation(game, () =>
    safekeep.stash(gameDirectory, `${game}.ascendara.json`, safekeep.vaultRoot(settings))
  );
}

/**
 * The header an install would save, without downloading it: the local index
 * image, else SteamGridDB's. Mirrors
 * saveHeaderImage in download-file.
 */
async function previewInstallHeader(game, gameID, imgID, localIndex) {
  if (!imgID) return { source: null, url: null };
  if (localIndex) {
    const localImagePath = path.join(localIndex, "imgs", `${imgID}.jpg`);
    if (fs.existsSync(localImagePath)) {
      const data = await fs.promises.readFile(localImagePath);
      return {
        source: "index",
        url: `data:image/jpeg;base64,${data.toString("base64")}`,
      };
    }
  }
  const { url } = await steamgrid.getHeaderUrl(game);
  return { source: url ? "steamgrid" : null, url: url || null };
}

/**
 * Register download-related IPC handlers
 */
function registerDownloadHandlers() {
  const settingsManager = getSettingsManager();
  // The downloader reads the same settings file as this app instance, so a
  // development build never picks up the installed app's thread count or limit.
  const downloaderEnv = () => {
    const env = { ...process.env, ASCENDARA_SETTINGS: settingsManager.filePath };
    // The settings file keeps the password sealed; hand the downloader the
    // readable one for the qBittorrent Web UI.
    const settings = settingsManager.getSettings();
    if (settings.torrentClient === "qbittorrent") {
      env.ASCENDARA_QBIT_PASSWORD = settings.torrentPassword || "";
    }
    return env;
  };

  // Development only: the artwork an install of this game would save
  ipcMain.handle(
    "preview-install-artwork",
    async (_, game, gameID, imgID, browserAssetGameId) => {
      if (!isDev) return null;
      const sgdbGameId = browserAssetGameId;
      const [header, assets] = await Promise.all([
        previewInstallHeader(
          game,
          gameID,
          imgID,
          settingsManager.getSettings().localIndex
        ),
        // A null game id means the download skips these, as download-file does
        browserAssetGameId === null
          ? { gameId: null, grid: null, hero: null, logo: null }
          : steamgrid.previewInstallAssets(game, sgdbGameId),
      ]);
      return { header, ...assets };
    }
  );

  ipcMain.handle("extraction-recovery-action", async (_, game, requestId, action) => {
    if (!["retry", "cancel"].includes(action)) {
      return { success: false, error: "Invalid extraction recovery action." };
    }
    try {
      const settings = settingsManager.getSettings();
      const sanitizedGame = sanitizeGameName(sanitizeText(game));
      const directories = [
        settings.downloadDirectory,
        ...(settings.additionalDirectories || []),
      ].filter(Boolean);
      for (const directory of directories) {
        const gameInfoPath = path.join(
          directory,
          sanitizedGame,
          `${sanitizedGame}.ascendara.json`
        );
        if (!fs.existsSync(gameInfoPath)) continue;
        const gameInfo = JSON.parse(await fs.promises.readFile(gameInfoPath, "utf8"));
        const data = gameInfo.downloadingData;
        if (
          !data?.awaitingRecoveryAction ||
          data.recoverableError?.requestId !== requestId
        ) {
          return {
            success: false,
            error: "The extraction recovery request has expired.",
          };
        }
        data.recoveryAction = action;
        await fs.promises.writeFile(
          gameInfoPath,
          JSON.stringify(gameInfo, null, 4),
          "utf8"
        );
        return { success: true };
      }
      return { success: false, error: "Download metadata was not found." };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // Cache parsed <dir>.ascendara.json download status by file mtimeMs + size so
  // idle games are not re-read on every poll. Also remember which library
  // directories have already had .ascendara-updates recovered for their current mtime.
  const downloadMetadataCache = new Map();
  const recoveredUpdateDirs = new Map();
  const EMPTY_BACKUP_SET = new Set();

  function buildDownloadRecord(gameData, dir) {
    if (!gameData.downloadingData) return null;
    const { downloadingData } = gameData;
    const isActive =
      downloadingData.downloading ||
      downloadingData.extracting ||
      downloadingData.updating ||
      downloadingData.verifying ||
      downloadingData.stopped ||
      downloadingData.pendingManualInstall ||
      downloadingData.awaitingRecoveryAction ||
      (downloadingData.verifyError && downloadingData.verifyError.length > 0) ||
      downloadingData.error;

    if (!isActive) return null;

    // Parse progress - handle both "50.5%" string and numeric values
    let progress = 0;

    // Use extraction progress if extracting, otherwise use download progress
    if (
      downloadingData.extracting &&
      downloadingData.extractionProgress?.percentComplete != null
    ) {
      const progressStr = String(downloadingData.extractionProgress.percentComplete);
      progress = parseFloat(progressStr.replace("%", "")) || 0;
    } else if (downloadingData.progressCompleted) {
      const progressStr = String(downloadingData.progressCompleted);
      progress = parseFloat(progressStr.replace("%", "")) || 0;
    }

    progress = Number.isFinite(progress) ? Math.max(0, Math.min(100, progress)) : 0;
    const rawDownloadProgress = parseFloat(downloadingData.progressCompleted);
    const downloadProgress = Number.isFinite(rawDownloadProgress)
      ? Math.max(0, Math.min(100, rawDownloadProgress))
      : 0;
    const status =
      downloadingData.pendingManualInstall || downloadingData.awaitingRecoveryAction
        ? "actionRequired"
        : downloadingData.error || downloadingData.verifyError?.length
          ? "error"
          : downloadingData.paused
            ? "paused"
            : downloadingData.stopped
              ? "stopped"
              : downloadingData.verifying
                ? "verifying"
                : downloadingData.extracting
                  ? "extracting"
                  : downloadingData.waiting
                    ? "queued"
                    : downloadingData.updating
                      ? "updating"
                      : "downloading";
    const transferring = status === "downloading" || status === "updating";

    // Downloaded size is an estimate from transfer progress, never extraction progress.
    let downloadedSize = "0 MB";
    const totalSize = String(gameData.size || "Unknown");

    // Calculate downloaded size if we have both progress and total size
    // Use >= 0 instead of > 0 to handle edge cases
    if (progress >= 0 && totalSize !== "Unknown") {
      // Parse size (e.g., "2.2 GB" -> calculate downloaded)
      const sizeMatch = totalSize.match(/(\d+\.?\d*)\s*(GB|MB|TB)/i);
      if (sizeMatch) {
        const sizeValue = parseFloat(sizeMatch[1]);
        const sizeUnit = sizeMatch[2].toUpperCase();
        const downloadedValue = ((sizeValue * downloadProgress) / 100).toFixed(2);
        downloadedSize = `${downloadedValue} ${sizeUnit}`;
      }
    }

    return {
      privateSource: !!gameData.privateSource,
      id: gameData.game || dir,
      name: gameData.game || dir,
      progress,
      speed:
        status === "extracting" && downloadingData.extractionProgress?.extractionSpeed
          ? downloadingData.extractionProgress.extractionSpeed
          : transferring
            ? downloadingData.progressDownloadSpeeds || "0 B/s"
            : "0 B/s",
      eta:
        status === "extracting" && downloadingData.extractionProgress?.currentFile
          ? `Extracting: ${downloadingData.extractionProgress.filesExtracted}/${downloadingData.extractionProgress.totalFiles} files`
          : transferring
            ? downloadingData.timeUntilComplete || "Calculating..."
            : "-",
      status,
      size: totalSize,
      downloaded: downloadedSize,
      error:
        status === "error"
          ? downloadingData.message ||
            (typeof downloadingData.error === "string"
              ? downloadingData.error
              : "Download or verification failed")
          : null,
      paused: downloadingData.paused || false,
      stopped: downloadingData.stopped || false,
      // Include all downloadingData fields for frontend
      downloadingData: {
        downloading: downloadingData.downloading || false,
        extracting: downloadingData.extracting || false,
        verifying: downloadingData.verifying || false,
        updating: downloadingData.updating || false,
        stopped: downloadingData.stopped || false,
        paused: downloadingData.paused || false,
        waiting: downloadingData.waiting || false,
        pendingManualInstall: downloadingData.pendingManualInstall || false,
        awaitingRecoveryAction: downloadingData.awaitingRecoveryAction || false,
        recoverableError: downloadingData.recoverableError || null,
        manualInstallerPath: downloadingData.manualInstallerPath || null,
        progressCompleted: downloadingData.progressCompleted,
        progressDownloadSpeeds: downloadingData.progressDownloadSpeeds,
        timeUntilComplete: downloadingData.timeUntilComplete,
        extractionProgress: downloadingData.extractionProgress || null,
        verifyError: downloadingData.verifyError || null,
        error: downloadingData.error || null,
      },
    };
  }

  async function scanDownloads(settings) {
    if (!settings.downloadDirectory) {
      downloadMetadataCache.clear();
      recoveredUpdateDirs.clear();
      return [];
    }

    const allDownloadDirectories = [
      ...new Set(
        [settings.downloadDirectory, ...(settings.additionalDirectories || [])].filter(
          Boolean
        )
      ),
    ];
    const activeDirs = new Set(allDownloadDirectories);
    const seenPaths = new Set();
    const downloads = [];

    for (const downloadDir of allDownloadDirectories) {
      try {
        let subdirectories = await fs.promises.readdir(downloadDir, {
          withFileTypes: true,
        });
        const hasUpdatesDir = subdirectories.some(
          dirent => dirent.isDirectory() && dirent.name === ".ascendara-updates"
        );
        let backedUp = EMPTY_BACKUP_SET;

        if (hasUpdatesDir) {
          const updatesDir = path.join(downloadDir, ".ascendara-updates");
          const updatesStat = await fs.promises.stat(updatesDir).catch(() => null);
          if (
            updatesStat &&
            recoveredUpdateDirs.get(downloadDir) !== updatesStat.mtimeMs
          ) {
            let skippedLocked = false;
            await gameUpdateBackup.recoverLibrary(downloadDir, async (name, action) => {
              try {
                return await withDownloadOperation(name, action);
              } catch (err) {
                if (err.message === "Another download operation is still in progress.") {
                  skippedLocked = true;
                }
                throw err;
              }
            });
            if (!skippedLocked) {
              const postStat = await fs.promises.stat(updatesDir).catch(() => null);
              if (postStat) recoveredUpdateDirs.set(downloadDir, postStat.mtimeMs);
              else recoveredUpdateDirs.delete(downloadDir);
            }
            // Recovery may restore a backed-up game folder into downloadDir
            subdirectories = await fs.promises.readdir(downloadDir, {
              withFileTypes: true,
            });
          }
          // Only games listed here can have a backup left to clean up
          backedUp = new Set(await fs.promises.readdir(updatesDir).catch(() => []));
        } else {
          recoveredUpdateDirs.delete(downloadDir);
        }

        // .ascendara-updates holds pre-update backups and .ascendara-moving-*
        // holds games being moved between libraries, neither a download
        const gameDirectories = subdirectories
          .filter(
            dirent =>
              dirent.isDirectory() &&
              dirent.name !== ".ascendara-updates" &&
              !dirent.name.startsWith(".ascendara-moving-")
          )
          .map(dirent => dirent.name);

        // Read every game at once; one at a time took seconds on big libraries
        const dirDownloads = await Promise.all(
          gameDirectories.map(async dir => {
            const gameInfoPath = path.join(downloadDir, dir, `${dir}.ascendara.json`);
            seenPaths.add(gameInfoPath);
            try {
              const stats = await fs.promises.stat(gameInfoPath);
              let cached = downloadMetadataCache.get(gameInfoPath);
              if (
                !cached ||
                cached.mtimeMs !== stats.mtimeMs ||
                cached.size !== stats.size
              ) {
                const gameInfoData = await fs.promises.readFile(gameInfoPath, "utf8");
                const gameData = JSON.parse(gameInfoData);
                cached = {
                  mtimeMs: stats.mtimeMs,
                  size: stats.size,
                  hasDownloadingData: Boolean(gameData.downloadingData),
                  download: buildDownloadRecord(gameData, dir),
                };
                downloadMetadataCache.set(gameInfoPath, cached);
              }
              if (!cached.hasDownloadingData && backedUp.has(dir)) {
                await withDownloadOperation(dir, () =>
                  gameUpdateBackup.finish(path.join(downloadDir, dir))
                );
              }
              return cached.download;
            } catch {
              downloadMetadataCache.delete(gameInfoPath);
              // Silently skip games without .ascendara.json files
              return null;
            }
          })
        );
        downloads.push(...dirDownloads.filter(Boolean));
      } catch (error) {
        console.error(`[get-downloads] Error reading directory ${downloadDir}:`, error);
      }
    }

    for (const cachedPath of downloadMetadataCache.keys()) {
      if (!seenPaths.has(cachedPath)) {
        downloadMetadataCache.delete(cachedPath);
      }
    }
    for (const dir of recoveredUpdateDirs.keys()) {
      if (!activeDirs.has(dir)) {
        recoveredUpdateDirs.delete(dir);
      }
    }

    return downloads;
  }

  // Check if any game is downloading
  ipcMain.handle("is-downloader-running", async () => {
    try {
      for (const child of downloadProcesses.values()) {
        if (child && child.exitCode == null && child.signalCode == null) {
          return true;
        }
      }
      const settings = settingsManager.getSettings();
      if (!settings.downloadDirectory) return false;
      const downloads = await scanDownloads(settings);
      return downloads.some(
        d =>
          d.downloadingData?.downloading ||
          d.downloadingData?.extracting ||
          d.downloadingData?.updating ||
          d.downloadingData?.verifying
      );
    } catch (error) {
      console.error("Error checking downloader status:", error);
      return false;
    }
  });

  // Game folders whose downloader process is still alive. A finished process stays in
  // the map, so its exit state is checked too.
  ipcMain.handle("get-running-downloads", () =>
    [...downloadProcesses]
      .filter(([, child]) => child && child.exitCode == null && child.signalCode == null)
      .map(([folder]) => folder)
  );

  // Get current downloads
  ipcMain.handle("get-downloads", async () => {
    try {
      return await scanDownloads(settingsManager.getSettings());
    } catch (error) {
      console.error("[get-downloads] Error getting downloads:", error);
      return [];
    }
  });

  // Get download history
  ipcMain.handle("get-download-history", async () => {
    try {
      const data = await fs.promises.readFile(TIMESTAMP_FILE, "utf8");
      const timestamp = JSON.parse(data);
      return timestamp.downloadedHistory || [];
    } catch (error) {
      console.error("Error reading download history:", error);
      return [];
    }
  });

  // Download file handler
  ipcMain.handle(
    "download-file",
    async (
      event,
      link,
      game,
      online,
      dlc,
      isVr,
      updateFlow,
      version,
      imgID,
      size,
      additionalDirIndex,
      gameID,
      browserDirect = false,
      browserAssetGameId,
      browserAssetLogoId
    ) => {
      const lockKey = sanitizeGameName(sanitizeText(game));
      return withDownloadOperation(lockKey, async () => {
        const fileList =
          typeof link === "object" && link !== null ? validateFileList(link) : null;
        if (typeof link === "string" && link.startsWith("private:")) {
          const [, sourceId, entryId] = link.split(":");
          return require("./privateSources").start(
            sourceId,
            entryId,
            additionalDirIndex || 0
          );
        }
        console.log(
          `Downloading file: ${linkForLog(link)}, game: ${game}, online: ${online}, dlc: ${dlc}, isVr: ${isVr}, updateFlow: ${updateFlow}, version: ${version}, size: ${size}, additionalDirIndex: ${additionalDirIndex}, gameID: ${gameID}`
        );

        if (
          browserAssetGameId !== undefined &&
          browserAssetGameId !== null &&
          (!Number.isSafeInteger(browserAssetGameId) || browserAssetGameId <= 0)
        ) {
          throw new Error("Invalid artwork game selection");
        }
        if (
          browserAssetLogoId != null &&
          (!Number.isSafeInteger(browserAssetLogoId) ||
            browserAssetLogoId <= 0 ||
            !Number.isSafeInteger(browserAssetGameId) ||
            browserAssetGameId <= 0)
        ) {
          throw new Error("Invalid artwork logo selection");
        }
        if (browserDirect === true && !fileList) {
          const parsed = new URL(link);
          if (
            !["http:", "https:"].includes(parsed.protocol) ||
            parsed.username ||
            parsed.password
          ) {
            throw new Error("Invalid browser download URL");
          }
        }
        const settings = settingsManager.getSettings();
        try {
          assertLocalTorrentEnabled(settings, link);
        } catch (error) {
          if (error?.code === TORRENT_DISABLED_CODE) {
            return {
              success: false,
              error: error.message,
              code: error.code,
              blocked: true,
            };
          }
          throw error;
        }
        let targetDirectory;
        let gameDirectory;
        let createdGameDirectory = false;
        const sanitizedGame = sanitizeGameName(sanitizeText(game));
        if (!sanitizedGame || sanitizedGame === "." || sanitizedGame === "..") {
          throw new Error("Invalid game name.");
        }
        console.log(`Sanitized game name: ${sanitizedGame}`);

        const torrentLink = isTorrentLink(link);

        // Check the helper before touching the download folder. Antivirus often
        // quarantines it, and starting anyway leaves a folder holding only artwork.
        // The downloader handles torrents itself, without a separate client.
        const helperPath = getHelperPath("AscendaraDownloader");
        if (!isDev && !fs.existsSync(helperPath)) {
          const error = `${path.basename(helperPath)} is missing from ${path.dirname(helperPath)}. Your antivirus may have quarantined it; restore it or reinstall Ascendara.`;
          console.error(error);
          return { success: false, error, code: "HELPER_MISSING" };
        }

        // If it's an update flow, search for existing game directory
        if (updateFlow) {
          console.log(`Update flow detected - searching for existing game directory`);
          const allDirectories = [
            settings.downloadDirectory,
            ...(settings.additionalDirectories || []),
          ].filter(Boolean);

          for (let i = 0; i < allDirectories.length; i++) {
            const testPath = path.join(allDirectories[i], sanitizedGame);
            try {
              await fs.promises.access(testPath);
              targetDirectory = allDirectories[i];
              gameDirectory = testPath;
              console.log(`Found existing game directory at: ${gameDirectory}`);

              break;
            } catch (err) {
              continue;
            }
          }

          if (!targetDirectory) {
            throw new Error(
              `Could not find existing game directory for update: ${sanitizedGame}`
            );
          }
        } else {
          if (additionalDirIndex === 0) {
            targetDirectory = settings.downloadDirectory;
          } else {
            const additionalDirectories = settings.additionalDirectories || [];
            targetDirectory = additionalDirectories[additionalDirIndex - 1];
            if (!targetDirectory) {
              throw new Error(
                `Invalid additional directory index: ${additionalDirIndex}`
              );
            }
          }
          // Creating a folder on an unplugged drive only fails with a cryptic path.
          const missingDrive = missingDriveOf(targetDirectory);
          if (missingDrive) {
            const error = `Drive ${missingDrive} is not connected`;
            console.error(`${error}: ${targetDirectory}`);
            return { success: false, error, code: "DRIVE_MISSING", drive: missingDrive };
          }
          gameDirectory = path.join(targetDirectory, sanitizedGame);

          if (fileList && fs.existsSync(gameDirectory)) {
            const cachePath = path.join(
              app.getPath("userData"),
              "downloadCache",
              `${sanitizedGame}.json`
            );
            const cached = await fs.readJson(cachePath).catch(() => null);
            const trackedPath = path.join(
              gameDirectory,
              `${sanitizedGame}.ascendara.json`
            );
            const sameTransfer = cached?.transferId === fileList.transferId;
            const running = downloadProcesses.has(sanitizedGame);
            const tracked = await fs.readJson(trackedPath).catch(() => null);
            // Running, or listed in Downloads where the user can resume it.
            if (sameTransfer && (running || tracked?.downloadingData))
              return { success: true, alreadyStarted: true };
            // Leftovers start again in their folder, like Redownload: an unfinished cloud
            // torrent download with nothing running, or files with no game record. A
            // running download, a paused normal download or an installed game is never
            // overwritten, even by the transfer that downloaded it: the downloader writes
            // its game file with downloadingData, so a game file without it is a finished game.
            // Normal downloads always leave a cache entry without fileList.
            const unfinishedTorrent =
              tracked?.downloadingData && (!cached || cached.fileList === true);
            if (!running && (!fs.existsSync(trackedPath) || unfinishedTorrent))
              console.log(`Starting over the leftover folder of ${sanitizedGame}`);
            else
              throw new Error(
                "The game folder already exists. Resolve the existing download before starting this torrent."
              );
          }

          // If the destination folder already exists and wasn't created by a
          // previous Ascendara download (no tracking JSON present), it likely
          // contains files unrelated to this download (e.g. a manual install
          // with save data). Snapshot its current top-level contents so they
          // are never touched if the user later kills/deletes the download.
          const existingJsonPath = path.join(
            gameDirectory,
            `${sanitizedGame}.ascendara.json`
          );
          if (fs.existsSync(gameDirectory) && !fs.existsSync(existingJsonPath)) {
            try {
              const preexistingEntries = await fs.promises.readdir(gameDirectory);
              if (preexistingEntries.length > 0) {
                console.log(
                  `Destination folder already exists with ${preexistingEntries.length} pre-existing item(s), preserving them: ${gameDirectory}`
                );
                await fs.promises.writeFile(
                  path.join(gameDirectory, "preexisting.ascendara.json"),
                  JSON.stringify(preexistingEntries, null, 2)
                );
              }
            } catch (snapshotError) {
              console.error(
                `Failed to snapshot pre-existing directory contents: ${snapshotError}`
              );
            }
          }

          createdGameDirectory = !fs.existsSync(gameDirectory);
          await fs.promises.mkdir(gameDirectory, { recursive: true });
        }

        let previousGameInfo = null;
        try {
          // Security software that removes online-fix files breaks the game after
          // the whole download, so check this folder on every download. The check
          // takes several seconds (it watches a test file), so it runs alongside the
          // download instead of in front of it, and stops the download if it fails.
          const folderCheck =
            online === true || String(online).toLowerCase() === "true"
              ? require("../system/system")
                  .checkDownloadFolder(gameDirectory)
                  .catch(error => {
                    console.error("[Folder check] Could not run:", error);
                    return { ok: true, skipped: true };
                  })
              : null;
          if (fileList) {
            const cacheDir = path.join(app.getPath("userData"), "downloadCache");
            await fs.ensureDir(cacheDir);
            link = path.join(cacheDir, `${sanitizedGame}.files.json`);
            await fs.writeJson(link, fileList);
            const total = fileList.files.reduce((sum, file) => sum + (file.size || 0), 0);
            const disk = await fs.promises.statfs(targetDirectory);
            if (total > disk.bavail * disk.bsize)
              throw new Error("Not enough disk space for the torrent files.");
          }
          // Every download, torrents included, stages its files and rolls back
          // its own install, so updates never need a copy of the game first.
          if (updateFlow) {
            previousGameInfo = await gameUpdateBackup.beginInPlace(gameDirectory);
          }
          // Header art for the library card. Fetched after the download starts so a
          // slow image host never delays it.
          const saveHeaderImage = async () => {
            let headerImagePath;
            let imageBuffer;

            // Check if header image already exists (for update flow)
            const existingHeaders = await fs.promises
              .readdir(gameDirectory)
              .catch(() => []);
            const existingHeader = existingHeaders.find(f =>
              f.startsWith("header.ascendara")
            );

            if (updateFlow && existingHeader) {
              console.log(
                `Update flow: keeping existing header image: ${existingHeader}`
              );
              headerImagePath = path.join(gameDirectory, existingHeader);
            } else if (imgID) {
              // Only try to download image if imgID is defined
              if (settings.localIndex) {
                const localImagePath = path.join(
                  settings.localIndex,
                  "imgs",
                  `${imgID}.jpg`
                );
                if (fs.existsSync(localImagePath)) {
                  imageBuffer = await fs.promises.readFile(localImagePath);
                  headerImagePath = path.join(gameDirectory, `header.ascendara.jpg`);
                  await fs.promises.writeFile(headerImagePath, imageBuffer);
                }
              }

              // Try SteamGridDB fallback if no local image found
              if (!headerImagePath) {
                try {
                  console.log(
                    `No local header image found, trying SteamGridDB fallback for: ${game}`
                  );
                  const steamGridHeader = await steamgrid.getHeaderUrl(game);
                  if (steamGridHeader && steamGridHeader.url) {
                    const response = await axios({
                      url: steamGridHeader.url,
                      method: "GET",
                      responseType: "arraybuffer",
                      timeout: 10000,
                    });

                    imageBuffer = Buffer.from(response.data);
                    const mimeType = response.headers["content-type"];
                    const extension = getExtensionFromMimeType(mimeType);
                    headerImagePath = path.join(
                      gameDirectory,
                      `header.ascendara${extension}`
                    );
                    await fs.promises.writeFile(headerImagePath, imageBuffer);
                    console.log(
                      `SteamGridDB header image downloaded and saved: ${headerImagePath}`
                    );
                  } else {
                    console.log(`No SteamGridDB header image found for: ${game}`);
                  }
                } catch (steamGridError) {
                  console.warn(
                    `SteamGridDB fallback failed for ${game}:`,
                    steamGridError.message
                  );
                }
              }
            } else {
              console.log(`No imgID provided, skipping header image download`);
            }
          };

          // Download Steamgriddb assets
          console.log(
            `[Download] Starting background asset fetch for ${game} (Name Search)`
          );
          // Launch in background to not interfer with game downloading
          if (browserAssetGameId !== null) {
            steamgrid
              .fetchGameAssets(
                game,
                gameDirectory,
                browserAssetGameId,
                browserAssetLogoId
              )
              .catch(err => console.error(`[Download] Assets download failed:`, err));
          }
          // Development runs the cargo build (binaries/AscendaraDownloader/target/release).
          let executablePath = helperPath;
          let spawnCommand = [
            link,
            isWindows ? sanitizedGame : game,
            online,
            dlc,
            isVr,
            updateFlow,
            version || -1,
            size,
            targetDirectory,
            gameID || "",
          ];

          if (browserDirect === true && !torrentLink)
            spawnCommand.push("--provider", "direct");
          if (fileList) spawnCommand.push("--file-list");

          // Add notification flags if enabled
          if (settings.notifications) {
            spawnCommand = spawnCommand.concat(["--withNotification", settings.theme]);
          }

          // Cache download data for resume functionality
          const cacheDir = path.join(app.getPath("userData"), "downloadCache");
          await fs.promises.mkdir(cacheDir, { recursive: true });
          const cachedDataPath = path.join(cacheDir, `${sanitizedGame}.json`);
          const cacheData = {
            link: link,
            // Where to get a new link when this one stops working.
            pageUrl: megadb.pageFor(link),
            fileList: Boolean(fileList),
            transferId: fileList?.transferId,
            browserDirect: browserDirect === true,
            browserAssetGameId,
            game: game,
            online: online,
            dlc: dlc,
            isVr: isVr,
            version: version,
            size: size,
            gameID: gameID,
            timestamp: new Date().toISOString(),
            // Restored if this in-place update is cancelled.
            previousGameInfo,
          };
          await fs.promises.writeFile(cachedDataPath, JSON.stringify(cacheData, null, 2));
          console.log(`Cached download data for resume: ${cachedDataPath}`);

          // Update download history
          let timestampData = {};
          try {
            const data = await fs.promises.readFile(TIMESTAMP_FILE, "utf8");
            timestampData = JSON.parse(data);
          } catch (error) {
            console.error("Error reading timestamp file:", error);
          }
          if (!timestampData.downloadedHistory) {
            timestampData.downloadedHistory = [];
          }
          timestampData.downloadedHistory.push({
            game: sanitizedGame,
            timestamp: new Date().toISOString(),
          });
          await updateTimestampFile(timestampData);

          console.log(`Spawning executable: ${executablePath}`);
          executablePath = await resolveDownloaderExecutable(executablePath);
          if (!isWindows && !isDev && !fs.existsSync(executablePath)) {
            const errMsg = `Binary not found: ${executablePath}`;
            console.error(errMsg);
            event.sender.send("download-error", {
              game: sanitizedGame,
              error: errMsg,
            });
            throw new Error(errMsg);
          }

          const downloadProcess = spawn(executablePath, spawnCommand, {
            detached: true,
            stdio: "ignore",
            windowsHide: Boolean(fileList),
            env: downloaderEnv(),
          });

          downloadProcess.on("error", err => {
            console.error(`Failed to start download process: ${err}`);
            event.sender.send("download-error", {
              game: sanitizedGame,
              error: err.message,
            });
          });

          await waitForSpawn(downloadProcess);
          watchEarlyExit(downloadProcess, code => {
            if (stoppedProcesses.has(downloadProcess)) return;
            console.error(
              `Downloader for ${sanitizedGame} exited with code ${code} right after starting`
            );
            if (!event.sender.isDestroyed())
              event.sender.send("download-error", {
                game: sanitizedGame,
                error: earlyExitMessage(code),
              });
            recordEarlyExit(
              path.join(gameDirectory, `${sanitizedGame}.ascendara.json`),
              code
            );
          });
          const analyticsParams = {
            game: sanitizedGame,
            game_id: gameID,
            provider: browserDirect ? "browser" : linkProvider(link),
            update: updateFlow ? "true" : "false",
          };
          sendAnalyticsEvent("download_start", {
            ...analyticsParams,
            download_size: size,
          });
          trackDownloadOutcome(downloadProcess, gameDirectory, analyticsParams);
          downloadProcess.once("exit", code => {
            if (code === 0 && updateFlow) {
              withDownloadOperation(sanitizedGame, () =>
                gameUpdateBackup.finish(gameDirectory)
              ).catch(error => console.error("Update backup retained:", error));
            }
            if (code === 0 && !stoppedProcesses.has(downloadProcess)) {
              safekeepStash(sanitizedGame, gameDirectory).catch(error =>
                console.warn(
                  `[Safekeep] Stash for ${sanitizedGame} skipped:`,
                  error.message
                )
              );
            }
          });
          refreshLinkOnFailure(downloadProcess, sanitizedGame);
          downloadProcesses.set(sanitizedGame, downloadProcess);
          downloadProcess.unref();
          saveHeaderImage().catch(error =>
            console.warn(`[Download] Header image for ${game} failed:`, error.message)
          );
          if (folderCheck) {
            folderCheck.then(result =>
              stopForFolderCheck(result, {
                downloadProcess,
                sanitizedGame,
                gameDirectory,
                targetDirectory,
                sender: event.sender,
              })
            );
          }
          return { success: true };
        } catch (error) {
          if (previousGameInfo && !downloadProcesses.has(sanitizedGame)) {
            await gameUpdateBackup
              .abandonInPlace(gameDirectory, previousGameInfo, true)
              .catch(restoreError =>
                console.error(
                  "Could not reset update after startup failure:",
                  restoreError
                )
              );
          }
          // A folder this attempt created holds nothing but artwork, so it would
          // only show up as a broken game.
          if (createdGameDirectory && !downloadProcesses.has(sanitizedGame)) {
            await fs
              .remove(gameDirectory)
              .catch(removeError =>
                console.error("Could not remove unused game folder:", removeError)
              );
          }
          console.error("Error in download-file handler:", error);
          event.sender.send("download-error", {
            game: sanitizedGame,
            error: error.message,
          });
          return { success: false, error: error.message };
        }
      });
    }
  );

  // Run a manual installer (e.g. torrent repack setup.exe) elevated via UAC
  ipcMain.handle("run-elevated-installer", async (_, installerPath) => {
    try {
      if (!installerPath || !fs.existsSync(installerPath)) {
        return { success: false, error: "Installer not found" };
      }

      await new Promise((resolve, reject) => {
        const escapedPath = installerPath.replace(/'/g, "''");
        const process = spawn("powershell.exe", [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `Start-Process -FilePath '${escapedPath}' -Verb RunAs`,
        ]);
        let stderr = "";
        process.stderr.on("data", data => (stderr += data.toString()));
        process.on("error", reject);
        process.on("exit", code => {
          if (code === 0) {
            resolve();
          } else {
            reject(
              new Error(
                `Failed to launch installer (exit code ${code}): ${stderr.trim()}`
              )
            );
          }
        });
      });

      return { success: true };
    } catch (error) {
      console.error("Error launching elevated installer:", error);
      return { success: false, error: error.message };
    }
  });

  // Called when the user confirms they've finished running a manual installer
  // (e.g. torrent repack setup.exe). Detects the resulting executable and
  // clears the pendingManualInstall state so the game shows as fully installed.
  ipcMain.handle("complete-manual-install", async (_, game) => {
    try {
      const settings = settingsManager.getSettings();
      if (!settings.downloadDirectory) {
        throw new Error("Download directory not set");
      }
      const sanitizedGame = sanitizeGameName(sanitizeText(game));
      const gameDirectory = path.join(settings.downloadDirectory, sanitizedGame);
      const gameInfoPath = path.join(gameDirectory, `${sanitizedGame}.ascendara.json`);

      if (!fs.existsSync(gameInfoPath)) {
        return { success: false, error: "Game info not found" };
      }

      const gameInfo = JSON.parse(fs.readFileSync(gameInfoPath, "utf8"));

      // Try to find the installed executable if we don't already have a valid one
      let executable = gameInfo.executable;
      if (!executable || !fs.existsSync(executable)) {
        executable = findGameExecutable(gameDirectory) || executable;
      }

      if (executable) {
        gameInfo.executable = executable;
      }
      delete gameInfo.downloadingData;
      delete gameInfo.sizeMeasured;
      delete gameInfo.installedBytes;
      delete gameInfo.sizeReported;
      fs.writeFileSync(gameInfoPath, JSON.stringify(gameInfo, null, 4));

      return { success: true, executable: executable || null };
    } catch (error) {
      console.error("Error completing manual install:", error);
      return { success: false, error: error.message };
    }
  });

  // Stop download handler
  ipcMain.handle(
    "stop-download",
    async (_, game, deleteContents = false, isKill = false) => {
      try {
        return await withDownloadOperation(
          sanitizeGameName(sanitizeText(game)),
          async () => {
            // Wait for in-process private transfers to close their streams and
            // finish writing metadata before the shared removal flow touches files.
            // Usenet jobs run in the user's client: pause it there, or delete it
            // when the download is removed. The rest of this flow then marks it.
            await require("./usenet").stop(game, isKill || deleteContents);
            const privateStopped = await require("./privateSources").stop(game);
            if (privateStopped && !isKill && !deleteContents) return true;
            console.log(
              `Stopping download for game: ${game}, deleteContents: ${deleteContents}, isKill: ${isKill}`
            );
            const sanitizedGame = sanitizeGameName(sanitizeText(game));
            if (!sanitizedGame || sanitizedGame === "." || sanitizedGame === "..") {
              throw new Error("Invalid game name.");
            }
            const settings = settingsManager.getSettings();

            // Find the game directory across all possible locations
            let gameDirectory = null;
            const allDirectories = [
              settings.downloadDirectory,
              ...(settings.additionalDirectories || []),
            ];

            for (const dir of allDirectories.filter(Boolean)) {
              const testPath = path.join(dir, sanitizedGame);
              if (fs.existsSync(testPath)) {
                gameDirectory = testPath;
                console.log(`Found game directory at: ${gameDirectory}`);
                break;
              }
            }

            if (!gameDirectory) {
              console.error(`Game directory not found for: ${sanitizedGame}`);
              return false;
            }

            const jsonFilePath = path.join(
              gameDirectory,
              `${sanitizedGame}.ascendara.json`
            );
            const before = await fs.readJson(jsonFilePath);
            const protectedUpdate = await gameUpdateBackup.hasBackup(gameDirectory);
            const cacheFile = path.join(
              app.getPath("userData"),
              "downloadCache",
              `${sanitizedGame}.json`
            );
            const cache = await fs.readJson(cacheFile).catch(() => ({}));
            // AscendaraDownloader updates, torrents included, stage everything
            // outside the game files and roll back their own install when stopped
            // cooperatively. Not keyed on downloadingData.updating: the helper's
            // error state drops it.
            const inPlaceUpdate = Boolean(
              before.downloadingData && cache.previousGameInfo && !protectedUpdate
            );
            const abandonUpdate = inPlaceUpdate && (isKill || deleteContents);
            if (
              deleteContents &&
              before.downloadingData?.updating &&
              !protectedUpdate &&
              !inPlaceUpdate
            ) {
              throw new Error(
                "This update has no recovery backup. Keep its files to protect the installed game."
              );
            }
            if (
              !isKill &&
              (!before.downloadingData ||
                before.downloadingData.extracting ||
                before.downloadingData.verifying ||
                before.downloadingData.pendingManualInstall ||
                before.downloadingData.awaitingRecoveryAction)
            ) {
              throw new Error("This download is no longer in a pausable stage.");
            }
            for (const map of [downloadProcesses, retryDownloadProcesses]) {
              const child = map.get(sanitizedGame);
              if (child) stoppedProcesses.add(child);
            }
            const knownPids = [
              before.downloadingData?.ownerPid,
              downloadProcesses.get(sanitizedGame)?.pid,
              retryDownloadProcesses.get(sanitizedGame)?.pid,
            ].filter(pid => Number.isInteger(pid) && pid > 0);

            try {
              // Step 1: Update JSON to mark as stopped FIRST (before killing processes)
              // This prevents the downloader from overwriting the stopped state
              const jsonFile = path.join(
                gameDirectory,
                `${sanitizedGame}.ascendara.json`
              );
              if (fs.existsSync(jsonFile)) {
                try {
                  const gameInfo = JSON.parse(fs.readFileSync(jsonFile, "utf8"));
                  if (isKill && !protectedUpdate && !inPlaceUpdate) {
                    // Killing (even with files kept) means the user is abandoning the
                    // download, not pausing it - clear downloadingData entirely so it
                    // no longer shows up as an active/resumable download.
                    delete gameInfo.downloadingData;
                  } else {
                    gameInfo.downloadingData = {
                      ...gameInfo.downloadingData,
                      stopped: true,
                      downloading: false,
                      extracting: false,
                      verifying: false,
                      progressDownloadSpeeds: "0.00 B/s",
                      timeUntilComplete: "0s",
                    };
                  }
                  fs.writeFileSync(jsonFile, JSON.stringify(gameInfo, null, 2));
                  console.log(`Marked download as stopped in JSON: ${jsonFile}`);
                } catch (jsonError) {
                  console.error(`Error updating JSON file: ${jsonError}`);
                  throw jsonError;
                }
              }

              // Allow the HTTP worker to checkpoint its partial transfer before falling
              // back to forced termination. Verify real helper PIDs before returning.
              // Abandoned updates also stop cooperatively so the downloader can
              // roll back any files it has already replaced.
              await stopHelpers(sanitizedGame, gameDirectory, knownPids, {
                cooperative: !isKill || abandonUpdate,
              });
              downloadProcesses.delete(sanitizedGame);
              retryDownloadProcesses.delete(sanitizedGame);

              if (protectedUpdate && (isKill || deleteContents)) {
                await gameUpdateBackup.restore(gameDirectory);
                await fs.remove(cacheFile);
                return true;
              }
              if (abandonUpdate) {
                await gameUpdateBackup.abandonInPlace(
                  gameDirectory,
                  cache.previousGameInfo,
                  deleteContents
                );
                await fs.remove(cacheFile);
                return true;
              }

              // Step 4: Ensure JSON is in the expected state (in case downloader overwrote it)
              if (fs.existsSync(jsonFile)) {
                try {
                  const gameInfo = JSON.parse(fs.readFileSync(jsonFile, "utf8"));
                  if (isKill && !protectedUpdate && !inPlaceUpdate) {
                    delete gameInfo.downloadingData;
                  } else {
                    gameInfo.downloadingData = {
                      ...gameInfo.downloadingData,
                      stopped: true,
                      downloading: false,
                      extracting: false,
                      verifying: false,
                      progressDownloadSpeeds: "0.00 B/s",
                      timeUntilComplete: "0s",
                    };
                  }
                  if (gameInfo.downloadingData) delete gameInfo.downloadingData.ownerPid;
                  fs.writeFileSync(jsonFile, JSON.stringify(gameInfo, null, 2));
                  console.log(`Confirmed stopped state in JSON: ${jsonFile}`);
                } catch (jsonError) {
                  console.error(`Error confirming JSON state: ${jsonError}`);
                  throw jsonError;
                }
              }

              // Step 5: Delete contents if requested
              if (deleteContents) {
                console.log(`Deleting game directory: ${gameDirectory}`);

                // Never delete items that existed in this folder before Ascendara
                // started downloading into it (e.g. a manual install with save
                // data that happened to share the same folder name).
                const preexistingMarkerPath = path.join(
                  gameDirectory,
                  "preexisting.ascendara.json"
                );
                let preexistingEntries = [];
                if (fs.existsSync(preexistingMarkerPath)) {
                  try {
                    preexistingEntries = JSON.parse(
                      fs.readFileSync(preexistingMarkerPath, "utf8")
                    );
                    console.log(
                      `Preserving ${preexistingEntries.length} pre-existing item(s) found before this download started`
                    );
                  } catch (markerError) {
                    console.error(
                      `Error reading pre-existing items marker: ${markerError}`
                    );
                  }
                }
                const preexistingSet = new Set(preexistingEntries);

                let attempts = 0;
                const maxAttempts = 5;
                while (attempts < maxAttempts) {
                  try {
                    const files = await fs.promises.readdir(gameDirectory, {
                      withFileTypes: true,
                    });
                    for (const file of files) {
                      if (preexistingSet.has(file.name)) {
                        continue;
                      }
                      const fullPath = path.join(gameDirectory, file.name);
                      await fs.promises.rm(fullPath, {
                        recursive: true,
                        force: true,
                      });
                    }
                    if (fs.existsSync(preexistingMarkerPath)) {
                      await fs.promises.rm(preexistingMarkerPath, {
                        force: true,
                      });
                    }
                    // Only remove the directory itself if nothing pre-existing is left in it
                    const remaining = await fs.promises.readdir(gameDirectory);
                    if (remaining.length === 0) {
                      await fs.promises.rmdir(gameDirectory);
                      console.log(`Successfully deleted game directory`);
                    } else {
                      console.log(
                        `Kept game directory because it still contains ${remaining.length} pre-existing item(s): ${gameDirectory}`
                      );
                    }
                    break;
                  } catch (deleteError) {
                    attempts++;
                    console.error(
                      `Delete attempt ${attempts}/${maxAttempts} failed:`,
                      deleteError
                    );
                    if (attempts === maxAttempts) {
                      console.error(
                        `Failed to delete directory after ${maxAttempts} attempts`
                      );
                      throw deleteError;
                    }
                    await new Promise(resolve => setTimeout(resolve, 2000));
                  }
                }
              }

              console.log(`Successfully stopped download for: ${sanitizedGame}`);
              return true;
            } catch (error) {
              // A failed pause must not leave a successful-looking paused card while
              // a helper may still be transferring in the background.
              if (!isKill && (await fs.pathExists(jsonFilePath))) {
                const current = await fs.readJson(jsonFilePath);
                current.downloadingData = {
                  ...current.downloadingData,
                  stopped: Boolean(before.downloadingData.stopped),
                  downloading: Boolean(before.downloadingData.downloading),
                  extracting: Boolean(before.downloadingData.extracting),
                  verifying: Boolean(before.downloadingData.verifying),
                  updating: Boolean(before.downloadingData.updating),
                };
                await fs.writeJson(jsonFilePath, current, { spaces: 2 });
              }
              throw error;
            }
          }
        );
      } catch (error) {
        console.error("Error stopping download:", error);
        return false;
      }
    }
  );

  ipcMain.handle("repair-game-dlls", async (_, game, libraryDirectory) => {
    try {
      const name = sanitizeGameName(sanitizeText(game));
      if (!name || name !== game || name === "." || name === ".." || /[/\\]/.test(name)) {
        throw new Error("Invalid game name.");
      }
      return await withDownloadOperation(name, async () => {
        const settings = settingsManager.getSettings();
        const target = await dllRepair.resolveTarget(settings, name, libraryDirectory);
        return await safekeep.restore(
          target.directory,
          target.metadataName,
          safekeep.vaultRoot(settings)
        );
      });
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // Turn Ascendara Safekeep on or off, and optionally move its vault. Only sets
  // state and creates the folder; the renderer follows with folderExclusion so
  // Windows Security is asked to trust the vault in the same flow.
  ipcMain.handle("safekeep-configure", async (_, options = {}) => {
    try {
      const enabled = options.enabled !== false;
      if (
        options.directory !== undefined &&
        options.directory !== null &&
        options.directory !== ""
      ) {
        if (typeof options.directory !== "string" || !path.isAbsolute(options.directory))
          throw new Error("Choose a valid folder for Safekeep.");
        settingsManager.updateSetting(
          "safekeepDirectory",
          path.resolve(options.directory)
        );
      }
      settingsManager.updateSetting("safekeep", enabled);
      const vault = safekeep.vaultRoot(settingsManager.getSettings());
      if (enabled) await fs.ensureDir(vault);
      return { success: true, enabled, vault };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("safekeep-status", () => {
    const settings = settingsManager.getSettings();
    return {
      enabled: Boolean(settings.safekeep),
      excluded: Boolean(settings.excludeFolders),
      directory: settings.safekeepDirectory || "",
      vault: safekeep.vaultRoot(settings),
    };
  });

  const VERIFY_CONCURRENCY = 48;

  // Check an installed game against its filemap. Shared by verify and keep.
  async function checkInstallation(game, libraryDirectory) {
    const target = await dllRepair.resolveTarget(
      settingsManager.getSettings(),
      game,
      libraryDirectory
    );
    const gameDirectory = target.directory;
    const verifiedDirs = new Set();
    const gameInfoPath = await dllRepair.safePath(
      gameDirectory,
      target.metadataName,
      verifiedDirs
    );
    const filemapPath = await dllRepair.safePath(
      gameDirectory,
      "filemap.ascendara.json",
      verifiedDirs
    );
    const filemap = JSON.parse(
      await dllRepair.readBounded(
        gameDirectory,
        "filemap.ascendara.json",
        16 * 1024 * 1024
      )
    );
    const gameInfo = JSON.parse(
      await dllRepair.readBounded(gameDirectory, target.metadataName, 4 * 1024 * 1024)
    );
    const data = gameInfo.downloadingData;
    // An update that failed verification is finished (its files were rolled
    // back) but keeps updating: true beside verifyError; it may be re-verified.
    const failedUpdate = data?.updating && data.verifyError?.length;
    if (
      gameInfo.isRunning ||
      data?.downloading ||
      data?.extracting ||
      data?.verifying ||
      (data?.updating && !failedUpdate) ||
      data?.awaitingRecoveryAction
    ) {
      throw new Error("Wait for the game to finish downloading or running.");
    }
    // Files the game itself rewrote after installation (logs, update
    // manifests, settings) differ in size without being damaged.
    const filemapStat = await fs.promises.stat(filemapPath);
    const installedAt = filemapStat.mtimeMs;
    const entries =
      filemap && typeof filemap === "object"
        ? Object.keys(filemap).filter(filePath => {
            // Older filemaps list Ascendara's metadata, library artwork
            // (grid/hero/logo/header.ascendara.*) and its own working folders
            // (.ascendara_backup from old updates, staging), none of them game files.
            const normalized = filePath.replace(/\\/g, "/").toLowerCase();
            return !(
              (!normalized.includes("/") && normalized.includes(".ascendara.")) ||
              normalized.startsWith(".ascendara") ||
              normalized.endsWith(".log")
            );
          })
        : [];

    const results = new Array(entries.length);
    const workerCount = Math.min(VERIFY_CONCURRENCY, entries.length);
    let nextIndex = 0;
    let fatalError = null;

    const worker = async () => {
      while (!fatalError) {
        const index = nextIndex++;
        if (index >= entries.length) break;
        const filePath = entries[index];
        try {
          const { stat } = await dllRepair.safePathWithStat(
            gameDirectory,
            filePath,
            verifiedDirs
          );
          if (!stat) {
            results[index] = {
              file: filePath,
              error: "File not found",
              expected_size: filemap[filePath].size,
            };
            continue;
          }
          const changedByGame = stat.isFile() && stat.mtimeMs > installedAt + 2000;
          if (
            !stat.isFile() ||
            (stat.size !== filemap[filePath].size && !changedByGame)
          ) {
            results[index] = {
              file: filePath,
              error: "File size mismatch",
              expected_size: filemap[filePath].size,
            };
          }
        } catch (error) {
          if (error.code !== "ENOENT") {
            if (!fatalError) fatalError = error;
            return;
          }
          results[index] = {
            file: filePath,
            error: "File not found",
            expected_size: filemap[filePath].size,
          };
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, worker));
    if (fatalError) throw fatalError;
    const verifyErrors = results.filter(Boolean);
    return {
      gameInfo,
      gameInfoPath,
      data,
      filemap,
      filemapPath,
      filemapStat,
      verifyErrors,
    };
  }

  // Verify game handler
  ipcMain.handle("verify-game", async (_, game, libraryDirectory) => {
    try {
      const { gameInfo, gameInfoPath, data, verifyErrors } = await checkInstallation(
        game,
        libraryDirectory
      );

      // Checking a playable game only reports problems; it must not turn the
      // game into a failed download that can no longer be launched. A download
      // already marked as failed keeps its state so the Downloads page updates.
      if (verifyErrors.length > 0) {
        if (data?.verifyError?.length) {
          gameInfo.downloadingData = {
            downloading: false,
            verifying: false,
            extracting: false,
            updating: false,
            progressCompleted: "100.00",
            progressDownloadSpeeds: "0.00 B/s",
            timeUntilComplete: "0s",
            verifyError: verifyErrors,
          };
          await fs.promises.writeFile(gameInfoPath, JSON.stringify(gameInfo, null, 4));
        }
        return {
          success: false,
          error: `${verifyErrors.length} files failed verification`,
          errors: verifyErrors,
        };
      } else {
        delete gameInfo.downloadingData;
        await fs.promises.writeFile(gameInfoPath, JSON.stringify(gameInfo, null, 4));
        return { success: true };
      }
    } catch (error) {
      console.error("Error verifying game:", error);
      return { success: false, error: error.message };
    }
  });

  // Keep a game whose remaining verification failures the user accepts, such
  // as patch files the game's own updater removed. Only the files still failing
  // now leave the filemap; every other file keeps being verified.
  ipcMain.handle("keep-unverified-game", async (_, game, libraryDirectory) => {
    try {
      const { gameInfo, gameInfoPath, filemap, filemapPath, filemapStat, verifyErrors } =
        await checkInstallation(game, libraryDirectory);
      for (const { file } of verifyErrors) delete filemap[file];
      await fs.promises.writeFile(filemapPath, JSON.stringify(filemap));
      // The filemap's time marks the installation; files the game rewrote
      // since then must keep counting as changed by the game.
      await fs.promises.utimes(filemapPath, filemapStat.atime, filemapStat.mtime);
      delete gameInfo.downloadingData;
      delete gameInfo.extractionSources;
      await fs.promises.writeFile(gameInfoPath, JSON.stringify(gameInfo, null, 4));
      return { success: true, ignored: verifyErrors.length };
    } catch (error) {
      console.error("Error keeping unverified game:", error);
      return { success: false, error: error.message };
    }
  });

  // Resolve retained downloads across every configured library.
  async function extractionTarget(game) {
    const settings = settingsManager.getSettings();
    const name = sanitizeGameName(sanitizeText(game));
    if (!name || name !== game) throw new Error("Invalid game name.");
    for (const directory of [
      settings.downloadDirectory,
      ...(settings.additionalDirectories || []),
    ].filter(Boolean)) {
      const metadata = path.join(directory, name, `${name}.ascendara.json`);
      if (!(await fs.pathExists(metadata))) continue;
      const info = await fs.readJson(metadata);
      const data = info.downloadingData;
      if (
        !data ||
        data.sourceMissing ||
        !(
          data.error ||
          data.stopped ||
          data.verifyError?.length ||
          (info.privateSource &&
            data.pendingManualInstall &&
            /\.(zip|7z|rar)$/i.test(info.privateSource.package || ""))
        ) ||
        (!info.extractionSources && Number.parseFloat(data.progressCompleted) < 100) ||
        (!info.extractionSources &&
          !Number.isFinite(Number.parseFloat(data.progressCompleted)))
      ) {
        throw new Error("This download is not ready for an extraction retry.");
      }
      return { metadata, info };
    }
    throw new Error("Download metadata was not found.");
  }

  ipcMain.handle("check-retry-extract", async (_, game) => {
    try {
      await extractionTarget(game);
      return true;
    } catch {
      return false;
    }
  });

  const extractionStarts = new Set();
  const retryExtraction = game =>
    withDownloadOperation
      .after(sanitizeGameName(sanitizeText(game)), () => startExtraction(game))
      .catch(error => ({ success: false, error: error.message }));
  const startExtraction = async game => {
    const running = downloadProcesses.get(game);
    if (
      extractionStarts.has(game) ||
      (running &&
        running.exitCode === null &&
        running.signalCode === null &&
        !running.killed)
    ) {
      return {
        success: false,
        error: "A downloader is still running for this game. Try again after it exits.",
      };
    }
    extractionStarts.add(game);
    try {
      const { metadata, info } = await extractionTarget(game);
      const executable = await resolveDownloaderExecutable();
      const args = ["--retry-extraction", metadata];
      // Publish a busy state before spawning so repeated clicks cannot start a
      // second extraction. Restore the prior state if the process cannot start.
      const { ownerPid, ...previous } = info.downloadingData;
      info.downloadingData = {
        ...previous,
        error: false,
        stopped: false,
        verifyError: null,
        extracting: true,
        downloading: false,
        verifying: false,
        awaitingRecoveryAction: false,
        progressCompleted: "100.00",
        progressDownloadSpeeds: "0.00 KB/s",
        timeUntilComplete: "Preparing extraction...",
      };
      await fs.writeJson(metadata, info, { spaces: 4 });
      try {
        const child = spawn(executable, args, {
          stdio: "ignore",
          windowsHide: true,
          env: downloaderEnv(),
        });
        downloadProcesses.set(game, child);
        child.once("close", async (code, signal) => {
          if (downloadProcesses.get(game) === child) downloadProcesses.delete(game);
          // Ended from outside, e.g. by the PC shutting down: not a failure. The
          // download watchdog sees the helper is gone and extracts again.
          if (wasTerminated(code, signal)) {
            console.warn(
              `Extraction of ${game} was ended by the system (${signal || code})`
            );
            return;
          }
          // An incompatible or crashed binary must not leave the UI extracting forever.
          if (code !== 0) {
            try {
              const current = await fs.readJson(metadata);
              if (
                current.downloadingData &&
                !current.downloadingData.error &&
                !current.downloadingData.stopped
              ) {
                current.downloadingData = {
                  ...previous,
                  error: true,
                  extracting: false,
                  message: `Extraction process exited (code ${code}). Source files were retained. Check downloadmanager.log.`,
                };
                await fs.writeJson(metadata, current, { spaces: 4 });
              }
            } catch (error) {
              console.error("Could not record extraction exit:", error);
            }
          }
        });
        await new Promise((resolve, reject) => {
          child.once("spawn", resolve);
          child.once("error", reject);
        });
        return { success: true };
      } catch (error) {
        downloadProcesses.delete(game);
        info.downloadingData = previous;
        await fs.writeJson(metadata, info, { spaces: 4 });
        throw error;
      }
    } catch (error) {
      return { success: false, error: error.message };
    } finally {
      extractionStarts.delete(game);
    }
  };
  ipcMain.handle("retry-extract", (_, game) => retryExtraction(game));

  // Retry download handler
  ipcMain.handle("retry-download", async (_, link, game, online, dlc, version) => {
    const settings = settingsManager.getSettings();
    try {
      if (!settings.downloadDirectory) {
        throw new Error("Download directory not set. Please configure it in Settings.");
      }
      assertLocalTorrentEnabled(settings, link);
      const gamesDirectory = settings.downloadDirectory;

      const executablePath = await resolveDownloaderExecutable();
      const spawnCommand = [
        link,
        game,
        online,
        dlc,
        "false",
        "false",
        version,
        "0",
        gamesDirectory,
      ];

      const downloadProcess = spawn(executablePath, spawnCommand, {
        env: downloaderEnv(),
      });
      retryDownloadProcesses.set(game, downloadProcess);

      downloadProcess.on("error", err => {
        console.error(`Failed to start retry download process: ${err}`);
        if (retryDownloadProcesses.get(game) === downloadProcess) {
          retryDownloadProcesses.delete(game);
        }
      });

      downloadProcess.stdout.on("data", data => {
        console.log(`stdout: ${data}`);
      });

      downloadProcess.stderr.on("data", data => {
        console.error(`stderr: ${data}`);
      });

      downloadProcess.on("close", code => {
        console.log(`Download process exited with code ${code}`);
        if (retryDownloadProcesses.get(game) === downloadProcess) {
          retryDownloadProcesses.delete(game);
        }
      });

      return true;
    } catch (error) {
      console.error("Error retrying download:", error);
      return false;
    }
  });

  // Resume download handler
  const resumeDownload = async game => {
    const privateResult = await require("./privateSources").resume(game);
    if (privateResult) return privateResult;
    const usenetResult = await require("./usenet").resume(game);
    if (usenetResult) return usenetResult;
    try {
      return await withDownloadOperation(
        sanitizeGameName(sanitizeText(game)),
        async () => {
          console.log(`Resuming download for game: ${game}`);
          const sanitizedGame = sanitizeGameName(sanitizeText(game));
          if (!sanitizedGame || sanitizedGame === "." || sanitizedGame === "..") {
            throw new Error("Invalid game name.");
          }
          const settings = settingsManager.getSettings();

          // Find the game directory across all possible locations
          let gameDirectory = null;
          const allDirectories = [
            settings.downloadDirectory,
            ...(settings.additionalDirectories || []),
          ];

          for (const dir of allDirectories.filter(Boolean)) {
            const testPath = path.join(dir, sanitizedGame);
            if (fs.existsSync(testPath)) {
              gameDirectory = testPath;
              console.log(`Found game directory at: ${gameDirectory}`);
              break;
            }
          }

          if (!gameDirectory) {
            console.error(`Game directory not found for: ${sanitizedGame}`);
            return { success: false, error: "Game directory not found" };
          }

          // Read the game info JSON to get download details
          const jsonFile = path.join(gameDirectory, `${sanitizedGame}.ascendara.json`);
          if (!fs.existsSync(jsonFile)) {
            console.error(`Game info JSON not found: ${jsonFile}`);
            return { success: false, error: "Game info not found" };
          }

          let gameInfo;
          try {
            gameInfo = JSON.parse(fs.readFileSync(jsonFile, "utf8"));
          } catch (jsonError) {
            console.error(`Error reading game info JSON: ${jsonError}`);
            return { success: false, error: "Failed to read game info" };
          }

          if (!gameInfo.downloadingData?.stopped) {
            return { success: false, error: "This download is not paused." };
          }
          const live = matchingHelpers(
            await listHelpers(),
            sanitizedGame,
            gameDirectory,
            [
              gameInfo.downloadingData.ownerPid,
              downloadProcesses.get(sanitizedGame)?.pid,
            ].filter(Number.isInteger)
          );
          if (live.length)
            return {
              success: false,
              error: "The previous downloader is still stopping. Try again shortly.",
            };

          // Check if there's cached download data with the original link
          const cachedDataPath = path.join(
            app.getPath("userData"),
            "downloadCache",
            `${sanitizedGame}.json`
          );

          let downloadLink = null;
          let browserDirect = false;
          let fileList = false;
          let online = gameInfo.online || "false";
          let dlc = gameInfo.dlc || "false";
          let isVr = gameInfo.isVr || "false";
          let version = gameInfo.version || "";
          let size = gameInfo.size || "";
          let gameID = gameInfo.gameID || "";

          if (fs.existsSync(cachedDataPath)) {
            try {
              const cachedData = JSON.parse(fs.readFileSync(cachedDataPath, "utf8"));
              downloadLink = cachedData.link;
              browserDirect = cachedData.browserDirect === true;
              fileList = cachedData.fileList === true;
              console.log(`Found cached download link: ${linkForLog(downloadLink)}`);
            } catch (cacheError) {
              console.error(`Error reading cached download data: ${cacheError}`);
            }
          }

          if (!downloadLink) {
            console.error(`No download link found for: ${sanitizedGame}`);
            return {
              success: false,
              error: "Download link not found. Cannot resume.",
            };
          }

          assertLocalTorrentEnabled(settings, downloadLink);

          // Torrents resume in the same downloader, which rechecks pieces on disk.
          const torrentDownload = isTorrentLink(downloadLink);
          const targetDirectory = path.dirname(gameDirectory);
          let spawnCommand = [
            downloadLink,
            sanitizedGame,
            online,
            dlc,
            isVr,
            String(Boolean(gameInfo.downloadingData.updating)),
            version || "-1",
            String(size),
            targetDirectory,
            gameID || "",
          ];

          if (browserDirect && !torrentDownload)
            spawnCommand.push("--provider", "direct");
          if (fileList) spawnCommand.push("--file-list");

          // Add notification flags if enabled
          if (settings.notifications) {
            spawnCommand = spawnCommand.concat(["--withNotification", settings.theme]);
          }

          const executablePath = await resolveDownloaderExecutable();

          // Publish a starting state while retaining the last checkpoint for the UI.
          const pausedData = { ...gameInfo.downloadingData };
          gameInfo.downloadingData = {
            ...pausedData,
            stopped: false,
            downloading: true,
            error: false,
            progressDownloadSpeeds: "0.00 B/s",
            timeUntilComplete: "0s",
          };
          delete gameInfo.downloadingData.ownerPid;
          delete gameInfo.downloadingData.refreshingLink;
          delete gameInfo.downloadingData.checkingProgress;
          fs.writeFileSync(jsonFile, JSON.stringify(gameInfo, null, 2));
          let downloadProcess;
          try {
            downloadProcess = spawn(executablePath, spawnCommand, {
              detached: true,
              stdio: "ignore",
              windowsHide: true,
              env: downloaderEnv(),
            });
            await waitForSpawn(downloadProcess);
          } catch (error) {
            gameInfo.downloadingData = pausedData;
            fs.writeFileSync(jsonFile, JSON.stringify(gameInfo, null, 2));
            throw error;
          }
          downloadProcess.on("error", error => console.error("Downloader error:", error));
          watchEarlyExit(downloadProcess, code => {
            if (stoppedProcesses.has(downloadProcess)) return;
            console.error(
              `Downloader for ${sanitizedGame} exited with code ${code} right after resuming`
            );
            recordEarlyExit(jsonFile, code);
          });
          downloadProcess.once("exit", () => {
            if (downloadProcesses.get(sanitizedGame) === downloadProcess)
              downloadProcesses.delete(sanitizedGame);
          });
          refreshLinkOnFailure(downloadProcess, sanitizedGame);
          const analyticsParams = { game: sanitizedGame, game_id: gameInfo.gameID };
          sendAnalyticsEvent("download_resume", analyticsParams);
          trackDownloadOutcome(downloadProcess, path.dirname(jsonFile), analyticsParams);

          downloadProcesses.set(sanitizedGame, downloadProcess);
          downloadProcess.unref();

          console.log(`Successfully resumed download for: ${sanitizedGame}`);
          return { success: true };
        }
      );
    } catch (error) {
      console.error("Error resuming download:", error);
      return { success: false, error: error.message };
    }
  };
  ipcMain.handle("resume-download", (_, game) => resumeDownload(game));

  const linkRefresher = megadb.createLinkRefresher({
    resume: resumeDownload,
    locate: async game => {
      const settings = settingsManager.getSettings();
      for (const directory of [
        settings.downloadDirectory,
        ...(settings.additionalDirectories || []),
      ].filter(Boolean)) {
        const metadata = path.join(directory, game, `${game}.ascendara.json`);
        if (await fs.pathExists(metadata))
          return {
            metadata,
            cacheFile: path.join(
              app.getPath("userData"),
              "downloadCache",
              `${game}.json`
            ),
          };
      }
      return null;
    },
  });
  // Continue with a new link when the host's link stopped working.
  const refreshLinkOnFailure = (child, game) => {
    child.once("exit", () => {
      if (!stoppedProcesses.has(child)) linkRefresher.refresh(game, { automatic: true });
    });
  };
  ipcMain.handle("refresh-download-link", (_, game) =>
    linkRefresher.refresh(sanitizeGameName(sanitizeText(game)))
  );

  startDownloadWatchdog({
    getDirectories: () => {
      const settings = settingsManager.getSettings();
      return [
        settings.downloadDirectory,
        ...(settings.additionalDirectories || []),
      ].filter(Boolean);
    },
    retryExtraction,
    resumeDownload,
    isRefreshingLink: linkRefresher.isRefreshing,
  });
  ipcMain.handle("get-download-stalls", () => getDownloadStalls());

  // Download soundtrack
  ipcMain.handle("download-soundtrack", async (_, soundtracklink, game = "none") => {
    try {
      const os = require("os");
      const desktopDir = path.join(os.homedir(), "Desktop");
      let targetDir = desktopDir;
      if (game && game !== "none") {
        const safeGame = game.replace(/[<>:"/\\|?*]+/g, "").trim();
        targetDir = path.join(desktopDir, safeGame);
        if (!fs.existsSync(targetDir)) {
          fs.mkdirSync(targetDir, { recursive: true });
        }
      }
      let fileName = path.basename(soundtracklink.split("?")[0]);
      fileName = decodeURIComponent(fileName);
      const filePath = path.join(targetDir, fileName);

      const response = await axios({
        method: "get",
        url: soundtracklink,
        responseType: "stream",
      });

      await new Promise((resolve, reject) => {
        const file = fs.createWriteStream(filePath);
        response.data.pipe(file);
        file.on("finish", () => file.close(resolve));
        file.on("error", err => {
          fs.unlink(filePath, () => reject(err));
        });
      });
      return { success: true, filePath };
    } catch (error) {
      console.error("Error downloading soundtrack:", error);
      return { success: false, error: error.message };
    }
  });
}

/**
 * Get download processes map
 */
function getDownloadProcesses() {
  return downloadProcesses;
}

module.exports = {
  registerDownloadHandlers,
  getDownloadProcesses,
};
