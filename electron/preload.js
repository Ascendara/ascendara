//=============================================================================
// Ascendara Preload Script
//=============================================================================
// This script acts as a secure bridge between Electron's main and renderer processes.
// It exposes specific main process functionality to the renderer process through
// contextBridge, ensuring safe IPC (Inter-Process Communication).
//
// Note: This file is crucial for security as it controls what main process
// functionality is available to the frontend.
//
// Learn more about Developing Ascendara at https://ascendara.app/docs/developer/overview
//=============================================================================

const { contextBridge, ipcRenderer, webUtils } = require("electron");
const { createPreloadIpcTransport } = require("./modules/app/preload-bridge");

// Keep listener wrappers private so the page never receives Electron event objects.
const preloadIpc = createPreloadIpcTransport(ipcRenderer);

//=============================================================================
// MAIN ELECTRON API
//=============================================================================
contextBridge.exposeInMainWorld("electron", {
  plugins: {
    list: () => ipcRenderer.invoke("plugins-list"),
    registry: force => ipcRenderer.invoke("plugins-registry", force),
    setRegistrySource: source =>
      ipcRenderer.invoke("plugins-set-registry-source", source),
    install: id => ipcRenderer.invoke("plugins-install", id),
    pickFolder: () => ipcRenderer.invoke("plugins-pick-folder"),
    installFolder: token => ipcRenderer.invoke("plugins-install-folder", token),
    uninstall: id => ipcRenderer.invoke("plugins-uninstall", id),
    setEnabled: (id, enabled) => ipcRenderer.invoke("plugins-set-enabled", id, enabled),
    sources: () => ipcRenderer.invoke("plugins-sources"),
    call: (id, method, ...args) =>
      ipcRenderer.invoke("plugins-call", id, method, ...args),
    changed: () => ipcRenderer.invoke("plugins-changed"),
    openFolder: () => ipcRenderer.invoke("plugins-open-folder"),
    onEvent: callback => preloadIpc.subscribe("plugins-event", callback),
    onReload: callback => preloadIpc.subscribe("plugins-reload", callback),
  },
  retro: {
    getState: () => ipcRenderer.invoke("retro-state"),
    pick: kind => ipcRenderer.invoke("retro-pick", kind),
    saveProfile: (id, profile) => ipcRenderer.invoke("retro-save-profile", id, profile),
    scan: ids => ipcRenderer.invoke("retro-scan", ids),
    detect: roots => ipcRenderer.invoke("retro-detect", roots),
    identifyEmulator: executable =>
      ipcRenderer.invoke("retro-identify-emulator", executable),
    search: (id, query) => ipcRenderer.invoke("retro-search", id, query),
    updateGame: (id, data) => ipcRenderer.invoke("retro-update-game", id, data),
    setCover: (id, file) => ipcRenderer.invoke("retro-cover", id, file),
    remove: id => ipcRenderer.invoke("retro-remove", id),
    reveal: id => ipcRenderer.invoke("retro-reveal", id),
    website: (id, emulatorId) => ipcRenderer.invoke("retro-website", id, emulatorId),
    launch: (id, disc) => ipcRenderer.invoke("retro-launch", id, disc),
    backup: (id, cloud) => ipcRenderer.invoke("retro-backup", id, cloud),
    restore: (id, data) => ipcRenderer.invoke("retro-restore", id, data),
    recoveryFolder: () => ipcRenderer.invoke("retro-recovery-folder"),
    cards: id => ipcRenderer.invoke("retro-cards", id),
    cardAction: (id, original, name, duplicate) =>
      ipcRenderer.invoke("retro-card-action", id, original, name, duplicate),
    onChanged: callback => preloadIpc.subscribe("retro-changed", callback),
  },
  //===========================================================================
  // IPC RENDERER (Legacy low-level access)
  //===========================================================================
  // Older renderer code still uses this object, so keep it while those callers migrate.
  ipcRenderer: preloadIpc.legacy,

  //===========================================================================
  // WINDOW MANAGEMENT
  //===========================================================================
  minimizeWindow: () => ipcRenderer.invoke("minimize-window"),
  maximizeWindow: () => ipcRenderer.invoke("maximize-window"),
  closeWindow: forceQuit => ipcRenderer.invoke("close-window", forceQuit),
  shutdownSystem: () => ipcRenderer.invoke("shutdown-system"),
  toggleFullscreen: () => ipcRenderer.invoke("toggle-fullscreen"),
  isWindowMaximized: () => ipcRenderer.invoke("is-window-maximized"),
  getFullscreenState: () => ipcRenderer.invoke("get-fullscreen-state"),
  setFullscreen: value => ipcRenderer.invoke("set-fullscreen", value),
  clearCache: () => ipcRenderer.invoke("clear-cache"),
  openDevTools: () => ipcRenderer.invoke("open-devtools"),
  isDevToolsAllowed: () => ipcRenderer.invoke("is-devtools-allowed"),
  reload: () => ipcRenderer.invoke("reload"),
  onWindowStateChange: callback =>
    preloadIpc.subscribe("window-state-changed", callback, {
      selectArgs: args => [args[0]],
    }),
  onAppClose: callback =>
    preloadIpc.subscribe("app-closing", callback, {
      selectArgs: () => [],
    }),
  onAppHidden: callback =>
    preloadIpc.subscribe("app-hidden", callback, {
      selectArgs: () => [],
    }),
  onAppShown: callback =>
    preloadIpc.subscribe("app-shown", callback, {
      selectArgs: () => [],
    }),

  //===========================================================================
  // SETTINGS & CONFIGURATION
  //===========================================================================
  // VODKA (Xbox Series compatibility layer)
  vodkaGetStatus: () => ipcRenderer.invoke("vodka-get-status"),
  vodkaSetup: options => ipcRenderer.invoke("vodka-setup", options),
  vodkaRepairRuntimes: () => ipcRenderer.invoke("vodka-repair-runtimes"),
  vodkaSetConsole: value => ipcRenderer.invoke("vodka-set-console", value),
  vodkaSetAutoUpdate: enabled => ipcRenderer.invoke("vodka-set-auto-update", enabled),
  vodkaUninstall: () => ipcRenderer.invoke("vodka-uninstall"),
  vodkaOpenLauncher: () => ipcRenderer.invoke("vodka-open-launcher"),
  vodkaOpenFolder: () => ipcRenderer.invoke("vodka-open-folder"),
  onVodkaSetupProgress: callback =>
    preloadIpc.subscribe("vodka-setup-progress", callback, {
      selectArgs: args => [args[0]],
    }),

  // macOS/Highball
  highballGetStatus: () => ipcRenderer.invoke("highball-get-status"),
  highballSetup: options => ipcRenderer.invoke("highball-setup", options),
  highballAcceptD3DMetal: () => ipcRenderer.invoke("highball-accept-d3dmetal"),
  highballGetD3DMetalLicense: () => ipcRenderer.invoke("highball-get-d3dmetal-license"),
  highballResetBottle: (gameName, options) =>
    ipcRenderer.invoke("highball-reset-bottle", gameName, options),
  highballOpenBottle: gameName => ipcRenderer.invoke("highball-open-bottle", gameName),
  highballDbLookup: (query, options) =>
    ipcRenderer.invoke("highball-db-lookup", query, options),
  onHighballSetupProgress: callback =>
    preloadIpc.subscribe("highball-setup-progress", callback, {
      selectArgs: args => [args[0]],
    }),
  getMacCompatOverrides: (game, isCustom) =>
    ipcRenderer.invoke("get-mac-compat-overrides", game, isCustom),
  setMacCompatOverride: (game, key, value, isCustom) =>
    ipcRenderer.invoke("set-mac-compat-override", game, key, value, isCustom),

  // Linux/Proton
  getRunners: () => ipcRenderer.invoke("get-runners"),
  detectProton: () => ipcRenderer.invoke("detect-proton"),
  downloadProtonGE: () => ipcRenderer.invoke("download-proton-ge"),
  deleteGamePrefix: gameName => ipcRenderer.invoke("delete-game-prefix", gameName),
  getPrefixSize: gameName => ipcRenderer.invoke("get-prefix-size", gameName),
  resolveRunner: override => ipcRenderer.invoke("resolve-runner", override),
  openPrefixFolder: gameName => ipcRenderer.invoke("open-prefix-folder", gameName),
  getProtonGEInfo: () => ipcRenderer.invoke("get-proton-ge-info"),
  selectCustomRunner: () => ipcRenderer.invoke("select-custom-runner"),
  checkProtonGEUpdate: () => ipcRenderer.invoke("check-proton-ge-update"),
  cleanupOldProtonGE: keepVersion =>
    ipcRenderer.invoke("cleanup-old-proton-ge", keepVersion),

  downloadProtonCachyOS: () => ipcRenderer.invoke("download-proton-cachyos"),
  getProtonCachyOSInfo: () => ipcRenderer.invoke("get-proton-cachyos-info"),
  checkProtonCachyOSUpdate: () => ipcRenderer.invoke("check-proton-cachyos-update"),
  cleanupOldProtonCachyOS: keepVersion =>
    ipcRenderer.invoke("cleanup-old-proton-cachyos", keepVersion),

  getSettings: () => ipcRenderer.invoke("get-settings"),
  saveSettings: (options, directory) =>
    ipcRenderer.invoke("save-settings", options, directory),
  updateSetting: (key, value) => ipcRenderer.invoke("update-setting", key, value),
  updateNestedSetting: (key, field, value) =>
    ipcRenderer.invoke("update-nested-setting", key, field, value),
  getDefaultLocalIndexPath: () => ipcRenderer.invoke("get-default-local-index-path"),
  getDownloadDirectory: () => ipcRenderer.invoke("get-download-directory"),
  getSteamApiKey: () => ipcRenderer.invoke("get-steam-api-key"),
  onSettingsChanged: callback =>
    preloadIpc.subscribe("settings-updated", callback, {
      // Keep the old (event, data) callback shape without exposing the Electron event.
      includeEventPlaceholder: true,
    }),

  // UMU Launcher
  isUmuInstalled: () => ipcRenderer.invoke("is-umu-installed"),
  downloadUmuLauncher: () => ipcRenderer.invoke("download-umu-launcher"),
  downloadUmuProton: () => ipcRenderer.invoke("download-umu-proton"),
  getUmuProtonInfo: () => ipcRenderer.invoke("get-umu-proton-info"),
  checkUmuProtonUpdate: () => ipcRenderer.invoke("check-umu-proton-update"),
  cleanupOldUmuProton: keepVersion =>
    ipcRenderer.invoke("cleanup-old-umu-proton", keepVersion),

  // UMU Database
  umuRefreshDatabase: () => ipcRenderer.invoke("umu-refresh-database"),
  umuFindId: gameName => ipcRenderer.invoke("umu-find-id", gameName),
  umuGetGameId: gameName => ipcRenderer.invoke("umu-get-game-id", gameName),
  umuSetGameId: (gameName, umuId) =>
    ipcRenderer.invoke("umu-set-game-id", gameName, umuId),
  umuAutoDetect: gameName => ipcRenderer.invoke("umu-auto-detect", gameName),

  // Online-Fix
  onlinefixDetect: (game, isCustom) =>
    ipcRenderer.invoke("onlinefix-detect", game, isCustom),
  onlinefixGet: (game, isCustom) => ipcRenderer.invoke("onlinefix-get", game, isCustom),
  onlinefixSet: (game, isCustom, onlineFix) =>
    ipcRenderer.invoke("onlinefix-set", game, isCustom, onlineFix),

  // Crack/Emulator Settings
  getLocalCrackUsername: () => ipcRenderer.invoke("get-local-crack-username"),
  getLocalCrackDirectory: () => ipcRenderer.invoke("get-local-crack-directory"),
  setLocalCrackUsername: username =>
    ipcRenderer.invoke("set-local-crack-username", username),
  setLocalCrackDirectory: directory =>
    ipcRenderer.invoke("set-local-crack-directory", directory),

  // Timestamp/State Management
  createTimestamp: () => ipcRenderer.invoke("create-timestamp"),
  setTimestampValue: (key, value) =>
    ipcRenderer.invoke("set-timestamp-value", key, value),
  getTimestampValue: key => ipcRenderer.invoke("get-timestamp-value", key),
  timestampTime: () => ipcRenderer.invoke("timestamp-time"),

  // External Source JSON (user-provided bucket JSON stored in <localIndex>/external-sources)
  getExternalSourcesDirectory: () => ipcRenderer.invoke("get-external-sources-directory"),
  privateSources: {
    list: () => ipcRenderer.invoke("private-sources-list"),
    check: () => ipcRenderer.invoke("private-sources-check"),
    save: input => ipcRenderer.invoke("private-source-save", input),
    refresh: id => ipcRenderer.invoke("private-source-refresh", id),
    remove: id => ipcRenderer.invoke("private-source-remove", id),
    catalog: id => ipcRenderer.invoke("private-source-catalog", id),
    artwork: (id, game, kind) =>
      ipcRenderer.invoke("private-source-artwork", id, game, kind),
    search: title => ipcRenderer.invoke("private-source-search", title),
    match: (id, game, override) =>
      ipcRenderer.invoke("private-source-match", id, game, override),
    uploadArt: (id, game) => ipcRenderer.invoke("private-source-upload-art", id, game),
    folder: () => ipcRenderer.invoke("private-source-folder"),
    download: (id, game, directory = 0) =>
      ipcRenderer.invoke("private-source-download", id, game, directory),
    openPackage: game => ipcRenderer.invoke("private-source-open-package", game),
    importGame: (game, labels) =>
      ipcRenderer.invoke("private-source-import-game", game, labels),
    export: (id, labels) => ipcRenderer.invoke("private-source-export", id, labels),
  },
  torznab: {
    search: query => ipcRenderer.invoke("torznab-search", query),
    resolve: result => ipcRenderer.invoke("torznab-resolve", result),
    test: () => ipcRenderer.invoke("torznab-test"),
  },
  usenet: {
    test: () => ipcRenderer.invoke("usenet-test"),
    start: options => ipcRenderer.invoke("usenet-start", options),
  },
  qbittorrent: {
    test: () => ipcRenderer.invoke("qbittorrent-test"),
  },
  setExternalSourceJson: (sourceId, data) =>
    ipcRenderer.invoke("set-external-source-json", sourceId, data),
  getExternalSourceJson: sourceId =>
    ipcRenderer.invoke("get-external-source-json", sourceId),
  removeExternalSourceJson: sourceId =>
    ipcRenderer.invoke("remove-external-source-json", sourceId),

  // Custom Lists (user-imported JSON sources stored in Documents/Ascendara/CustomLists)
  getCustomListsDirectory: () => ipcRenderer.invoke("get-custom-lists-directory"),
  setCustomListData: (listId, data) =>
    ipcRenderer.invoke("set-custom-list-data", listId, data),
  getCustomListData: listId => ipcRenderer.invoke("get-custom-list-data", listId),
  getCustomListFilePath: listId =>
    ipcRenderer.invoke("get-custom-list-file-path", listId),
  removeCustomListData: listId => ipcRenderer.invoke("remove-custom-list-data", listId),
  openCustomListFile: listId => ipcRenderer.invoke("open-custom-list-file", listId),
  showCustomListInFolder: listId =>
    ipcRenderer.invoke("show-custom-list-in-folder", listId),

  //===========================================================================
  // WELCOME FLOW & APP STATE
  //===========================================================================
  isNew: () => ipcRenderer.invoke("is-new"),
  isV7: () => ipcRenderer.invoke("is-v7"),
  setV7: () => ipcRenderer.invoke("set-v7"),
  checkV7Welcome: () => ipcRenderer.invoke("check-v7-welcome"),
  hasLaunched: () => ipcRenderer.invoke("has-launched"),
  hasAdmin: () => ipcRenderer.invoke("has-admin"),
  updateLaunchCount: () => ipcRenderer.invoke("update-launch-count"),
  getLaunchCount: () => ipcRenderer.invoke("get-launch-count"),
  replay: {
    getState: year => ipcRenderer.invoke("replay-get-state", year),
    recordSnapshot: snapshot => ipcRenderer.invoke("replay-record-snapshot", snapshot),
    setPrompt: (year, status, until) =>
      ipcRenderer.invoke("replay-set-prompt", year, status, until),
    open: payload => ipcRenderer.invoke("replay-open", payload),
    update: patch => ipcRenderer.invoke("replay-update", patch),
  },
  onWelcomeComplete: callback =>
    preloadIpc.subscribe("welcome-complete", callback, {
      selectArgs: () => [],
    }),
  triggerWelcomeComplete: () => ipcRenderer.invoke("welcome-complete"),

  //===========================================================================
  // HARDWARE ID (for trial verification)
  //===========================================================================
  getHardwareId: () => ipcRenderer.invoke("get-hardware-id"),

  //===========================================================================
  // DISCORD RPC
  //===========================================================================
  toggleDiscordRPC: enabled => ipcRenderer.invoke("toggle-discord-rpc", enabled),

  //===========================================================================
  // Steam API (bypasses CORS)
  //===========================================================================
  steamRequest: url => ipcRenderer.invoke("steam-request", { url }),
  khinsiderRequest: path => ipcRenderer.invoke("khinsider-request", path),
  cheapsharkRequest: (path, params) =>
    ipcRenderer.invoke("cheapshark-request", { path, params }),

  switchRPC: state => ipcRenderer.invoke("switch-rpc", state),

  //===========================================================================
  // LANGUAGE & TRANSLATIONS
  //===========================================================================
  downloadLanguage: langCode => ipcRenderer.invoke("download-language", langCode),
  saveLanguageFile: (langCode, content) =>
    ipcRenderer.invoke("save-language-file", langCode, content),
  getLanguageFile: langCode => ipcRenderer.invoke("get-language-file", langCode),
  startTranslation: langCode => ipcRenderer.invoke("start-translation", langCode),
  cancelTranslation: () => ipcRenderer.invoke("cancel-translation"),
  getTranslationProgress: () => ipcRenderer.invoke("get-translation-progress"),
  getDownloadedLanguages: () => ipcRenderer.invoke("get-downloaded-languages"),
  languageFileExists: filename => ipcRenderer.invoke("language-file-exists", filename),
  onTranslationProgress: callback =>
    preloadIpc.subscribe("translation-progress", callback, {
      selectArgs: args => [args[0]],
    }),

  //===========================================================================
  // LOCAL INDEX REFRESH
  //===========================================================================
  getLocalRefreshProgress: outputPath =>
    ipcRenderer.invoke("get-local-refresh-progress", outputPath),
  downloadSharedIndex: outputPath =>
    ipcRenderer.invoke("download-shared-index", outputPath),
  getLocalIndexHealth: () => ipcRenderer.invoke("get-local-index-health"),
  repairLocalIndex: () => ipcRenderer.invoke("repair-local-index"),
  syncCommunityIndex: () => ipcRenderer.invoke("sync-community-index"),
  getIndexCover: imgID => ipcRenderer.invoke("get-index-cover", imgID),
  getIndexStatus: () => ipcRenderer.invoke("get-index-status"),
  startIndexRelay: () => ipcRenderer.invoke("start-index-relay"),
  getPublicIndexDownloadStatus: () =>
    ipcRenderer.invoke("get-public-index-download-status"),
  onPublicIndexDownloadStarted: callback =>
    preloadIpc.subscribe("public-index-download-started", callback, {
      selectArgs: () => [],
    }),
  onPublicIndexDownloadComplete: callback =>
    preloadIpc.subscribe("public-index-download-complete", callback, {
      selectArgs: () => [],
    }),
  onPublicIndexDownloadError: callback =>
    preloadIpc.subscribe("public-index-download-error", callback, {
      selectArgs: args => [args[0]],
    }),
  onPublicIndexDownloadProgress: callback =>
    preloadIpc.subscribe("public-index-download-progress", callback, {
      selectArgs: args => [args[0]],
    }),
  offPublicIndexDownloadStarted: () =>
    preloadIpc.removeAllListeners("public-index-download-started"),
  offPublicIndexDownloadComplete: () =>
    preloadIpc.removeAllListeners("public-index-download-complete"),
  offPublicIndexDownloadError: () =>
    preloadIpc.removeAllListeners("public-index-download-error"),
  offPublicIndexDownloadProgress: () =>
    preloadIpc.removeAllListeners("public-index-download-progress"),

  //===========================================================================
  // GAME MANAGEMENT
  //===========================================================================
  getGames: () => ipcRenderer.invoke("get-games"),
  getCustomGames: () => ipcRenderer.invoke("get-custom-games"),
  getLibraryExportInfo: () => ipcRenderer.invoke("get-library-export-info"),
  exportLibrary: options => ipcRenderer.invoke("export-library", options),
  inspectLibraryBackup: () => ipcRenderer.invoke("inspect-library-backup"),
  importLibrary: (token, categories) =>
    ipcRenderer.invoke("import-library", token, categories),
  getInstalledGames: () => ipcRenderer.invoke("get-installed-games"),
  getInstalledGamesSize: () => ipcRenderer.invoke("get-installed-games-size"),
  addGame: (game, online, dlc, version, executable, imageUrl) =>
    ipcRenderer.invoke(
      "save-custom-game",
      game,
      online,
      dlc,
      version,
      executable,
      imageUrl
    ),
  removeCustomGame: (game, installation) =>
    ipcRenderer.invoke("remove-game", game, installation),
  renameCustomGame: (game, newName, installation) =>
    ipcRenderer.invoke("rename-custom-game", game, newName, installation),
  deleteGame: (game, installation, options) =>
    ipcRenderer.invoke("delete-game", game, installation, options),
  saveDeletedGameData: (game, installation) =>
    ipcRenderer.invoke("save-deleted-game-data", game, installation),
  restoreDeletedGameData: game => ipcRenderer.invoke("restore-deleted-game-data", game),
  discardDeletedGameData: game => ipcRenderer.invoke("discard-deleted-game-data", game),
  deleteGameDirectory: game => ipcRenderer.invoke("delete-game-directory", game),
  getGameMoveTargets: (game, installation) =>
    ipcRenderer.invoke("get-game-move-targets", game, installation),
  moveGame: (game, installation, targetDirectory) =>
    ipcRenderer.invoke("move-game", game, installation, targetDirectory),
  cancelGameMove: (game, installation) =>
    ipcRenderer.invoke("cancel-game-move", game, installation),
  onGameMoveProgress: callback =>
    preloadIpc.subscribe("game-move-progress", callback, {
      selectArgs: args => [args[0]],
    }),
  checkGameDirectoryConflict: (game, additionalDirIndex) =>
    ipcRenderer.invoke("check-game-directory-conflict", game, additionalDirIndex),
  renameExistingGameDirectory: (game, additionalDirIndex) =>
    ipcRenderer.invoke("rename-existing-game-directory", game, additionalDirIndex),
  verifyGame: (game, libraryDirectory) =>
    ipcRenderer.invoke("verify-game", game, libraryDirectory),
  keepUnverifiedGame: (game, libraryDirectory) =>
    ipcRenderer.invoke("keep-unverified-game", game, libraryDirectory),
  repairGameDlls: (game, libraryDirectory) =>
    ipcRenderer.invoke("repair-game-dlls", game, libraryDirectory),
  safekeepConfigure: options => ipcRenderer.invoke("safekeep-configure", options),
  safekeepStatus: () => ipcRenderer.invoke("safekeep-status"),
  getLauncherImportState: () => ipcRenderer.invoke("get-launcher-import-state"),
  storeAccounts: {
    state: () => ipcRenderer.invoke("store-accounts-state"),
    connect: store => ipcRenderer.invoke("store-accounts-connect", store),
    refresh: store => ipcRenderer.invoke("store-accounts-refresh", store),
    disconnect: store => ipcRenderer.invoke("store-accounts-disconnect", store),
    cancel: store => ipcRenderer.invoke("store-accounts-cancel", store),
    openGame: (store, id, intent) =>
      ipcRenderer.invoke("store-accounts-open-game", store, id, intent),
    gameDetails: (store, id) => ipcRenderer.invoke("store-game-details", store, id),
    installedGames: () => ipcRenderer.invoke("store-games-installed"),
    setPlayTimeAdjustment: (store, id, seconds) =>
      ipcRenderer.invoke("store-game-set-playtime-adjustment", store, id, seconds),
    openDirectory: (store, id) =>
      ipcRenderer.invoke("store-game-open-directory", store, id),
    artwork: (store, id) => ipcRenderer.invoke("store-game-artwork", store, id),
    setCover: (store, id, image) =>
      ipcRenderer.invoke("store-game-set-cover", store, id, image),
    onGameLaunched: callback => preloadIpc.subscribe("store-game-launched", callback),
    onGameClosed: callback => preloadIpc.subscribe("store-game-closed", callback),
  },
  startLauncherImport: launchers =>
    ipcRenderer.invoke("start-launcher-import", launchers),
  cancelLauncherImport: () => ipcRenderer.invoke("cancel-launcher-import"),
  onLauncherImportProgress: callback =>
    preloadIpc.subscribe("launcher-import-progress", callback),
  detectHydraData: () => ipcRenderer.invoke("hydra-import-detect"),
  importHydraGames: () => ipcRenderer.invoke("hydra-import-games"),
  detectPlayniteData: () => ipcRenderer.invoke("playnite-import-detect"),
  importPlaynite: choices => ipcRenderer.invoke("playnite-import", choices),

  // Game Cover/Image
  updateGameCover: (gameName, imgID, imageData) =>
    ipcRenderer.invoke("update-game-cover", gameName, imgID, imageData),
  getGameImage: (game, type) => ipcRenderer.invoke("get-game-image", game, type),
  onGameAssetsUpdated: callback => preloadIpc.subscribe("game-assets-updated", callback),
  onCoverImageUpdated: callback =>
    preloadIpc.subscribe("cover-image-updated", callback, {
      includeEventPlaceholder: true,
      selectArgs: args => [args[0]],
    }),
  ensureGameAssets: gameName => ipcRenderer.invoke("ensure-game-assets", gameName),
  repairGameImage: game => ipcRenderer.invoke("repair-game-image", game),
  getLocalImageUrl: imagePath => ipcRenderer.invoke("get-local-image-url", imagePath),
  saveGameAsset: (gameName, filename, dataUrl) =>
    ipcRenderer.invoke("save-game-asset", gameName, filename, dataUrl),
  saveSteamCover: (gameName, appId, force) =>
    ipcRenderer.invoke("save-steam-cover", gameName, appId, force),

  // Game Rating & Backups
  gameRated: (game, isCustom) => ipcRenderer.invoke("game-rated", game, isCustom),
  enableGameAutoBackups: (game, isCustom) =>
    ipcRenderer.invoke("enable-game-auto-backups", game, isCustom),
  disableGameAutoBackups: (game, isCustom) =>
    ipcRenderer.invoke("disable-game-auto-backups", game, isCustom),
  isGameAutoBackupsEnabled: (game, isCustom) =>
    ipcRenderer.invoke("is-game-auto-backups-enabled", game, isCustom),
  ludusavi: (action, game, backupName, options) =>
    ipcRenderer.invoke("ludusavi", action, game, backupName, options),
  listBackupFiles: dirPath => ipcRenderer.invoke("listBackupFiles", dirPath),
  readBackupFile: filePath => ipcRenderer.invoke("readBackupFile", filePath),
  getTempPath: () => ipcRenderer.invoke("getTempPath"),
  writeFile: (filePath, buffer) => ipcRenderer.invoke("writeFile", filePath, buffer),
  deleteFile: filePath => ipcRenderer.invoke("deleteFile", filePath),

  // Game Shortcuts & Executables
  createGameShortcut: game => ipcRenderer.invoke("create-game-shortcut", game),
  steamShortcutsSupported: () => ipcRenderer.invoke("steam-shortcuts-supported"),
  getGamesInSteam: games => ipcRenderer.invoke("get-games-in-steam", games),
  addGamesToSteam: (games, options) =>
    ipcRenderer.invoke("add-games-to-steam", games, options),
  createStartMenuShortcut: game => ipcRenderer.invoke("create-start-menu-shortcut", game),
  modifyGameExecutable: (game, executable) =>
    ipcRenderer.invoke("modify-game-executable", game, executable),
  getGameExecutables: (game, isCustom) =>
    ipcRenderer.invoke("get-game-executables", game, isCustom),
  setGameExecutables: (game, executables, isCustom) =>
    ipcRenderer.invoke("set-game-executables", game, executables, isCustom),
  saveLaunchCommands: (game, launchCommands, isCustom) =>
    ipcRenderer.invoke("save-launch-commands", game, launchCommands, isCustom),
  getLaunchCommands: (game, isCustom) =>
    ipcRenderer.invoke("get-launch-commands", game, isCustom),
  readGameEntry: (game, isCustom) =>
    ipcRenderer.invoke("read-game-entry", game, isCustom),
  writeGameEntry: (game, updatedData, isCustom) =>
    ipcRenderer.invoke("write-game-entry", game, updatedData, isCustom),
  setPlayTimeAdjustment: (game, seconds, isCustom) =>
    ipcRenderer.invoke("set-play-time-adjustment", game, seconds, isCustom),
  readGameAchievements: (game, isCustom) =>
    ipcRenderer.invoke("read-game-achievements", game, isCustom),
  getAchievementsLeaderboard: (games, options) =>
    ipcRenderer.invoke("get-achievements-leaderboard", games, options),
  getAchievementStamps: games => ipcRenderer.invoke("get-achievement-stamps", games),
  mergeGameAchievements: (gameName, isCustom, unlocks) =>
    ipcRenderer.invoke("merge-game-achievements", gameName, isCustom, unlocks),
  restoreCloudGameData: (gameName, cloudData) =>
    ipcRenderer.invoke("restore-cloud-game-data", gameName, cloudData),

  //===========================================================================
  // GAME EXECUTION
  //===========================================================================
  playGame: (
    game,
    isCustom,
    backupOnClose,
    launchWithAdmin,
    specificExecutable,
    launchWithTrainer,
    installation
  ) =>
    ipcRenderer.invoke(
      "play-game",
      game,
      isCustom,
      backupOnClose,
      launchWithAdmin,
      specificExecutable,
      launchWithTrainer,
      installation
    ),
  checkTrainerExists: (gameName, isCustom) =>
    ipcRenderer.invoke("check-trainer-exists", gameName, isCustom),
  getRunningGameSessions: () => ipcRenderer.invoke("get-running-game-sessions"),
  stopGame: (game, sessionId, options) =>
    ipcRenderer.invoke("stop-game", game, sessionId, options),
  isGameRunning: game => ipcRenderer.invoke("is-game-running", game),
  startSteam: () => ipcRenderer.invoke("start-steam"),
  isSteamRunning: () => ipcRenderer.invoke("is-steam-running"),
  onGameLaunchSuccess: callback =>
    preloadIpc.subscribe("game-launch-success", callback, {
      includeEventPlaceholder: true,
      selectArgs: args => [args[0]],
    }),
  onGameLaunchError: callback =>
    preloadIpc.subscribe("game-launch-error", callback, {
      includeEventPlaceholder: true,
      selectArgs: args => [args[0]],
    }),
  onSteamNotRunningWarning: callback =>
    preloadIpc.subscribe("steam-not-running-warning", callback, {
      includeEventPlaceholder: true,
      selectArgs: args => [args[0]],
    }),
  onGameDllMissing: callback =>
    preloadIpc.subscribe("game-dll-missing", callback, {
      includeEventPlaceholder: true,
      selectArgs: args => [args[0]],
    }),
  onGameClosed: callback =>
    preloadIpc.subscribe("game-closed", callback, {
      includeEventPlaceholder: true,
      selectArgs: args => [args[0]],
    }),

  //===========================================================================
  // PROTOCOL & DEEP LINKS
  //===========================================================================
  getPendingGameUrls: () => ipcRenderer.invoke("get-pending-game-urls"),
  getPendingPlayGames: () => ipcRenderer.invoke("get-pending-play-games"),
  acknowledgePlayGame: game => ipcRenderer.invoke("acknowledge-play-game", game),
  acknowledgeGameUrl: gameID => ipcRenderer.invoke("acknowledge-game-url", gameID),
  getPendingBrowserDownloads: () => ipcRenderer.invoke("get-pending-browser-downloads"),
  acknowledgeBrowserDownload: url =>
    ipcRenderer.invoke("acknowledge-browser-download", url),
  onProtocolGameUrl: callback =>
    preloadIpc.subscribe("protocol-game-url", callback, {
      includeEventPlaceholder: true,
      selectArgs: args => [args[0]],
    }),
  onProtocolPlayGame: callback =>
    preloadIpc.subscribe("protocol-play-game", callback, {
      includeEventPlaceholder: true,
      selectArgs: args => [args[0]],
    }),
  onProtocolDownloadUrl: callback =>
    preloadIpc.subscribe("protocol-download-url", callback, {
      includeEventPlaceholder: true,
      selectArgs: args => [args[0]],
    }),
  onInterceptedDownloadUrl: callback =>
    preloadIpc.subscribe("intercepted-download-url", callback, {
      includeEventPlaceholder: true,
      selectArgs: args => [args[0]],
    }),

  //===========================================================================
  // DOWNLOADS
  //===========================================================================
  getDownloadStalls: () => ipcRenderer.invoke("get-download-stalls"),
  onDownloadStall: callback =>
    preloadIpc.subscribe("download-stall", callback, {
      selectArgs: args => [args[0]],
    }),
  downloadFile: (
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
  ) =>
    ipcRenderer.invoke(
      "download-file",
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
      browserDirect,
      browserAssetGameId,
      browserAssetLogoId
    ),
  stopDownload: (game, deleteContents, isKill) =>
    ipcRenderer.invoke("stop-download", game, deleteContents, isKill),
  runElevatedInstaller: installerPath =>
    ipcRenderer.invoke("run-elevated-installer", installerPath),
  completeManualInstall: game => ipcRenderer.invoke("complete-manual-install", game),
  resumeDownload: game => ipcRenderer.invoke("resume-download", game),
  refreshDownloadLink: game => ipcRenderer.invoke("refresh-download-link", game),
  retryDownload: (link, game, online, dlc, version) =>
    ipcRenderer.invoke("retry-download", link, game, online, dlc, version),
  checkRetryExtract: game => ipcRenderer.invoke("check-retry-extract", game),
  retryExtract: game => ipcRenderer.invoke("retry-extract", game),
  extractionRecoveryAction: (game, requestId, action) =>
    ipcRenderer.invoke("extraction-recovery-action", game, requestId, action),
  downloadItem: url => ipcRenderer.invoke("download-item", url),
  downloadSoundtrack: (track, game) =>
    ipcRenderer.invoke("download-soundtrack", track, game),
  downloadTrainerToGame: (downloadUrl, gameName, isCustom) =>
    ipcRenderer.invoke("download-trainer-to-game", downloadUrl, gameName, isCustom),
  downloadNexusMod: options => ipcRenderer.invoke("download-nexus-mod", options),
  onNexusModDownloadProgress: callback =>
    preloadIpc.subscribe("nexus-mod-download-progress", callback, {
      selectArgs: args => [args[0]],
    }),
  isDownloaderRunning: () => ipcRenderer.invoke("is-downloader-running"),
  getRunningDownloads: () => ipcRenderer.invoke("get-running-downloads"),
  getDownloadHistory: () => ipcRenderer.invoke("get-download-history"),
  getDownloads: () => ipcRenderer.invoke("get-downloads"),
  getDownloadLog: lines => ipcRenderer.invoke("get-download-log", lines),
  getNetworkInterfaces: () => ipcRenderer.invoke("get-network-interfaces"),
  getReportLogs: () => ipcRenderer.invoke("get-report-logs"),

  // Download Events
  onDownloadProgress: callback =>
    preloadIpc.subscribe("download-progress", callback, {
      selectArgs: args => [args[0]],
    }),
  onDownloadComplete: callback =>
    preloadIpc.subscribe("download-complete", callback, {
      selectArgs: args => [args[0]],
    }),
  onDownloadError: callback =>
    preloadIpc.subscribe("download-error", callback, {
      selectArgs: args => [args[0]],
    }),
  // Main-process events for the renderer's analytics service to send
  onAnalyticsEvent: callback =>
    preloadIpc.subscribe("analytics-event", callback, {
      selectArgs: args => [args[0]],
    }),

  //===========================================================================
  // FILE & DIRECTORY MANAGEMENT
  //===========================================================================
  openGameDirectory: (game, isCustom, installation) =>
    ipcRenderer.invoke("open-game-directory", game, isCustom, installation),
  openDirectoryDialog: () => ipcRenderer.invoke("open-directory-dialog"),
  openFileDialog: (exePath = null) => ipcRenderer.invoke("open-file-dialog", exePath),
  scanGameFolders: () => ipcRenderer.invoke("scan-game-folders"),
  searchAchievementFolders: appId =>
    ipcRenderer.invoke("search-achievement-folders", appId),
  openFolderPath: targetPath => ipcRenderer.invoke("open-folder-path", targetPath),
  // Resolves the absolute filesystem path for a File dragged into the app from the OS.
  getPathForFile: file => webUtils.getPathForFile(file),
  canCreateFiles: directory => ipcRenderer.invoke("can-create-files", directory),
  verifyDownloadDirectory: (directory, runId) =>
    ipcRenderer.invoke("verify-download-directory", directory, runId),
  onDownloadDirectoryVerifyProgress: callback =>
    preloadIpc.subscribe("download-directory-verify-progress", callback, {
      selectArgs: args => [args[0]],
    }),
  checkFileExists: filePath => ipcRenderer.invoke("check-file-exists", filePath),
  getDriveSpace: path => ipcRenderer.invoke("get-drive-space", path),
  getAssetPath: filename => ipcRenderer.invoke("get-asset-path", filename),
  getAudioAsset: filename => ipcRenderer.invoke("get-audio-asset", filename),
  onDirectorySizeStatus: callback =>
    preloadIpc.subscribe("directory-size-status", callback, {
      selectArgs: args => [args[0]],
    }),
  getCustomSavePaths: (gameName, isCustomGame) =>
    ipcRenderer.invoke("get-custom-save-paths", gameName, isCustomGame),
  setCustomSavePaths: (gameName, isCustomGame, paths) =>
    ipcRenderer.invoke("set-custom-save-paths", gameName, isCustomGame, paths),
  openFolderDialog: () => ipcRenderer.invoke("open-folder-dialog"),
  getDrives: () => ipcRenderer.invoke("get-drives"),
  listDirectory: dirPath => ipcRenderer.invoke("list-directory", dirPath),

  //===========================================================================
  // TOOLS & DEPENDENCIES
  //===========================================================================
  getInstalledTools: () => ipcRenderer.invoke("get-installed-tools"),
  installTool: tool => ipcRenderer.invoke("install-tool", tool),
  installDependencies: () => ipcRenderer.invoke("install-dependencies"),
  installPython: () => ipcRenderer.invoke("install-python"),
  installWine: () => ipcRenderer.invoke("install-wine"),
  isSteamCMDInstalled: () => ipcRenderer.invoke("is-steamcmd-installed"),
  installSteamCMD: () => ipcRenderer.invoke("install-steamcmd"),
  onInstallProgress: callback =>
    preloadIpc.subscribe("install-progress", callback, {
      selectArgs: args => [args[0]],
    }),
  checkGameDependencies: () => ipcRenderer.invoke("check-game-dependencies"),
  openReqPath: game => ipcRenderer.invoke("required-libraries", game),
  folderExclusion: boolean => ipcRenderer.invoke("folder-exclusion", boolean),
  isWatchdogRunning: () => ipcRenderer.invoke("is-watchdog-running"),
  onDependencyInstallationStatus: callback =>
    preloadIpc.subscribe("dependency-installation-status", callback, {
      includeEventPlaceholder: true,
      selectArgs: args => [args[0]],
    }),

  //===========================================================================
  // UPDATES
  //===========================================================================
  checkForUpdates: () => ipcRenderer.invoke("check-for-updates"),
  downloadUpdate: () => ipcRenderer.invoke("download-update"),
  updateAscendara: () => ipcRenderer.invoke("update-ascendara"),
  isUpdateDownloaded: () => ipcRenderer.invoke("is-update-downloaded"),
  isPortable: () => ipcRenderer.invoke("is-portable"),
  getAutomaticUpdateCapability: () =>
    ipcRenderer.invoke("get-automatic-update-capability"),
  isBrokenVersion: () => ipcRenderer.invoke("is-broken-version"),
  deleteInstaller: () => ipcRenderer.invoke("delete-installer"),
  uninstallAscendara: () => ipcRenderer.invoke("uninstall-ascendara"),
  switchBranch: branch => ipcRenderer.invoke("switch-branch", branch),
  getLiveUpdateOffer: () => ipcRenderer.invoke("get-live-update-offer"),
  repairAscendara: () => ipcRenderer.invoke("repair-ascendara"),
  getMissingAppFiles: () => ipcRenderer.invoke("get-missing-app-files"),
  onRepairProgress: callback =>
    preloadIpc.subscribe("repair-progress", callback, {
      selectArgs: args => [args[0]],
    }),
  removeRepairProgressListener: callback =>
    preloadIpc.unsubscribe("repair-progress", callback),
  onUpdateAvailable: callback =>
    preloadIpc.subscribe("update-available", callback, {
      includeEventPlaceholder: true,
    }),
  onUpdateReady: callback =>
    preloadIpc.subscribe("update-ready", callback, {
      includeEventPlaceholder: true,
    }),
  onUpdateDownloadProgress: callback =>
    preloadIpc.subscribe("update-download-progress", callback, {
      selectArgs: args => [args[0]],
    }),
  removeUpdateAvailableListener: callback =>
    preloadIpc.unsubscribe("update-available", callback),
  removeUpdateReadyListener: callback => preloadIpc.unsubscribe("update-ready", callback),
  onUpdateError: callback =>
    preloadIpc.subscribe("update-error", callback, {
      includeEventPlaceholder: true,
      selectArgs: args => [args[0]],
    }),
  onBranchSwitchProgress: callback =>
    preloadIpc.subscribe("branch-switch-progress", callback, {
      selectArgs: args => [args[0]],
    }),
  removeBranchSwitchProgressListener: callback =>
    preloadIpc.unsubscribe("branch-switch-progress", callback),

  //===========================================================================
  // THEMES & UI
  //===========================================================================
  getBackgrounds: () => ipcRenderer.invoke("get-backgrounds"),
  setBackground: (color, gradient) =>
    ipcRenderer.invoke("set-background", color, gradient),
  saveCustomThemeColors: customTheme =>
    ipcRenderer.invoke("save-custom-theme-colors", customTheme),
  exportCustomTheme: customTheme =>
    ipcRenderer.invoke("export-custom-theme", customTheme),
  importCustomTheme: () => ipcRenderer.invoke("import-custom-theme"),

  //===========================================================================
  // SYSTEM & PLATFORM
  //===========================================================================
  getPlatform: () => process.platform,
  isOnWindows: () => ipcRenderer.invoke("is-on-windows"),
  isOnLinux: () => ipcRenderer.invoke("is-on-linux"),
  fetchSystemSpecs: () => ipcRenderer.invoke("fetch-system-specs"),
  isDev: () => ipcRenderer.invoke("is-dev"),
  isExperiment: () => ipcRenderer.invoke("is-experiment"),
  getTestingVersion: () => ipcRenderer.invoke("get-testing-version"),
  switchBuild: buildType => ipcRenderer.invoke("switch-build", buildType),
  getBranch: () => ipcRenderer.invoke("get-branch"),
  showTestNotification: () => ipcRenderer.invoke("show-test-notification"),
  showNotification: (title, message) =>
    ipcRenderer.invoke("show-notification", title, message),
  previewNotification: (colors, achievement) =>
    ipcRenderer.invoke("preview-notification", colors, achievement),
  pickNotificationSound: kind => ipcRenderer.invoke("pick-notification-sound", kind),
  getNotificationSound: (kind, profile) =>
    ipcRenderer.invoke("get-notification-sound", kind, profile),
  listSoundPacks: () => ipcRenderer.invoke("list-sound-packs"),
  importSoundPack: () => ipcRenderer.invoke("import-sound-pack"),
  deleteSoundPack: id => ipcRenderer.invoke("delete-sound-pack", id),
  exportSoundPack: () => ipcRenderer.invoke("export-sound-pack"),
  onPlayNotificationSound: callback =>
    preloadIpc.subscribe("play-notification-sound", callback),

  //===========================================================================
  // API & NETWORKING
  //===========================================================================
  getAPIKey: () => ipcRenderer.invoke("get-api-key"), // Deprecated
  getAuthHeaders: () => ipcRenderer.invoke("get-auth-headers"), // Use this instead
  getAnalyticsKey: () => ipcRenderer.invoke("get-analytics-key"),
  getImageKey: () => ipcRenderer.invoke("get-image-key"),
  openURL: (url, options) => ipcRenderer.invoke("open-url", url, options),
  resolveMegaDbLink: url => ipcRenderer.invoke("resolve-megadb-link", url),
  onExternalWindowBlocked: callback =>
    preloadIpc.subscribe("external-window-blocked", callback, {
      selectArgs: args => [args[0]],
    }),
  onExternalWindowProgress: callback =>
    preloadIpc.subscribe("external-window-progress", callback, {
      selectArgs: args => [args[0]],
    }),
  fetchApiImage: (endpoint, imgID, timestamp, signature) =>
    ipcRenderer.invoke("fetch-api-image", endpoint, imgID, timestamp, signature),
  getSteamGridUrls: gameName => ipcRenderer.invoke("steamgrid-get-urls", gameName),
  previewInstallArtwork: (game, gameID, imgID, browserAssetGameId) =>
    ipcRenderer.invoke(
      "preview-install-artwork",
      game,
      gameID,
      imgID,
      browserAssetGameId
    ),
  getSteamGridGrid: gameName => ipcRenderer.invoke("steamgrid-get-grid", gameName),
  getSteamGridHeader: gameName => ipcRenderer.invoke("steamgrid-get-header", gameName),
  searchSteamGridGames: term => ipcRenderer.invoke("steamgrid-search-games", term),
  getSteamGridGameArtwork: gameId =>
    ipcRenderer.invoke("steamgrid-get-game-artwork", gameId),
  getHltbGameTimes: gameName => ipcRenderer.invoke("hltb-get-game-times", gameName),
  getProtonDbRating: appId => ipcRenderer.invoke("protondb-get-rating", appId),

  // Service status checks use the restricted request handler.
  requestAscendaraService: (url, options) =>
    ipcRenderer.invoke("request-ascendara-service", url, options),

  // External Sources keep the same HTTPS URL support as the existing source flow.
  fetchCustomSource: url => ipcRenderer.invoke("fetch-custom-source", url),

  // Older callers still use request(), so keep it as an alias for the shared dispatcher.
  request: (url, options) =>
    ipcRenderer.invoke("request-ascendara-service", url, options),

  //===========================================================================
  // SUPPORT & PROFILE
  //===========================================================================
  uploadSupportLogs: (sessionToken, appToken) =>
    ipcRenderer.invoke("upload-support-logs", sessionToken, appToken),
  uploadProfileImage: imageBase64 =>
    ipcRenderer.invoke("upload-profile-image", imageBase64),
  getProfileImage: () => ipcRenderer.invoke("get-profile-image"),

  //===========================================================================
  // ASCEND CHECKOUT
  //===========================================================================
  getPendingCheckouts: () => ipcRenderer.invoke("get-pending-checkouts"),
  acknowledgeCheckout: sessionId => ipcRenderer.invoke("acknowledge-checkout", sessionId),
  onCheckoutSuccess: callback =>
    preloadIpc.subscribe("checkout-success", callback, {
      selectArgs: args => [args[0]],
    }),
  onCheckoutCanceled: callback =>
    preloadIpc.subscribe("checkout-canceled", callback, {
      selectArgs: () => [],
    }),

  //===========================================================================
  // SETTINGS RECOVERY & ROLLBACK
  //===========================================================================
  recovery: {
    createRecoveryPoint: (reason, appVersion) =>
      ipcRenderer.invoke("create-settings-recovery-point", reason, appVersion),
    listRecoveryPoints: () => ipcRenderer.invoke("list-settings-recovery-points"),
    restoreRecoveryPoint: id => ipcRenderer.invoke("restore-settings-recovery-point", id),
    listOfficialRollbackVersions: () =>
      ipcRenderer.invoke("list-official-rollback-versions"),
    rollbackAscendaraVersion: version =>
      ipcRenderer.invoke("rollback-ascendara-version", version),
  },

  //===========================================================================
  // LOCAL FILE ACCESS
  //===========================================================================
  readLocalFile: (filePath, encoding) =>
    ipcRenderer.invoke("read-local-file", filePath, encoding),

  //===========================================================================
  // QR CODE GENERATION
  //===========================================================================
  generateWebappQRCode: code => ipcRenderer.invoke("generate-webapp-qrcode", { code }),
});

//=============================================================================
// DOM CONTENT LOADED
//=============================================================================
window.addEventListener("DOMContentLoaded", () => {
  const replaceText = (selector, text) => {
    const element = document.getElementById(selector);
    if (element) element.innerText = text;
  };
  for (const type of ["chrome", "node", "electron"]) {
    replaceText(`${type}-version`, process.versions[type]);
  }
});
