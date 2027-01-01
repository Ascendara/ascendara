/**
 * Ascendara Main Process
 * Entry point for the Electron application
 *
 * This file has been refactored to use modular architecture.
 * All functionality is organized into separate modules in the ./modules directory.
 *
 * Start the app in development mode by running `yarn start`.
 * Build the app from source to an executable by running `yarn dist`.
 * Note: This will run the build_ascendara.py script to build the index files, then build the app.
 */

const path = require("path");
try {
  const projectRoot = path.resolve(__dirname, "..");
  if (
    process.cwd() !== projectRoot &&
    require("fs").existsSync(path.join(projectRoot, "package.json"))
  ) {
    process.chdir(projectRoot);
  }
} catch (e) {
  // Ignore cwd change failures in packaged environments
}
require("dotenv").config();

// Finder-launched apps do not inherit Homebrew paths. Child game processes need Wine too.
if (process.platform !== "win32") {
  process.env.PATH = require("./modules/compat/wine-setup").runtimePath();
}

const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  nativeImage,
  powerMonitor,
  session,
} = require("electron");
const http = require("http");
const { proxyLocalRequest } = require("./modules/core/local-api-proxy");
const livePing = require("./modules/app/livePing");
const fs = require("fs-extra");
const { isLinux } = require("./modules/core/config");
const {
  APP_HOST_RESOLVER_RULE,
  closeAppServers,
  describePortHolder,
  holdAppPort,
  isAllowedLocalRequest,
  resolvePublicFile,
} = require("./modules/core/local-server-security");

// The window must only reach the local server on 127.0.0.1 (must be set before app ready)
if (app.isPackaged) {
  app.commandLine.appendSwitch("host-resolver-rules", APP_HOST_RESOLVER_RULE);
}

// Configure Linux sandbox and safe Wayland/GPU defaults before app ready.
// Respects Chromium's GPU blocklist and crash-limit fallback instead of forcing
// overrides that break Wayland/Vulkan or cause infinite GPU respawn loops on exit.
const { configureLinuxGraphics } = require("./modules/core/linux-gpu");
configureLinuxGraphics({ app });

// Same keyring as the launch that sealed the saved logins (must be set before app ready)
const { pinPasswordStore } = require("./modules/core/password-store");
pinPasswordStore({ app });

// Import modules
const {
  config,
  logger,
  utils,
  settings,
  window: windowModule,
  discordRpc,
  protocol,
  tools,
  steamcmd,
  updates,
  downloads,
  games,
  localRefresh,
  ludusavi,
  translations,
  system,
  themes,
  ipcHandlers,
} = require("./modules");

// Destructure commonly used values from config
const { appVersion, isDev } = config;

// Initialize logger
logger.initializeLogger();

// Print dev mode intro if in development
if (isDev) {
  utils.printDevModeIntro(appVersion, process.env.NODE_ENV || "development", isDev);
}

// Global variables
let tray = null;
let localServers = [];
let watcherProcess = null;
let devViteProcess = null;

