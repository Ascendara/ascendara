import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import { keepRenewedTokens, noteRenewedTokens } from "./renewedTokens";
import {
  applySideScrollbarPreference,
  migrateLegacySideScrollbarPreference,
} from "@/lib/sideScrollbarPreference";
import { DEFAULT_NAVIGATION_ORDER } from "@/lib/navigationOrder";

export const SettingsContext = createContext();

export function SettingsProvider({ children }) {
  const [settings, setSettingsState] = useState({
    downloadDirectory: "",
    additionalDirectories: [],
    watchingFolders: [],
    showOldDownloadLinks: false,
    disableGameDownloadPages: false,
    defaultOpenPage: "home",
    compatMode: false,
    navigationOrder: DEFAULT_NAVIGATION_ORDER,
    behaviorAfterDownload: "none",
    rpcEnabled: true,
    rpcHideMature: true,
    rpcGameVisibility: {},
    livePing: null,
    seeInappropriateContent: false,
    hideOnGameLaunch: true,
    earlyReleasePreview: false,
    viewWorkshopPage: false,
    notifications: true,
    downloadHandler: false,
    torrentEnabled: false,
    torrentBindInterface: "",
    torrentClient: "builtin",
    torrentRemotePath: "",
    torrentLocalPath: "",
    torznabEnabled: false,
    torznabUrl: "",
    torznabApiKey: "",
    usenetEnabled: false,
    usenetClient: "sabnzbd",
    usenetUrl: "",
    usenetApiKey: "",
    usenetUsername: "",
    usenetPassword: "",
    usenetCategory: "",
    usenetRemotePath: "",
    usenetLocalPath: "",
    useTorboxForTorrents: true,
    fallbackToQbittorrentOnTorboxFailure: false,
    gameSource: "steamrip",
    autoCreateShortcuts: true,
    smoothTransitions: true,
    compactDockOnScroll: true,
    dimMenuBarOnScroll: true,
    reduceEffects: false,
    bigPictureHomeStyle: "ascendara",
    bigPictureSounds: true,
    bigPictureSoundsVolume: 100,
    windowControlsStyle: "icons",
    menuBarSide: "left",
    autoUpdate: true,
    endOnClose: false,
    language: "en",
    theme: "purple",
    customTheme: [],
    threadCount: 16,
    singleStream: false,
    downloadLimit: 0,
    excludeFolders: false,
    safekeep: false,
    safekeepManualExclusion: false,
    sideScrollBar: false,
    prioritizeTorboxOverSeamless: false,
    crackDirectory: "",
    torboxApiKey: "",
    realDebridApiKey: "",
    debridEnabled: false,
    debridTorrentParts: "ask",
    debridProvider: "torbox",
    debridProviderOrder: [],
    debridProviderEnabled: {},
    prioritizeRealDebridOverSeamless: false,
    useRealDebridForTorrents: true,
    debridLinkApiKey: "",
    prioritizeDebridLinkOverSeamless: false,
    useDebridLinkForTorrents: true,
    debridLinkRemoveAfterDone: false,
    premiumizeApiKey: "",
    prioritizePremiumizeOverSeamless: false,
    usePremiumizeForTorrents: true,
    premiumizeRemoveAfterDone: false,
    allDebridApiKey: "",
    allDebridSignedIn: false,
    prioritizeAllDebridOverSeamless: false,
    useAllDebridForTorrents: true,
    allDebridRemoveAfterDone: false,
    localIndex: "",
    blacklistIDs: ["ABSXUc", "AWBgqf", "ATaHuq"],
    usingLocalIndex: false,
    shareLocalIndex: true,
    fetchPageCount: 50,
    localRefreshWorkers: 8,
    homeSearch: true,
    backgroundIndexSync: true,
    autoRefreshEnabled: false,
    autoRefreshInterval: "7",
    autoRefreshMethod: "shared",
    bigPictureKeyboardLayout: "qwerty",
    controllerType: "xbox",
    ludusavi: {
      backupLocation: "",
      backupFormat: "zip",
      enabled: false,
      backupOptions: {
        backupsToKeep: 5,
        skipManifestCheck: false,
        compressionLevel: "default",
      },
    },
    wine: {
      wineBin: "wine",
      winePrefix: "",
    },
    proton: {
      enabled: false,
      protonBin: "",
      steamCompatDataPath: "",
    },
    promptPurchaseAfter3Hours: true,
    openOnStartup: false,
    startMinimized: false,
    extraGameOptions: false,
  });
  const settingsRef = useRef(settings);
  // Real-Debrid tokens a background renewal replaced, so a stale snapshot keeps the new ones.
  const renewedRef = useRef({});

  // Keep ref in sync with state
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const setSettings = useCallback(
    async newSettings => {
      // If newSettings is a function, call it with current settings from ref
      const updatedSettings = keepRenewedTokens(
        typeof newSettings === "function"
          ? newSettings(settingsRef.current)
          : newSettings, // Don't merge - use newSettings directly to avoid losing values
        settingsRef.current,
        renewedRef.current
      );

      // Persist only changed keys so a stale snapshot cannot reset values
      // written by the main process (including the active index path).
      const changes = Object.fromEntries(
        Object.entries(updatedSettings).filter(
          ([key, value]) => !Object.is(value, settingsRef.current[key])
        )
      );
      settingsRef.current = updatedSettings;
      setSettingsState(updatedSettings);

      // Save to electron
      try {
        await window.electron.saveSettings(changes);
      } catch (error) {
        console.error("Error saving settings:", error);
      }
    },
    [] // No dependencies - uses ref
  );

  // Update local state only without saving to electron
  const setSettingsLocal = useCallback(
    newSettings => {
      const updatedSettings =
        typeof newSettings === "function"
          ? newSettings(settingsRef.current)
          : { ...settingsRef.current, ...newSettings };
      settingsRef.current = updatedSettings;
      setSettingsState(updatedSettings);
    },
    [] // No dependencies - uses ref
  );

  const updateSetting = useCallback(
    async (key, value) => {
      const updatedSettings = { ...settingsRef.current, [key]: value };
      settingsRef.current = updatedSettings;
      setSettingsState(updatedSettings);
      try {
        await window.electron.updateSetting(key, value);
      } catch (error) {
        console.error("Error updating setting:", error);
      }
    },
    [] // No dependencies - uses ref
  );

  // Memoize context value to prevent unnecessary rerenders
  const contextValue = useMemo(
    () => ({
      settings,
      setSettings,
      setSettingsLocal,
      updateSetting,
    }),
    [settings, setSettings, setSettingsLocal, updateSetting]
  );

  useEffect(() => {
    applySideScrollbarPreference(document.documentElement, settings.sideScrollBar);
  }, [settings.sideScrollBar]);

  // Effect to toggle Discord RPC when rpcEnabled setting changes
  useEffect(() => {
    const toggleDiscordRPC = async () => {
      try {
        await window.electron.toggleDiscordRPC(settings.rpcEnabled);
      } catch (error) {
        console.error("Error toggling Discord RPC:", error);
      }
    };

    // Only run after initial settings load (when downloadDirectory exists)
    if (settings.downloadDirectory) {
      toggleDiscordRPC();
    }
  }, [settings.rpcEnabled]);

  useEffect(() => {
    // Load settings on mount
    const loadSettings = async () => {
      try {
        const savedSettings = await window.electron.getSettings();
        if (savedSettings) {
          const migration = await migrateLegacySideScrollbarPreference(
            window.localStorage,
            value => window.electron.updateSetting("sideScrollBar", value)
          );
          const loadedSettings = migration?.persisted
            ? { ...savedSettings, sideScrollBar: migration.value }
            : savedSettings;
          setSettingsState(loadedSettings);
        }
      } catch (error) {
        console.error("Error loading settings:", error);
      }
    };
    loadSettings();

    // Listen for settings changes from other parts of the app
    const handleSettingsChange = (event, newSettings) => {
      noteRenewedTokens(renewedRef.current, settingsRef.current, newSettings);
      const updatedSettings = { ...settingsRef.current, ...newSettings };
      settingsRef.current = updatedSettings;
      setSettingsState(updatedSettings);
    };

    // Keep the callback shape used by the existing settings listener.
    return window.electron.onSettingsChanged(handleSettingsChange);
  }, []);

  return (
    <SettingsContext.Provider value={contextValue}>{children}</SettingsContext.Provider>
  );
}

