/**
 * Local Refresh Module
 * Keeps the local game index in sync with the one the API publishes
 */

const fs = require("fs-extra");
const path = require("path");
const { pathToFileURL } = require("url");
const { ipcMain, BrowserWindow, app, protocol, net } = require("electron");
const { getSettingsManager } = require("../core/settings");
const {
  COVER_SCHEME,
  IMG_ID_PATTERN,
  syncCommunityIndex,
  ensureIndexCover,
  getIndexCover,
  prefetchCovers,
} = require("./community-index");
const { getIndexStatus, runIndexRelay } = require("./index-relay");

let publicIndexDownloading = false;

function registerLocalRefreshHandlers() {
  const settingsManager = getSettingsManager();

  // Serves ascendara-cover://cover/<imgID> straight from the index folder.
  // Chromium reads and decodes the file, so the main thread never touches the bytes.
  protocol.handle(COVER_SCHEME, async request => {
    const imgID = decodeURIComponent(new URL(request.url).pathname.slice(1));
    const indexPath = settingsManager.getSettings().localIndex;
    if (!indexPath || !IMG_ID_PATTERN.test(imgID)) {
      return new Response(null, { status: 404 });
    }
    try {
      const coverPath = await ensureIndexCover(indexPath, imgID);
      if (!coverPath) return new Response(null, { status: 404 });
      const response = await net.fetch(pathToFileURL(coverPath).toString());
      const headers = new Headers(response.headers);
      headers.set("Content-Type", "image/jpeg");
      headers.set("Access-Control-Allow-Origin", "*");
      return new Response(response.body, { status: response.status, headers });
    } catch (error) {
      console.error("Error serving index cover:", error);
      return new Response(null, { status: 500 });
    }
  });

  ipcMain.handle("get-default-local-index-path", () => {
    return path.join(app.getPath("appData"), "ascendara", "localindex");
  });

  ipcMain.handle("get-local-refresh-progress", async (_, outputPath) => {
    try {
      const progressFilePath = path.join(outputPath, "progress.json");
      if (fs.existsSync(progressFilePath)) {
        return JSON.parse(fs.readFileSync(progressFilePath, "utf8"));
      }
      return null;
    } catch (error) {
      return null;
    }
  });

  // Handler to check if public index download is in progress
  ipcMain.handle("get-public-index-download-status", async () => {
    return { isDownloading: publicIndexDownloading };
  });

  ipcMain.handle("download-shared-index", async (_, outputPath) => {
    if (publicIndexDownloading) {
      return { success: true, message: "Download already in progress" };
    }
    outputPath =
      outputPath ||
      settingsManager.getSettings().localIndex ||
      path.join(app.getPath("appData"), "ascendara", "localindex");
    if (!settingsManager.updateSetting("localIndex", outputPath)) {
      throw new Error("Failed to save the index location");
    }
    const mainWindow = BrowserWindow.getAllWindows()[0];
    mainWindow?.webContents.send("settings-updated", settingsManager.getSettings());

    // Set downloading flag and notify renderer
    publicIndexDownloading = true;
    if (mainWindow) {
      mainWindow.webContents.send("public-index-download-started");
    }

    // Run the entire process in the background without blocking
    setImmediate(async () => {
      try {
        if (mainWindow) {
          mainWindow.webContents.send("public-index-download-progress", {
            downloaded: 0,
            total: 0,
            progress: -1,
            phase: "downloading",
          });
        }

        await syncCommunityIndex(outputPath, {
          force: true,
          blacklist: settingsManager.getSettings().blacklistIDs,
        });
        prefetchCovers(outputPath);
        console.log("Shared index set up successfully");

        publicIndexDownloading = false;
        if (mainWindow) {
          mainWindow.webContents.send("public-index-download-progress", {
            downloaded: 100,
            total: 100,
            progress: 100,
            phase: "complete",
          });
          mainWindow.webContents.send("public-index-download-complete");
          // Dispatch index-refreshed event to reload UI
          mainWindow.webContents.executeJavaScript(`
            window.dispatchEvent(new CustomEvent("index-refreshed", {
              detail: { timestamp: Date.now() }
            }));
          `);
        }
      } catch (error) {
        console.error("Failed to download shared index:", error);
        publicIndexDownloading = false;
        if (mainWindow) {
          mainWindow.webContents.send("public-index-download-error", {
            error: error.message,
          });
        }
      }
    });

    // Return immediately so UI doesn't block
    return { success: true, message: "Download started in background" };
  });

  // Bring the local game list up to date and tell the UI if it changed
  const syncIndexQuietly = async () => {
    const { localIndex, blacklistIDs } = settingsManager.getSettings();
    if (publicIndexDownloading) {
      return { success: true, updated: false, skipped: true };
    }

    // Someone who never set an index up gets one in the default location
    const indexPath =
      localIndex || path.join(app.getPath("appData"), "ascendara", "localindex");
    if (!localIndex) {
      settingsManager.updateSetting("localIndex", indexPath);
    }

    try {
      const result = await syncCommunityIndex(indexPath, { blacklist: blacklistIDs });
      // Not awaited: covers fill in behind the scenes
      prefetchCovers(indexPath);
      if (result.updated) {
        const mainWindow = BrowserWindow.getAllWindows()[0];
        if (mainWindow) {
          mainWindow.webContents.executeJavaScript(`
            window.dispatchEvent(new CustomEvent("index-refreshed", {
              detail: { timestamp: Date.now() }
            }));
          `);
        }
      }
      return { success: true, ...result };
    } catch (error) {
      console.error("Failed to sync community index:", error);
      return { success: false, error: error.message };
    }
  };

  ipcMain.handle("sync-community-index", syncIndexQuietly);

  // Fast non-parsing check used during boot to confirm a non-empty catalog
  // exists on disk without parsing the multi-MB JSON on the main thread.
  ipcMain.handle("has-local-index-file", async () => {
    const settings = settingsManager.getSettings();
    if (settings.customSourcesMode && !settings.combineSources) return false;
    const indexPath = settings.localIndex;
    if (!indexPath) return false;
    try {
      const stat = await fs.promises.stat(path.join(indexPath, "ascendara_games.json"));
      return stat.isFile() && stat.size > 0;
    } catch {
      return false;
    }
  });

  // Inspect the file itself: a saved path or previous successful download is
  // not proof that the catalog still exists and can be read.
  // Parsing the multi-MB catalog stalls the main thread, so reuse the last
  // result until the file changes
  let healthCache = null;
  const inspectLocalIndex = async () => {
    const settings = settingsManager.getSettings();
    if (settings.customSourcesMode && !settings.combineSources)
      return { status: "custom" };
    const indexPath = settings.localIndex;
    if (!indexPath) return { status: "missing-path" };
    try {
      const filePath = path.join(indexPath, "ascendara_games.json");
      const stat = await fs.promises.stat(filePath);
      const key = `${filePath}|${stat.size}|${stat.mtimeMs}`;
      if (healthCache?.key === key) return healthCache.result;
      const data = await fs.readJson(filePath);
      const result =
        !Array.isArray(data?.games) || data.games.length === 0
          ? { status: "empty", path: indexPath }
          : { status: "ready", path: indexPath, games: data.games.length };
      healthCache = { key, result };
      return result;
    } catch (error) {
      return {
        status: error.code === "ENOENT" ? "missing" : "unreadable",
        path: indexPath,
        error: error.message,
      };
    }
  };
  ipcMain.handle("get-local-index-health", inspectLocalIndex);

  ipcMain.handle("repair-local-index", async () => {
    try {
      const settings = settingsManager.getSettings();
      if (settings.customSourcesMode && !settings.combineSources) {
        return {
          success: false,
          error: "Manage the selected source in Game Index settings.",
        };
      }
      const indexPath =
        settings.localIndex ||
        path.join(app.getPath("appData"), "ascendara", "localindex");
      if (!settingsManager.updateSetting("localIndex", indexPath)) {
        throw new Error("Could not save the game index location.");
      }
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send("settings-updated", settingsManager.getSettings());
      }
      // Force replacement of an empty/corrupt file, regardless of its timestamp.
      await syncCommunityIndex(indexPath, {
        force: true,
        blacklist: settings.blacklistIDs,
      });
      const health = await inspectLocalIndex();
      if (health.status !== "ready") {
        throw new Error(
          "The downloaded game index could not be loaded. Check its storage location in Settings."
        );
      }
      prefetchCovers(indexPath);
      return { success: true, ...health };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("get-index-status", () => getIndexStatus());

  // Help the API refresh the index from this machine, then pick up the result
  ipcMain.handle("start-index-relay", async () => {
    const result = await runIndexRelay();
    if (result.success) {
      await syncIndexQuietly();
    }
    return result;
  });

  ipcMain.handle("get-index-cover", async (_, imgID) => {
    const indexPath = settingsManager.getSettings().localIndex;
    if (!indexPath) return null;
    try {
      return await getIndexCover(indexPath, imgID);
    } catch (error) {
      console.error("Error getting index cover:", error);
      return null;
    }
  });
}

module.exports = {
  registerLocalRefreshHandlers,
};