function isLocalPortOpen(port, host = "localhost") {
  const net = require("net");
  return new Promise(resolve => {
    const socket = net.createConnection({ port, host });
    let settled = false;
    const finish = open => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(500);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

async function ensureDevServerRunning() {
  if (!isDev) return;
  if (await isLocalPortOpen(5173)) return;

  const viteBin = path.resolve(__dirname, "../node_modules/vite/bin/vite.js");
  if (!fs.existsSync(viteBin)) return;

  console.log("Dev server not running on port 5173, starting Vite automatically...");
  const { spawn } = require("child_process");
  devViteProcess = spawn(process.execPath, [viteBin], {
    cwd: path.resolve(__dirname, ".."),
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  devViteProcess.stdout.on("data", data => {
    console.log(`[VITE] ${data.toString().trim()}`);
  });
  devViteProcess.stderr.on("data", data => {
    console.error(`[VITE ERROR] ${data.toString().trim()}`);
  });
  devViteProcess.on("exit", () => {
    devViteProcess = null;
  });

  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await isLocalPortOpen(5173)) {
      console.log("Vite dev server is ready on http://localhost:5173");
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
}

function terminateDevServer() {
  if (devViteProcess && !devViteProcess.killed) {
    if (process.platform === "win32") {
      const { exec } = require("child_process");
      exec(`taskkill /pid ${devViteProcess.pid} /T /F`, () => {});
    } else {
      devViteProcess.kill("SIGTERM");
    }
    devViteProcess = null;
  }
}

/**
 * Launch crash reporter
 */
function launchCrashReporter(errorType, errorMessage) {
  const { spawn } = require("child_process");

  let crashReporterPath;
  if (isDev) {
    crashReporterPath =
      process.platform === "win32"
        ? path.join(
            "./binaries/AscendaraCrashReporter/target/release/AscendaraCrashReporter.exe"
          )
        : path.join(
            "./binaries/AscendaraCrashReporter/target/release/AscendaraCrashReporter"
          );
  } else {
    crashReporterPath =
      process.platform === "win32"
        ? path.join(config.appDirectory, "/resources/AscendaraCrashReporter.exe")
        : path.join(process.resourcesPath, "AscendaraCrashReporter");
  }

  if (!fs.existsSync(crashReporterPath)) {
    console.error("Crash reporter not found at:", crashReporterPath);
    return;
  }

  const crashReporter = spawn(crashReporterPath, [errorType, errorMessage], {
    detached: true,
    stdio: "ignore",
  });

  crashReporter.unref();
}

/**
 * Create system tray
 */
function createTray() {
  // Use the correct icon path - try multiple locations
  const isUnix = process.platform !== "win32";
  const isMac = process.platform === "darwin";
  let iconPath;
  if (isDev) {
    iconPath = isMac
      ? path.join(__dirname, "../readme/logo/icns/icon.icns")
      : isUnix
        ? path.join(__dirname, "../readme/logo/png/ascendara_64x.png")
        : path.join(__dirname, "../readme/logo/ico/ascendara_64x.ico");
  } else {
    // In production, icon should be in resources
    iconPath = path.join(
      process.resourcesPath,
      isMac ? "icon.icns" : isUnix ? "icon.png" : "icon.ico"
    );
    // Fallback to app directory if not in resources
    if (!fs.existsSync(iconPath)) {
      iconPath = path.join(
        config.appDirectory,
        isMac ? "icon.icns" : isUnix ? "icon.png" : "icon.ico"
      );
    }
  }

  // Verify icon exists
  if (!fs.existsSync(iconPath)) {
    console.error("Tray icon not found at:", iconPath);
    iconPath = isMac
      ? path.join(__dirname, "../readme/logo/icns/icon.icns")
      : isUnix
        ? path.join(__dirname, "../readme/logo/png/ascendara_64x.png")
        : path.join(__dirname, "../readme/logo/ico/ascendara_64x.ico");
  }

  let icon = nativeImage.createFromPath(iconPath);
  if (isMac && icon.isEmpty()) {
    icon = nativeImage.createFromPath(
      isDev
        ? path.join(__dirname, "../readme/logo/png/ascendara_64x.png")
        : path.join(process.resourcesPath, "icon.png")
    );
  }
  tray = new Tray(isMac ? icon.resize({ width: 16, height: 16 }) : icon);

  const contextMenu = Menu.buildFromTemplate([
    {
      label: "Show Ascendara",
      click: () => {
        windowModule.showWindow();
      },
    },
    {
      label: "Hide Ascendara",
      click: () => {
        windowModule.hideWindow();
      },
    },
    { type: "separator" },
    {
      label: "Quit",
      click: () => {
        app.isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setToolTip("Ascendara");
  tray.setContextMenu(contextMenu);

  // Double-click to show/hide window
  tray.on("double-click", () => {
    const mainWindow = windowModule.getMainWindow();
    if (mainWindow) {
      if (mainWindow.isVisible()) {
        windowModule.hideWindow();
      } else {
        windowModule.showWindow();
      }
    } else {
      windowModule.showWindow();
    }
  });

  // Single click to show window (Windows behavior)
  if (process.platform === "win32") {
    tray.on("click", () => {
      windowModule.showWindow();
    });
  }

  console.log("System tray created successfully");
}

/**
 * Start the achievement watcher process
 */
function startAchievementWatcher() {
  // Migrate the legacy completion flag before the watcher can rewrite it.
  require("./modules/core/onboarding").hasCompletedOnboarding();

  const { spawn } = require("child_process");

  const isUnix = process.platform !== "win32";
  const watcherExePath = isUnix
    ? isDev
      ? "./binaries/AscendaraAchievementWatcher/dist/AscendaraAchievementWatcher"
      : path.join(process.resourcesPath, "AscendaraAchievementWatcher")
    : isDev
      ? "./binaries/AscendaraAchievementWatcher/dist/AscendaraAchievementWatcher.exe"
      : path.join(process.resourcesPath, "AscendaraAchievementWatcher.exe");

  if (!fs.existsSync(watcherExePath)) {
    console.error("Achievement watcher not found at:", watcherExePath);
    return;
  }

  try {
    watcherProcess = spawn(watcherExePath, [], {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        ASCENDARA_STEAM_WEB_API_KEY: config.steamWebApiKey,
      },
      windowsHide: !isUnix,
    });
  } catch (error) {
    // spawn throws synchronously for binaries built for another platform (ENOEXEC)
    console.error("Failed to start achievement watcher:", error);
    watcherProcess = null;
    return;
  }

  watcherProcess.stdout.on("data", data => {
    console.log(`[WATCHER] ${data.toString().trim()}`);
  });

  watcherProcess.stderr.on("data", data => {
    console.error(`[WATCHER ERROR] ${data.toString().trim()}`);
  });

  watcherProcess.on("error", error => {
    console.error("Achievement watcher error:", error);
  });

  watcherProcess.on("exit", (code, signal) => {
    console.log(`Achievement watcher exited with code ${code} and signal ${signal}`);
    watcherProcess = null;
  });

  console.log("Achievement watcher started");
}

/**
 * Terminate the achievement watcher process
 */
function terminateWatcher() {
  if (watcherProcess && !watcherProcess.killed) {
    if (process.platform === "win32") {
      const { exec } = require("child_process");
      exec(`taskkill /pid ${watcherProcess.pid} /T /F`, err => {
        if (err) {
          console.error("Error terminating watcher:", err);
        }
      });
    } else {
      watcherProcess.kill("SIGTERM");
    }
    watcherProcess = null;
  }
}

/**
 * Register critical IPC handlers (needed immediately)
 */
function registerCriticalHandlers() {
  settings.registerSettingsHandlers();
  windowModule.registerWindowHandlers();
  protocol.registerProtocolHandlers();
  tools.registerToolHandlers();
  updates.registerUpdateHandlers();
  downloads.registerDownloadHandlers();
  require("./modules/downloads/privateSources").registerPrivateSourceHandlers();
  require("./modules/sources/torznab").registerTorznabHandlers();
  require("./modules/downloads/usenet").registerUsenetHandlers();
  require("./modules/downloads/qbittorrent").registerQbittorrentHandlers();
  games.registerGameHandlers();
  require("./modules/library/libraryTransfer").registerLibraryTransferHandlers();
  require("./modules/library/steamShortcuts").registerSteamShortcutHandlers();
  require("./modules/store-accounts").registerStoreAccountHandlers();
  require("./modules/retro").registerRetroHandlers();
  require("./modules/app/plugins").registerPluginHandlers();
  system.registerSystemHandlers();
  require("./modules/compat/proton").registerRunnerHandlers();
  if (process.platform === "darwin") {
    require("./modules/compat/highball").registerHighballHandlers();
    require("./modules/compat/highball-db").registerHighballDbHandlers();
  }
  if (isLinux) {
    const { registerProtonHandlers } = require("./modules/compat/proton");
    registerProtonHandlers();

    const {
      registerUmuDatabaseHandlers,
      refreshUmuDatabase,
    } = require("./modules/compat/umu-database");
    registerUmuDatabaseHandlers();

    refreshUmuDatabase().catch(e =>
      console.warn("[UMU-DB] Background refresh failed:", e.message)
    );
  }
  ipcHandlers.registerMiscHandlers();
  translations.registerTranslationHandlers();
  localRefresh.registerLocalRefreshHandlers();
}

/**
 * Register deferred IPC handlers (can wait until after window loads)
 */
function registerDeferredHandlers() {
  steamcmd.registerSteamCMDHandlers();
  ludusavi.registerLudusaviHandlers();
  themes.registerThemeHandlers();
}

/**
 * Initialize the application
 */
async function initializeApp() {
  // Setup single instance lock and protocol handling
  const isPrimaryInstance = protocol.setupSingleInstance();
  if (!isPrimaryInstance) {
    return;
  }

  // Log GPU process exits for diagnostics; Chromium handles software fallback
  // once its crash limit is reached. Registered before async startup awaits
  // so early GPU exits are never missed.
  app.on("child-process-gone", (_event, details) => {
    if (details.type === "GPU") {
      console.error(
        `GPU process gone: ${details.reason} (exitCode: ${details.exitCode})`
      );
    }
  });

  // Check for broken version in the background so app.whenReady() and window
  // creation are not blocked by network latency or offline timeouts.
  void updates.checkBrokenVersion();

  // Check installed tools
  tools.checkInstalledTools();

  // MIME type lookup for local server
  const mimeTypes = {
    ".html": "text/html",
    ".js": "application/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".eot": "application/vnd.ms-fontobject",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".webp": "image/webp",
  };

  // App ready handler
  app.whenReady().then(async () => {
    // Reset quitting flag on app start
    app.isQuitting = false;

    // safeStorage only works from here on. The keyring is opened only for secrets that
    // need it: on KDE opening it can show a KWallet prompt.
    settings.getSettingsManager().migrateSecretStorage();
    settings.getSettingsManager().retirePreMigrationBackup();

    // Start local HTTP server in production to serve app from localhost
    // This allows Firebase auth to work since 'localhost' can be added to authorized domains
    if (!isDev) {
      const serveLocalRequest = (req, res) => {
        if (!isAllowedLocalRequest(req)) {
          res.writeHead(403);
          res.end("Forbidden");
          return;
        }
        res.setHeader("X-Content-Type-Options", "nosniff");
        if (proxyLocalRequest(req, res)) return;

        const fullPath = resolvePublicFile(__dirname, req.url);
        if (!fullPath || !["GET", "HEAD"].includes(req.method)) {
          res.writeHead(404);
          res.end("Not found");
          return;
        }
        const ext = path.extname(fullPath).toLowerCase();
        const contentType = mimeTypes[ext] || "application/octet-stream";

        fs.readFile(fullPath)
          .then(data => {
            res.writeHead(200, { "Content-Type": contentType });
            res.end(req.method === "HEAD" ? undefined : data);
          })
          .catch(() => {
            // For SPA routing, serve index.html for non-file routes
            fs.readFile(path.join(__dirname, "index.html"))
              .then(data => {
                res.writeHead(200, { "Content-Type": "text/html" });
                res.end(data);
              })
              .catch(() => {
                res.writeHead(404);
                res.end("Not found");
              });
          });
      };

      const { owned, servers, errorCode } = await holdAppPort(() =>
        http.createServer(serveLocalRequest)
      );
      localServers = servers;
      if (owned) console.log("Local server running at http://localhost:46859");
      const portHolder = errorCode === "EADDRINUSE" ? await describePortHolder() : null;
      if (portHolder) console.error("Port 46859 is held by", portHolder);
      windowModule.setAppServerOwned(owned, errorCode, portHolder);
    } else {
      await ensureDevServerRunning();
    }

    // Correct API request signatures for users whose system clock is wrong
    require("./modules/core/auth-helper").startServerTimeSync(session.defaultSession);

    // Register critical IPC handlers first (needed for window to function)
    registerCriticalHandlers();

    // Keep the OS login item (auto-launch) settings in sync with saved settings
    settings.applyLoginItemSettings();

    // Create the main window
    const mainWindow = windowModule.createWindow();

    // Create system tray
    createTray();

    // Migrate the legacy onboarding flag now; the watcher that can rewrite it
    // starts after the window loads
    require("./modules/core/onboarding").hasCompletedOnboarding();

    // Defer non-critical initialization until after window loads
    mainWindow.webContents.once("did-finish-load", () => {
      // Register deferred handlers (steamcmd, ludusavi, translations, themes, etc.)
      registerDeferredHandlers();

      // Launching the watcher blocks the main thread for ~0.7s, so keep it off
      // the path to the first paint
      startAchievementWatcher();

      // Initialize Discord RPC after a short delay
      setTimeout(() => {
        discordRpc.initializeDiscordRPC();
      }, 500);

      // Only sends anything once the user opted in to the live count
      livePing.startLivePing();
    });

    // Handle pending protocol URLs and command line protocol URL (Windows/Linux)
    const pendingUrls = protocol.getPendingUrls();
    const protocolUrl = protocol.findProtocolUrlInArgs(process.argv);
    if (protocolUrl && !pendingUrls.includes(protocolUrl)) {
      pendingUrls.push(protocolUrl);
    }
    if (pendingUrls.length > 0) {
      windowModule.whenFirstPageLoads(mainWindow, () => {
        pendingUrls.forEach(url => protocol.handleProtocolUrl(url));
      });
    }

    // Force repaint after system resume or display wake to fix idle black screens
    const handleSystemResume = () => {
      const mainWindow = windowModule.getMainWindow();
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
        console.log("System resumed - forcing window repaint");
        mainWindow.webContents.invalidate();
      }
    };
    powerMonitor.on("resume", handleSystemResume);
    powerMonitor.on("unlock-screen", handleSystemResume);

    // macOS specific handling
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        windowModule.createWindow();
      } else {
        windowModule.showWindow();
      }
    });
  });

  // Quit when all windows are closed (except on macOS)
  app.on("window-all-closed", () => {
    // Don't quit - keep running in tray
    // Only quit if explicitly requested via tray menu or app.isQuitting flag
    if (app.isQuitting && !signalShuttingDown) {
      app.quit();
    }
  });

  // Before quit cleanup
  app.on("before-quit", () => {
    console.log("App is quitting...");

    // Close local server if running
    closeAppServers(localServers);
    localServers = [];

    // Notify renderer to set status to invisible
    const mainWindow = windowModule.getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("app-closing");
    }

    // Cleanup Discord RPC, tray, and achievement watcher
    discordRpc.destroyDiscordRPC();
    livePing.stopLivePing();
    if (tray && !tray.isDestroyed()) {
      tray.destroy();
    }
    tray = null;
    terminateWatcher();
    terminateDevServer();
  });

  // Will quit cleanup
  app.on("will-quit", e => {
    console.log("App will quit - final cleanup...");

    // Ensure watcher is terminated
    terminateWatcher();
    terminateDevServer();

    // Final check for any remaining achievement watcher processes
    // NOTE: Do NOT kill AscendaraDownloader.exe - downloads should continue in background
    if (process.platform === "win32") {
      const { exec } = require("child_process");
      exec(`taskkill /F /IM AscendaraAchievementWatcher.exe /T 2>nul`, () => {});
    }

    logger.closeLogger();
  });
}

// Global error handlers
process.on("uncaughtException", error => {
  console.error("Uncaught Exception:", error);
  if (!isDev) {
    launchCrashReporter("uncaughtException", error.message || "Unknown error");
  }
});

process.on("unhandledRejection", (reason, promise) => {
  console.error("Unhandled Rejection at:", promise, "reason:", reason);
  if (!isDev) {
    launchCrashReporter(
      "unhandledRejection",
      reason?.message || String(reason) || "Unknown rejection"
    );
  }
});

// Process exit handlers
process.on("exit", code => {
  console.log(`Process exiting with code: ${code}`);
  discordRpc.destroyDiscordRPC();
  terminateWatcher();
});

let signalShuttingDown = false;
function handleShutdownSignal(signal) {
  if (signalShuttingDown) {
    console.log(`Received second ${signal} during shutdown, exiting immediately`);
    app.exit(0);
    return;
  }
  signalShuttingDown = true;
  console.log(`Received ${signal}`);
  app.isQuitting = true;
  const runCleanup = fn => {
    try {
      fn();
    } catch (error) {
      console.error(`Error during ${signal} cleanup:`, error);
    }
  };
  runCleanup(() => {
    closeAppServers(localServers);
    localServers = [];
  });
  runCleanup(() => discordRpc.destroyDiscordRPC());
  runCleanup(() => livePing.stopLivePing());
  runCleanup(() => {
    if (tray && !tray.isDestroyed()) {
      tray.destroy();
    }
    tray = null;
  });
  runCleanup(() => terminateWatcher());
  runCleanup(() => terminateDevServer());
  // Destroy open windows immediately so Chromium does not wait on dying
  // renderer/GPU processes while systemd or an AppImage FUSE mount tears down.
  runCleanup(() => {
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) {
        win.destroy();
      }
    });
  });
  app.quit();
}

process.on("SIGINT", () => handleShutdownSignal("SIGINT"));

process.on("SIGTERM", () => handleShutdownSignal("SIGTERM"));

// Index covers load through their own scheme; it must be declared before ready
require("electron").protocol.registerSchemesAsPrivileged([
  {
    scheme: "ascendara-cover",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

// Start the application
initializeApp();