// Default settings to use when context is not available
const defaultSettings = {
  downloadDirectory: "",
  additionalDirectories: [],
  watchingFolders: [],
  showOldDownloadLinks: false,
  disableGameDownloadPages: false,
  defaultOpenPage: "home",
  compatMode: false,
  navigationOrder: DEFAULT_NAVIGATION_ORDER,
  behaviorAfterDownload: "none",
  rpcEnabled: true,
  rpcHideMature: true,
  rpcGameVisibility: {},
  livePing: null,
  seeInappropriateContent: false,
  hideOnGameLaunch: true,
  earlyReleasePreview: false,
  viewWorkshopPage: false,
  notifications: true,
  downloadHandler: false,
  torrentEnabled: false,
  torrentBindInterface: "",
  torrentClient: "builtin",
  torrentRemotePath: "",
  torrentLocalPath: "",
  torznabEnabled: false,
  torznabUrl: "",
  torznabApiKey: "",
  usenetEnabled: false,
  usenetClient: "sabnzbd",
  usenetUrl: "",
  usenetApiKey: "",
  usenetUsername: "",
  usenetPassword: "",
  usenetCategory: "",
  usenetRemotePath: "",
  usenetLocalPath: "",
  useTorboxForTorrents: true,
  fallbackToQbittorrentOnTorboxFailure: false,
  gameSource: "steamrip",
  autoCreateShortcuts: true,
  smoothTransitions: true,
  compactDockOnScroll: true,
  dimMenuBarOnScroll: true,
  reduceEffects: false,
  bigPictureHomeStyle: "ascendara",
  autoUpdate: true,
  endOnClose: false,
  language: "en",
  theme: "purple",
  customTheme: [],
  threadCount: 16,
  singleStream: false,
  downloadLimit: 0,
  excludeFolders: false,
  safekeep: false,
  safekeepManualExclusion: false,
  sideScrollBar: false,
  prioritizeTorboxOverSeamless: false,
  crackDirectory: "",
  torboxApiKey: "",
  realDebridApiKey: "",
  debridEnabled: false,
  debridTorrentParts: "ask",
  debridProvider: "torbox",
  debridProviderOrder: [],
  debridProviderEnabled: {},
  prioritizeRealDebridOverSeamless: false,
  useRealDebridForTorrents: true,
  debridLinkApiKey: "",
  prioritizeDebridLinkOverSeamless: false,
  useDebridLinkForTorrents: true,
  debridLinkRemoveAfterDone: false,
  premiumizeApiKey: "",
  prioritizePremiumizeOverSeamless: false,
  usePremiumizeForTorrents: true,
  premiumizeRemoveAfterDone: false,
  allDebridApiKey: "",
  allDebridSignedIn: false,
  prioritizeAllDebridOverSeamless: false,
  useAllDebridForTorrents: true,
  allDebridRemoveAfterDone: false,
  localIndex: "",
  blacklistIDs: ["ABSXUc", "AWBgqf", "ATaHuq"],
  usingLocalIndex: false,
  shareLocalIndex: true,
  fetchPageCount: 50,
  localRefreshWorkers: 8,
  homeSearch: true,
  backgroundIndexSync: true,
  autoRefreshEnabled: false,
  autoRefreshInterval: "7",
  autoRefreshMethod: "shared",
  appBranch: "live",
  bigPictureKeyboardLayout: "qwerty",
  controllerType: "xbox",
  ludusavi: {
    backupLocation: "",
    backupFormat: "zip",
    enabled: false,
    backupOptions: {
      backupsToKeep: 5,
      skipManifestCheck: false,
      compressionLevel: "default",
    },
  },
  wine: {
    wineBin: "wine",
    winePrefix: "",
  },
  proton: {
    enabled: false,
    protonBin: "",
    steamCompatDataPath: "",
  },
  promptPurchaseAfter3Hours: true,
  openOnStartup: false,
  startMinimized: false,
  extraGameOptions: false,
};

export function useSettings() {
  const context = useContext(SettingsContext);
  if (context === undefined) {
    // Return default values instead of throwing to prevent crashes
    console.warn("useSettings called outside of SettingsProvider, using defaults");
    return {
      settings: defaultSettings,
      setSettings: () => {},
      setSettingsLocal: () => {},
      updateSetting: () => {},
    };
  }
  return context;
}
