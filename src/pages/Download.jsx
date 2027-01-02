import GameReviews from "@/components/GameReviews";
import PrivateGameDetails from "@/components/download/PrivateGameDetails";
import AscendPerks from "@/components/download/AscendPerks";
import {
  ExistingInstallDialog,
  NoDownloadPathDialog,
  ProviderBlockedDialog,
  QueueDialog,
  SelectPathDialog,
  UpdateDialog,
  VerifiedDialog,
} from "@/components/download/DownloadDialogs";
import DownloadHero from "@/components/download/DownloadHero";
import DownloadToolbar from "@/components/download/DownloadToolbar";
import DownloadNotices from "@/components/download/DownloadNotices";
import DownloadPanel from "@/components/download/DownloadPanel";
import GameOverview from "@/components/download/GameOverview";
import ReportGameDialog, {
  hasReportedGame,
} from "@/components/download/ReportGameDialog";
import ArtworkCorrectionDialog, {
  hasCorrectedArtwork,
} from "@/components/download/ArtworkCorrectionDialog";
import SystemRequirements from "@/components/download/SystemRequirements";
import ProtonDbCard from "@/components/download/ProtonDbCard";
import InstallGuide from "@/components/download/InstallGuide";
import OtherFiles from "@/components/download/OtherFiles";
import SourceSwitcher from "@/components/download/SourceSwitcher";
import TorznabResults, {
  formatSize,
  torznabEntry,
} from "@/components/download/TorznabResults";
import { ModsSection } from "@/components/gamescreen/ModsTrainersTab";
import ModDetailsDialog from "@/components/gamescreen/ModDetailsDialog";
import DevArtworkPreview from "@/components/download/DevArtworkPreview";
import { useNexusMods } from "@/hooks/useNexusMods";
import { verifyAscendAccess } from "@/services/firebase/firebaseService";
import {
  canRetryExtraction,
  retryExtraction,
} from "@/services/downloads/extractionRetryService";
import { AlertDialog, AlertDialogDescription } from "@/components/ui/alert-dialog";
import { useLanguage } from "@/context/LanguageContext";
import { useSettings } from "@/context/SettingsContext";
import { useAuth } from "@/context/AuthContext";
import { sanitizeText } from "@/lib/utils";
import { gameSource } from "@/lib/combinedSources";
import { installGuide, otherFiles, withFile } from "@/lib/otherFiles";
import { useGameViews } from "@/hooks/useGameViews";
import imageCacheService from "@/services/images/imageCacheService";
import steamGridImageService from "@/services/images/steamGridImageService";
import artworkOverrideService from "@/services/images/artworkOverrideService";
import gamePagePreparer from "@/services/games/gamePagePreparer";
import { cacheDownloadData } from "@/services/downloads/retryGameDownloadService";
import {
  addToQueue,
  hasActiveDownloads,
  hasPausedDownloads,
  getDownloadQueue,
} from "@/services/downloads/downloadQueueService";
import pendingLibrarySwapService from "@/services/downloads/pendingLibrarySwapService";
import {
  forceSyncDownloads,
  notifyDownloadStart,
} from "@/services/ascend/downloadSyncService";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Loader, Wine } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import HighballCompatibility, {
  useHighballCompat,
} from "@/components/HighballCompatibility";
import { toast } from "sonner";
import { checkInstallSpace, parseSize } from "@/lib/installSpace";
import { formatBytes } from "@/services/app/systemHealthService";
import TimemachineDialog from "@/components/TimemachineDialog";
import steamService from "@/services/games/gameInfoService";
import { findGameDetails, hltbSearchNames } from "@/lib/steamMatch";
import { STEAM_LOOKUP_FAILED } from "@/components/download/GameOverview";
import hltbService from "@/services/integrations/hltbService";
import useDebridHosts from "@/hooks/useDebridHosts";
import * as debrid from "@/services/downloads/debridService";
import { canDownloadTorrentLinks } from "@/services/downloads/torrentCapability";
import { createLocalTorrentQueueData } from "@/services/downloads/torrentLifecycle";
import {
  isMagnetLink,
  isTorrentLink,
  pickTorrentLink,
} from "@/services/downloads/torrentLink";
import {
  fetchProviderPatterns,
  getProviderPattern,
} from "@/services/downloads/providerPatternService";
import nexusModsService from "@/services/integrations/nexusModsService";
import flingTrainerService from "@/services/integrations/flingTrainerService";
import verifiedGamesService from "@/services/games/verifiedGamesService";
import gameService from "@/services/games/gameService";
import { findRemovedGame } from "@/services/library/removedGameService";
import installedGamesService from "@/services/library/installedGamesService";
import {
  SEAMLESS_PROVIDERS,
  MAGIC_LINK_PROVIDERS,
  isMagicLink,
  opensInAppWindow,
  VERIFIED_PROVIDERS as CENTRAL_VERIFIED_PROVIDERS,
} from "@/config/providers";
import { API_URL } from "@/config/api";

const LOCAL_FALLBACK_PATTERNS = {
  fileditch:
    /^https?:\/\/[^/]*fileditch[^/]*\/(?:file\.php\?f=.+|.+\.(?:rar|zip|7z)(?:\?.*)?$)/i,
  fileditchfiles:
    /^https?:\/\/[^/]*fileditch[^/]*\/(?:file\.php\?f=.+|.+\.(?:rar|zip|7z)(?:\?.*)?$)/i,
  buzzheavier:
    /^https?:\/\/(?:[a-z0-9-]+\.)?(?:bzzhr\.to|fafda\.to)\/(?:d\/)?[A-Za-z0-9]+(?:\?.*)?$/i,
  megadb: /^https?:\/\/(?:[a-z0-9-]+\.)?megadb\.(?:net|xyz)\/.+$/i,
};

// Any http(s) link is accepted; hosts move their files between domains too often
// to hold links to a fixed shape
const isValidURL = url => {
  const trimmedUrl = url.trim();
  if (trimmedUrl === "") return true;
  try {
    return /^https?:$/.test(new URL(trimmedUrl).protocol);
  } catch {
    return false;
  }
};

// The provider a link belongs to, used only to pick one automatically
const matchesProvider = (url, provider, patterns) => {
  const trimmedUrl = url.trim();
  const apiPattern = patterns ? getProviderPattern(provider, patterns) : null;
  const fallbackPattern = LOCAL_FALLBACK_PATTERNS[provider] || null;
  return Boolean(apiPattern?.test(trimmedUrl) || fallbackPattern?.test(trimmedUrl));
};

const sanitizeGameName = name => {
  return sanitizeText(name);
};

// Helper function to check if there are active downloads
const checkActiveDownloads = async () => {
  try {
    // Check for pending download lock (prevents race condition when navigating quickly)
    const pendingDownload = localStorage.getItem("pendingDownloadLock");
    if (pendingDownload) {
      const lockTime = parseInt(pendingDownload, 10);
      // Lock expires after 10 seconds (in case of crash/error)
      if (Date.now() - lockTime < 10000) {
        return 1; // Treat as active download
      } else {
        localStorage.removeItem("pendingDownloadLock");
      }
    }

    const games = await window.electron.getGames();
    const activeDownloads = games.filter(game => {
      const { downloadingData } = game;
      return (
        downloadingData &&
        (downloadingData.downloading ||
          downloadingData.extracting ||
          downloadingData.updating)
      );
    });
    return activeDownloads.length;
  } catch (error) {
    console.error("Error checking active downloads:", error);
    return 0;
  }
};

// Set download lock before starting download
const setDownloadLock = () => {
  localStorage.setItem("pendingDownloadLock", Date.now().toString());
};

// Clear download lock (called when download actually starts or fails)
const clearDownloadLock = () => {
  localStorage.removeItem("pendingDownloadLock");
};

export default function DownloadPage() {
  const { state } = useLocation();
  return state?.gameData?.privateSource ? (
    <PrivateGameDetails initialGame={state.gameData} />
  ) : (
    <PublicDownloadPage />
  );
}

function PublicDownloadPage() {
  const { state } = useLocation();
  const location = useLocation();
  const navigate = useNavigate();
  const [providerPatterns, setProviderPatterns] = useState(null);
  const [gameData, setGameData] = useState(state?.gameData);
  // The live entry, kept while an older Time Machine version is being viewed
  const [latestGameData, setLatestGameData] = useState(null);
  // Download options come from the selected source while the page keeps the
  // game identity that was already loaded (Steam, artwork, metadata, ...).
  const [selectedSourceEntry, setSelectedSourceEntry] = useState(null);
  const sourceGameData = useMemo(() => {
    if (!selectedSourceEntry) return gameData;
    return {
      ...selectedSourceEntry,
      game: gameData?.game ?? selectedSourceEntry.game,
      name: gameData?.name ?? selectedSourceEntry.name,
      groupKey: gameData?.groupKey ?? selectedSourceEntry.groupKey,
      privateSource: gameData?.privateSource ?? selectedSourceEntry.privateSource,
    };
  }, [gameData, selectedSourceEntry]);
  // Another download picked instead of the main one. It belongs to the entry
  // it was picked from, so showing another game or source drops it.
  const [filePick, setFilePick] = useState(null);
  const selectedFile = filePick?.from === sourceGameData ? filePick.file : null;
  const downloadGameData = useMemo(
    () => withFile(sourceGameData, selectedFile),
    [sourceGameData, selectedFile]
  );
  const [isUpdating, setIsUpdating] = useState(state?.gameData?.isUpdating || false);
  const { t } = useLanguage();
  const { settings, setSettings } = useSettings();
  const debridHosts = useDebridHosts(settings);
  const { isAuthenticated, userData } = useAuth();

  const handleBack = () => {
    if (
      window.history.state &&
      typeof window.history.state.idx === "number" &&
      window.history.state.idx > 0
    ) {
      navigate(-1);
    } else {
      navigate("/");
    }
  };

  useEffect(() => {
    if (state?.gameData) {
      setGameData(state.gameData);
      setLatestGameData(null);
      setSelectedSourceEntry(null);
      setIsUpdating(state.gameData.isUpdating || false);
    }
  }, [state?.gameData]);

  // Games saved to Play Later on another device come without their download links
  useEffect(() => {
    const saved = state?.gameData;
    if (!saved?.game || saved.download_links) return;
    let cancelled = false;
    findRemovedGame(saved).then(found => {
      if (cancelled || !found) return;
      setGameData(current =>
        current === saved ? { ...saved, ...found, game: saved.game } : current
      );
    });
    return () => {
      cancelled = true;
    };
  }, [state?.gameData]);

  const handleTimemachineSelect = release => {
    const latest = latestGameData || gameData;
    setSelectedSourceEntry(null);
    if (release.live) {
      setGameData(latest);
      setLatestGameData(null);
      return;
    }
    setLatestGameData(latest);
    // Older entries can predate gameIDs and use other covers, so the page keeps
    // the live game's identity and only takes what belongs to that version
    setGameData({
      ...latest,
      ...release.game,
      other_files: release.game?.other_files || [],
      installGuide: release.game?.installGuide,
      gameID: latest.gameID,
      game: latest.game,
      imgID: latest.imgID,
      storyOnly: latest.storyOnly,
      hasHistory: true,
    });
  };

  const handleBackToLatest = () => {
    if (!latestGameData) return;
    setGameData(latestGameData);
    setLatestGameData(null);
    setSelectedSourceEntry(null);
    toast.success(t("download.timemachine.backToLatestToast"), {
      description: latestGameData.version || undefined,
      duration: 3000,
    });
  };

  useEffect(() => {
    fetchProviderPatterns()
      .then(setProviderPatterns)
      .catch(err => {
        console.error("Failed to fetch provider patterns", err);
        setProviderPatterns(null);
      });
  }, []);

  // Fetch Steam API data
  const fetchSteamData = async (gameName, steamAppId = gameData?.steamAppId) => {
    try {
      // Steam API is always available (hardcoded)
      setSteamLoading(true);
      setSteamError(null);

      try {
        const lookupSteam = steamAppId
          ? name =>
              steamService.getGameDetails(
                name,
                name === gameName ? { steamAppId } : undefined
              )
          : steamService.getGameDetails;
        const data = await findGameDetails(gameName, lookupSteam);

        if (data) {
          setSteamData(data);
        } else {
          console.log("No game data found for:", gameData.game);
          // Not an error: the overview shows its empty state
          setSteamError(null);
        }
      } catch (error) {
        // Steam not reached (busy or offline): the overview offers a retry
        console.error("Error fetching game data:", error);
        setSteamError(STEAM_LOOKUP_FAILED);
      } finally {
        setSteamLoading(false);
      }
    } catch (error) {
      console.error("Error in fetchGameInfo:", error);
      setSteamLoading(false);
      setSteamError(error.message || "An unexpected error occurred");
    }
  };

  // Log and validate game data
  useEffect(() => {
    if (!gameData) {
      console.error("No game data available");
      return;
    }
    console.log("Received game data:", gameData);
  }, [gameData, navigate]);

  // Fetch HowLongToBeat completion times
  useEffect(() => {
    setHltbData(null);
    const name = gameData?.game;
    if (!name) return;
    let cancelled = false;
    // Try the cleaned title first ("Name: Deluxe Edition, v1.0 + 5 DLCs" -> "Name")
    // so repack/edition suffixes don't waste an extra HLTB round trip.
    const names = hltbSearchNames(name);
    (async () => {
      let times = null;
      for (const query of names) {
        times = await hltbService.getGameTimes(query);
        if (times || cancelled) break;
      }
      if (!cancelled) setHltbData(times);
    })();
    return () => {
      cancelled = true;
    };
  }, [gameData?.game]);

  // State declarations
  const [selectedProvider, setSelectedProvider] = useState("");
  const [inputLink, setInputLink] = useState("");
  const [isStartingDownload, setIsStartingDownload] = useState(false);
  // Where a hosted link is: "opening", "countdown", "resolving" or "starting"
  const [linkStage, setLinkStage] = useState(null);
  // When the provider's countdown (MegaDB) finishes, for the button label
  const [countdownEndsAt, setCountdownEndsAt] = useState(null);

  const [useAscendara, setUseAscendara] = useState(false);
  const [showBrowserDownloadTip, setShowBrowserDownloadTip] = useState(
    () => localStorage.getItem("browser-download-tip-dismissed") !== "true"
  );
  const [isDev, setIsDev] = useState(false);
  const [showNoDownloadPath, setShowNoDownloadPath] = useState(false);
  // Set when the opening card already resolved this page's artwork and info
  const [initialPrepared] = useState(() => gamePagePreparer.peek(state?.gameData));
  // False while the page holds back to gather its artwork, so nothing swaps in view.
  // If the opening card's prepare() already timed out, render progressively right away.
  const [pagePrepared, setPagePrepared] = useState(
    () =>
      !!initialPrepared ||
      !state?.gameData ||
      gamePagePreparer.hasTimedOut(state?.gameData)
  );
  const [cachedImage, setCachedImage] = useState(initialPrepared?.cachedImage ?? null);
  const [coverGridUrl, setCoverGridUrl] = useState(initialPrepared?.coverGridUrl ?? null);
  // Approved community artwork correction; wins over name-matched artwork
  const [artworkOverride, setArtworkOverride] = useState(
    initialPrepared?.override ?? null
  );
  // False until we know whether an override exists, so the wrong art never flashes
  const [artworkReady, setArtworkReady] = useState(true);
  const [showArtworkDialog, setShowArtworkDialog] = useState(false);
  const [isValidLink, setIsValidLink] = useState(true);
  const [showCopySuccess, setShowCopySuccess] = useState(false);
  const [showShareCopySuccess, setShowShareCopySuccess] = useState(false);
  const [showReportDialog, setShowReportDialog] = useState(false);
  const [timemachineSetting, setTimemachineSetting] = useState(false);
  const [showSelectPath, setShowSelectPath] = useState(false);
  const [showTimemachineSelection, setShowTimemachineSelection] = useState(false);
  const [lastProcessedUrl, setLastProcessedUrl] = useState(null);
  const [showUpdatePrompt, setShowUpdatePrompt] = useState(false);
  const [showQueuePrompt, setShowQueuePrompt] = useState(false);
  // The prompt is for a paused download, which doesn't block starting now
  const [queueBehindPaused, setQueueBehindPaused] = useState(false);
  const [pendingDownloadData, setPendingDownloadData] = useState(null);
  const [steamData, setSteamData] = useState(initialPrepared?.steamData ?? null);
  // Apple Silicon: how this game runs through Highball, and whether to warn first
  const macCompat = useHighballCompat({
    steamAppId: steamData?.appid || gameData?.steamAppId,
    title: gameData?.game,
  });
  const [pendingCompatDownload, setPendingCompatDownload] = useState(null);
  const compatAcknowledgedRef = useRef(false);
  const [steamError, setSteamError] = useState(null);
  const [steamLoading, setSteamLoading] = useState(false);
  const [hltbData, setHltbData] = useState(null);
  const [gameRating, setGameRating] = useState(gameData?.rating || 0);
  const [writtenReviews, setWrittenReviews] = useState({ gameID: null, count: 0 });
  const reviewsRef = useRef(null);
  const [supportsModManaging, setSupportsModManaging] = useState(false);
  const [nexusGameData, setNexusGameData] = useState(null);
  const [hasAscendAccess, setHasAscendAccess] = useState(false);
  const [showModsBrowser, setShowModsBrowser] = useState(false);
  // Loads once the browser is first opened
  const nexusMods = useNexusMods(nexusGameData, showModsBrowser, {
    gameName: gameData?.game,
  });
  const [supportsFlingTrainer, setSupportsFlingTrainer] = useState(false);
  const [flingTrainerData, setFlingTrainerData] = useState(null);
  const [isPlayLater, setIsPlayLater] = useState(() => {
    const list = JSON.parse(localStorage.getItem("play-later-games") || "[]");
    return list.some(g => g.game === state?.gameData?.game);
  });
  const [isFavorite, setIsFavorite] = useState(() => {
    const favs = JSON.parse(localStorage.getItem("game-favorites") || "[]");
    return favs.includes(state?.gameData?.game);
  });
  const [lastRefreshTime, setLastRefreshTime] = useState(null);
  const [isVerified, setIsVerified] = useState(false);
  // Read-only: the ref is never attached, so opening this page does not count a view
  const [, viewCount] = useGameViews(gameData?.gameID, !gameData?.privateSource);
  const [showVerifiedDialog, setShowVerifiedDialog] = useState(false);
  // Debrid service for this download only: "default", a provider id, or "none"
  const [debridPick, setDebridPick] = useState("default");
  const debridDisabledForSession = debridPick === "none";
  useEffect(() => {
    setDebridPick("default");
  }, [gameData?.gameID, gameData?.game]);
  const [isExternalSourcesMode, setIsExternalSourcesMode] = useState(false);
  const [sourceEntries, setSourceEntries] = useState([]);
  const [antivirusWarningDismissed, setAntivirusWarningDismissed] = useState(false);
  const [isGameInstalled, setIsGameInstalled] = useState(false);
  const [showProviderBlockedDialog, setShowProviderBlockedDialog] = useState(false);
  // The game is installed or a folder with its name already exists, so the
  // download waits until the user decides what to do with the existing copy.
  const [existingInstall, setExistingInstall] = useState(null); // { installed, dir, conflicts, pendingArgs }
  const [isResolvingConflict, setIsResolvingConflict] = useState(false);
  const [retainedDownload, setRetainedDownload] = useState(null);
  const [retryingExtraction, setRetryingExtraction] = useState(false);
  useEffect(() => {
    let disposed = false;
    window.electron
      .getGames()
      .then(games => {
        const match = games.find(
          game =>
            game.game === sanitizeText(gameData?.game || "") && canRetryExtraction(game)
        );
        if (!disposed) setRetainedDownload(match || null);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [gameData?.game]);
  const handleRetryRetainedExtraction = async () => {
    if (retryingExtraction || !retainedDownload) return;
    setRetryingExtraction(true);
    try {
      await retryExtraction(retainedDownload);
      navigate("/downloads");
    } catch (error) {
      toast.error(error.message);
    } finally {
      setRetryingExtraction(false);
    }
  };

  // Sync isFavorite when changed from elsewhere (e.g. Library favorites tab)
  useEffect(() => {
    if (!gameData?.game) return;
    const sync = () => {
      const favs = JSON.parse(localStorage.getItem("game-favorites") || "[]");
      setIsFavorite(favs.includes(gameData.game));
    };
    window.addEventListener("favorites-updated", sync);
    return () => window.removeEventListener("favorites-updated", sync);
  }, [gameData?.game]);

  // Load antivirus warning dismissed state from localStorage
  useEffect(() => {
    const dismissed = localStorage.getItem("antivirusWarningDismissed");
    if (dismissed === "true") {
      setAntivirusWarningDismissed(true);
    }
  }, []);

  // Check if game is already installed
  useEffect(() => {
    if (!gameData?.game) return;
    setIsGameInstalled(false);
    installedGamesService
      .checkGameStatus(gameData.game, gameData.version, gameData)
      .then(({ isInstalled, needsUpdate }) => {
        setIsGameInstalled(isInstalled && !needsUpdate && !gameData.isUpdating);
      })
      .catch(() => setIsGameInstalled(false));
  }, [gameData?.game, gameData?.version, gameData?.isUpdating]);

  useEffect(() => {
    setGameRating(gameData?.rating || 0);
  }, [gameData?.gameID, gameData?.rating]);

  // Load when the index was last refreshed
  useEffect(() => {
    const checkIndexAge = async () => {
      try {
        const currentSettings = await window.electron.getSettings();
        const indexPath = currentSettings?.localIndex;
        if (!indexPath || !currentSettings.usingLocalIndex) return;

        if (window.electron?.getLocalRefreshProgress) {
          const progress = await window.electron.getLocalRefreshProgress(indexPath);
          if (progress?.lastSuccessfulTimestamp) {
            const lastRefresh = new Date(progress.lastSuccessfulTimestamp * 1000);
            setLastRefreshTime(lastRefresh);
          }
        }
      } catch (error) {
        console.error("Error checking index age:", error);
      }
    };

    if (settings.usingLocalIndex) {
      checkIndexAge();
    }
  }, [settings.usingLocalIndex]);

  // Check Nexus Mods support for the game
  useEffect(() => {
    const checkNexusModSupport = async () => {
      if (gameData?.game) {
        try {
          const result = await nexusModsService.checkModSupport(gameData.game);
          setSupportsModManaging(result.supported);
          setNexusGameData(result.gameData);
        } catch (error) {
          console.error("Error checking Nexus Mods support:", error);
          setSupportsModManaging(false);
        }
      }
    };

    checkNexusModSupport();
  }, [gameData?.game]);

  // Ascend perks and mod browsing follow the same access as the library's
  // Extras tab, which also covers the free trial
  useEffect(() => {
    if (!isAuthenticated) {
      setHasAscendAccess(false);
      return;
    }
    let cancelled = false;
    verifyAscendAccess()
      .then(result => !cancelled && setHasAscendAccess(!!result?.hasAccess))
      .catch(error => {
        console.error("Error verifying Ascend access:", error);
        if (!cancelled) setHasAscendAccess(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated]);

  useEffect(() => {
    setShowModsBrowser(false);
  }, [gameData?.game]);

  // Check FLiNG Trainer support for the game
  useEffect(() => {
    const checkFlingTrainerSupport = async () => {
      if (gameData?.game) {
        try {
          const result = await flingTrainerService.checkTrainerSupport(gameData.game);
          setSupportsFlingTrainer(result.supported);
          setFlingTrainerData(result.trainerData);
        } catch (error) {
          console.error("Error checking FLiNG Trainer support:", error);
          setSupportsFlingTrainer(false);
        }
      }
    };

    checkFlingTrainerSupport();
  }, [gameData?.game]);

  // Check if game is verified
  useEffect(() => {
    if (!gameData?.gameID) return;

    verifiedGamesService.loadVerifiedGames().then(() => {
      setIsVerified(verifiedGamesService.isVerified(gameData.gameID));
    });
  }, [gameData?.gameID]);

  // Check if game is in Play Later list
  useEffect(() => {
    if (!gameData?.game) return;
    const playLaterGames = JSON.parse(localStorage.getItem("play-later-games") || "[]");
    const isInList = playLaterGames.some(g => g.game === gameData.game);
    setIsPlayLater(isInList);
  }, [gameData?.game]);

  // Check if user is in external sources mode
  useEffect(() => {
    const checkExternalSourcesMode = async () => {
      try {
        const { metadata } = await gameService.getCachedData();
        // Combined catalogs mix official and external games, so ask per game
        const isCustomSource =
          metadata?.customSource === true ||
          (metadata?.combined === true && !!downloadGameData?.customSource);
        setIsExternalSourcesMode(isCustomSource);
      } catch (error) {
        console.error("Error checking external sources mode:", error);
        setIsExternalSourcesMode(false);
      }
    };

    checkExternalSourcesMode();
  }, [downloadGameData?.customSource]);

  // The same game from the user's other sources, to switch between on this page
  useEffect(() => {
    if (!gameData?.game || !settings.customSourcesMode) {
      setSourceEntries([]);
      return;
    }
    let cancelled = false;
    gameService
      .findSourceEntries(gameData.groupKey || gameData.game)
      .then(entries => !cancelled && setSourceEntries(entries))
      .catch(error => console.error("Error finding other sources:", error));
    return () => {
      cancelled = true;
    };
  }, [gameData?.game, gameData?.groupKey, settings.customSourcesMode]);

  const handleSourceSelect = entry => {
    setLatestGameData(null);
    setSelectedSourceEntry(entry);
  };

  // Usenet releases go to the user's SABnzbd / NZBGet; Downloads follows the job
  const handleSendUsenet = async result => {
    const response = await window.electron.usenet.start({
      result,
      game: gameData.game,
      gameID: gameData.gameID,
      imgID: gameData.imgID,
      online: !!gameData.online,
      dlc: !!gameData.dlc,
      size: formatSize(result.size) || gameData.size || "",
    });
    if (response?.success) {
      toast.success(t("download.torznab.sentToUsenet"));
      navigate("/downloads");
    }
    return response;
  };

  // Keep the whereToDownload ref in sync with the latest function
  useEffect(() => {
    whereToDownloadRef.current = whereToDownload;
    shownGameRef.current = downloadGameData;
  });

  // Track if autoStart has been processed
  const autoStartProcessed = useRef(false);

  // Handle autoStart for seamless downloads
  useEffect(() => {
    const startSeamlessDownload = async () => {
      if (
        state?.autoStart &&
        gameData?.download_links &&
        !isStartingDownload &&
        !autoStartProcessed.current
      ) {
        const availableHosts = Object.keys(gameData.download_links);
        const seamlessHost = availableHosts.find(host =>
          SEAMLESS_PROVIDERS.includes(host)
        );

        if (seamlessHost) {
          console.log("[AutoStart] Starting download with seamless host:", seamlessHost);
          autoStartProcessed.current = true;

          // Set the provider in state for UI display
          setSelectedProvider(seamlessHost);

          // Get the download link for this provider
          const downloadLink = gameData.download_links[seamlessHost]?.[0];
          if (downloadLink) {
            console.log(
              "[AutoStart] Provider set, waiting for state update before calling whereToDownload"
            );
            // Wait a bit for the state to update before calling whereToDownload
            // This ensures handleDownload will see the correct selectedProvider
            await new Promise(resolve => setTimeout(resolve, 200));
            console.log("[AutoStart] Calling whereToDownload with link:", downloadLink);
            // Call whereToDownload which will handle the download flow
            await whereToDownload(downloadLink);
          }
        }
      }
    };

    startSeamlessDownload();
  }, [state?.autoStart, gameData?.download_links, isStartingDownload]);

  // Handle Play Later Click
  const handlePlayLater = () => {
    const playLaterGames = JSON.parse(localStorage.getItem("play-later-games") || "[]");

    if (isPlayLater) {
      const updatedList = playLaterGames.filter(g => g.game !== gameData.game);
      localStorage.setItem("play-later-games", JSON.stringify(updatedList));
      localStorage.removeItem(`play-later-image-${gameData.game}`);
      setIsPlayLater(false);
    } else {
      const gameToSave = {
        game: sourceGameData.game,
        gameID: sourceGameData.gameID,
        imgID: sourceGameData.imgID,
        version: sourceGameData.version,
        size: sourceGameData.size,
        category: sourceGameData.category,
        dlc: sourceGameData.dlc,
        online: sourceGameData.online,
        download_links: sourceGameData.download_links,
        other_files: sourceGameData.other_files,
        desc: sourceGameData.desc,
        addedAt: Date.now(),
      };
      playLaterGames.push(gameToSave);
      localStorage.setItem("play-later-games", JSON.stringify(playLaterGames));
      // play-later card images are no longer cached in localStorage (quota
      // issues); they're fetched on demand via IPC / SteamGridDB instead.
      setIsPlayLater(true);
    }
    window.dispatchEvent(new CustomEvent("play-later-updated"));
  };

  const handleToggleFavorite = () => {
    const favs = JSON.parse(localStorage.getItem("game-favorites") || "[]");
    const meta = JSON.parse(localStorage.getItem("game-favorites-meta") || "{}");
    let updated;
    if (isFavorite) {
      updated = favs.filter(n => n !== gameData.game);
      delete meta[gameData.game];
    } else {
      updated = [...favs, gameData.game];
      meta[gameData.game] = {
        imgID: sourceGameData.imgID || null,
        gameID: sourceGameData.gameID || null,
        version: sourceGameData.version || null,
        size: sourceGameData.size || null,
        category: sourceGameData.category || null,
        dlc: sourceGameData.dlc || false,
        online: sourceGameData.online || false,
        download_links: sourceGameData.download_links || null,
        other_files: sourceGameData.other_files || null,
        desc: sourceGameData.desc || null,
      };
    }
    localStorage.setItem("game-favorites", JSON.stringify(updated));
    localStorage.setItem("game-favorites-meta", JSON.stringify(meta));
    setIsFavorite(!isFavorite);
    window.dispatchEvent(new CustomEvent("favorites-updated"));
  };

  const handleEnableProtection = async () => {
    try {
      const result = await window.electron.folderExclusion(true);
      if (result && result.success) {
        setSettings(prev => ({
          ...prev,
          excludeFolders: true,
        }));
        toast.success("Protection enabled");
      } else {
        toast.error(result?.error || "Failed to enable");
      }
    } catch (error) {
      toast.error("Failed to enable protection");
    }
  };

  const handleDismissAntivirusWarning = () => {
    setAntivirusWarningDismissed(true);
    localStorage.setItem("antivirusWarningDismissed", "true");
  };

  // Keep browser handoffs connected to the latest download options.
  const whereToDownloadRef = useRef(whereToDownload);
  // The game on screen, and the game a Magic Link page was opened for: the file
  // link comes back later, possibly after another game was opened
  const shownGameRef = useRef(null);
  const magicLinkGameRef = useRef(null);
  const pendingHandoff = useRef(null);
  const [handoffUrl, setHandoffUrl] = useState(null);
  const seamlessProviders = SEAMLESS_PROVIDERS;
  const VERIFIED_PROVIDERS = CENTRAL_VERIFIED_PROVIDERS;

  const pendingDirectUrl = useRef(null);
  async function whereToDownload(directUrl = null) {
    const gameData = downloadGameData;
    pendingDirectUrl.current = directUrl;
    console.log("[DL] whereToDownload called, directUrl:", directUrl);
    // Check if game is wanting to update
    if (gameData.isUpdating) {
      // Handle update flow
      setShowUpdatePrompt(true);
      return;
    }

    // Installed games go straight to the existing-install prompt, which has
    // its own location picker, so skip the separate path selection here
    if (isGameInstalled) {
      await handleDownload(directUrl);
      return;
    }

    // Check if additional directories are set in settings
    if (settings.additionalDirectories && settings.additionalDirectories.length > 0) {
      // Show path selection dialog
      setShowSelectPath(true);
    } else {
      // No additional directories, proceed with direct download
      await handleDownload(directUrl, 0);
    }
  }

  const installDirectories = [
    { index: 0, path: settings.downloadDirectory },
    ...(settings.additionalDirectories || []).map((path, i) => ({ index: i + 1, path })),
  ];

  // Look for an existing folder with this game's name in every games directory
  async function findDirectoryConflicts() {
    const results = await Promise.all(
      installDirectories.map(({ index }) =>
        window.electron.checkGameDirectoryConflict(gameData.game, index).catch(error => {
          console.error("Error checking game directory conflict:", error);
          return null;
        })
      )
    );
    return Object.fromEntries(results.map((result, index) => [index, result]));
  }

  // Apply the user's choice for the existing copy, then resume the download
  // that was paused waiting for a decision.
  async function resolveExistingInstall(action, { saveData = false } = {}) {
    if (!existingInstall) return;
    const { dir, conflicts, pendingArgs } = existingInstall;
    const conflict = conflicts[dir];

    setIsResolvingConflict(true);
    try {
      if (conflict?.exists && action === "rename") {
        const result = await window.electron.renameExistingGameDirectory(
          gameData.game,
          dir
        );
        if (!result?.success) {
          toast.error(t("download.toast.renameFailed"));
          return;
        }
        toast.success(t("download.toast.renamedExisting"));
      } else if (conflict?.exists && action === "delete") {
        if (saveData) {
          await window.electron.saveDeletedGameData(conflict.sanitizedName);
        }
        await window.electron.deleteGame(conflict.sanitizedName);
        toast.success(t("download.toast.deletedExisting"));
      }
      // "merge" requires no action here; the download will write into the
      // existing folder, keeping any files that aren't overwritten.

      setExistingInstall(null);
      setIsGameInstalled(false);
      await handleDownload(pendingArgs.directUrl, dir, pendingArgs.forceStart, true);
    } catch (error) {
      console.error("Failed to resolve directory conflict:", error);
      toast.error(t("download.toast.conflictResolveFailed"));
    } finally {
      setIsResolvingConflict(false);
    }
  }

  // If the user chose to switch this game from an imported (launcher-tied) copy
  // to an Ascendara-managed download, remove the old imported entry right as the
  // real download starts, so it downloads like any other normal game from here on.
  async function consumePendingLauncherSwap(sanitizedGameName) {
    const importedGameName = pendingLibrarySwapService.take(sanitizedGameName);
    if (!importedGameName) return;
    try {
      await window.electron.removeCustomGame(importedGameName);
      toast.success(t("library.launcherImport.swapComplete", { game: gameData.game }));
    } catch (error) {
      console.warn("Could not remove imported game after swap download started:", error);
    }
  }

  // Stops a download that can't fit and warns when the install may not
  async function confirmInstallSpace(dir) {
    const gameData = downloadGameData;
    const directory = dir
      ? settings.additionalDirectories?.[dir - 1]
      : settings.downloadDirectory;
    let freeSpace;
    try {
      const space = await window.electron.getDriveSpace(directory);
      freeSpace = space?.directories?.find(entry => entry.path === directory)?.freeSpace;
    } catch (error) {
      console.error("Error checking free space:", error);
    }
    const { status, needed, measured } = checkInstallSpace(gameData, freeSpace);
    if (status === "blocked") {
      toast.error(
        t("download.toast.notEnoughSpace", {
          needed: formatBytes(needed),
          free: formatBytes(freeSpace),
        })
      );
      return false;
    }
    if (status === "low") {
      toast.warning(
        t(
          measured
            ? "download.toast.lowSpaceMeasured"
            : "download.toast.lowSpaceEstimated",
          {
            needed: formatBytes(needed),
            free: formatBytes(freeSpace),
          }
        )
      );
    }
    return true;
  }

  async function handleDownload(
    directUrl = null,
    dir = null,
    forceStart = false,
    skipConflictCheck = false
  ) {
    const gameData = downloadGameData;
    const downloadProvider =
      browserDirectUrl.current === directUrl && directUrl ? "direct" : selectedProvider;
    let resolvedByDebrid = false;
    const sanitizedGameName = sanitizeText(gameData.game);
    console.log("[DL] handleDownload called", {
      directUrl,
      dir,
      forceStart,
      downloadProvider,
      sanitizedGameName,
    });
    console.log("[DL] settings.downloadDirectory:", settings.downloadDirectory);
    console.log("[DL] showNoDownloadPath:", showNoDownloadPath);
    if (showNoDownloadPath) {
      console.log("[DL] EARLY RETURN: showNoDownloadPath");
      return;
    }

    // Check if download directory is set and valid
    if (!settings.downloadDirectory || settings.downloadDirectory.trim() === "") {
      console.log("[DL] EARLY RETURN: no downloadDirectory");
      setShowNoDownloadPath(true);
      toast.error(t("download.toast.noDownloadDirectory"));
      return;
    }

    if (!gameData) {
      console.error("No game data available");
      toast.error(t("download.toast.noGameData"));
      return;
    }

    // A game that cannot run on this Mac gets one confirmation before downloading
    if (macCompat?.downloadWarning && !compatAcknowledgedRef.current) {
      setPendingCompatDownload([directUrl, dir, forceStart, skipConflictCheck]);
      return;
    }

    // Before a fresh download, ask once what to do if the game is installed
    // or a folder with its name already exists (e.g. a leftover install).
    // Skipped for update flows, which intentionally reuse the existing
    // folder, and once the user has already made that decision.
    if (!skipConflictCheck && !gameData.isUpdating) {
      const conflicts = await findDirectoryConflicts();
      const targetDir = dir ?? 0;
      if (isGameInstalled || conflicts[targetDir]?.exists) {
        // Without an explicit location, preselect where the existing copy lives
        const existingDir = installDirectories.find(
          ({ index }) => conflicts[index]?.exists
        )?.index;
        setExistingInstall({
          installed: isGameInstalled,
          dir: dir == null && existingDir != null ? existingDir : targetDir,
          conflicts,
          pendingArgs: { directUrl, forceStart },
        });
        return;
      }
    }

    if (!gameData.isUpdating && !(await confirmInstallSpace(dir))) return;

    const sourceLinks = gameData.download_links?.[downloadProvider];
    const hostSourceLink =
      directUrl ||
      (Array.isArray(sourceLinks)
        ? sourceLinks.find(link => typeof link === "string" && link.trim())
        : sourceLinks) ||
      inputLink;
    const supportedHosts = !["torrent", "direct"].includes(downloadProvider)
      ? await debrid.getSupportedHosts(settings)
      : {};
    const pickedHost = debrid.getPickedHostProvider(
      settings,
      debridPick,
      downloadProvider,
      hostSourceLink,
      supportedHosts
    );
    const pickedTorrent = debrid.getPickedTorrentProvider(settings, debridPick);
    const torrentLinks = gameData.download_links?.torrent;
    const torrentLinksFromGame = (
      Array.isArray(torrentLinks) ? torrentLinks : [torrentLinks]
    ).filter(link => typeof link === "string" && link.trim());
    const isTorrentProvider =
      downloadProvider === "torrent" ||
      isTorrentLink(directUrl) ||
      (!downloadProvider && torrentLinksFromGame.some(isTorrentLink));
    const isFitgirlTorrentRequest =
      settings.gameSource === "fitgirl" &&
      downloadProvider !== "direct" &&
      isTorrentLink(gameData.torrentLink);
    const isTorrentRequest = isTorrentProvider || isFitgirlTorrentRequest;
    const shouldUseCloudTorrent =
      pickedTorrent.supported && Boolean(pickedTorrent.provider);
    const resolvedTorrentLink = isTorrentProvider
      ? (isTorrentLink(directUrl) ? directUrl : null) ||
        pickTorrentLink(torrentLinksFromGame, {
          preferMagnet: shouldUseCloudTorrent,
        })
      : isFitgirlTorrentRequest
        ? gameData.torrentLink
        : null;
    if (!(isTorrentRequest ? pickedTorrent.supported : pickedHost.supported)) {
      toast.error(
        t("debrid.pickUnsupported", {
          provider: (isTorrentRequest ? pickedTorrent : pickedHost).provider?.name,
        })
      );
      return;
    }
    const downloadDebridProvider = pickedHost.provider;
    // "No debrid" keeps the old disable-for-this-download path below
    const debridEligible = Boolean(
      downloadDebridProvider ||
      (debridDisabledForSession &&
        debrid.getHostProvider(
          settings,
          downloadProvider,
          hostSourceLink,
          supportedHosts
        ))
    );
    const routeThroughDebrid = Boolean(downloadDebridProvider);

    // Check if there's an active download
    const hasActive = await hasActiveDownloads();
    console.log("[DL] hasActive:", hasActive, "isAuthenticated:", isAuthenticated);
    // With only a paused download, offer to queue behind it while there's room
    const behindPaused =
      !hasActive &&
      !forceStart &&
      (isAuthenticated || getDownloadQueue().length < 1) &&
      (await hasPausedDownloads());

    const cloudTorrentRequest =
      shouldUseCloudTorrent && isMagnetLink(resolvedTorrentLink);
    const cloudHostRequest =
      routeThroughDebrid && downloadDebridProvider.hostDownloadMode === "cloud";
    if (
      (hasActive || behindPaused) &&
      !forceStart &&
      !isTorrentRequest &&
      !cloudHostRequest
    ) {
      const isVrGame = gameData.category?.includes("Virtual Reality");
      // Queue the host's page link rather than a file link, which can expire
      // while it waits. The downloader opens the page when its turn comes.
      const pageLinks = gameData.download_links?.[downloadProvider];
      const pageLink = (
        Array.isArray(pageLinks)
          ? pageLinks.find(link => typeof link === "string" && link.trim())
          : typeof pageLinks === "string"
            ? pageLinks
            : null
      )?.replace(/^(?:https?:)?\/\//, "https://");
      const queuesPageLink =
        SEAMLESS_PROVIDERS.includes(downloadProvider) ||
        (debridEligible && debridDisabledForSession);
      const downloadData = {
        url: (queuesPageLink && pageLink) || directUrl || inputLink || "",
        gameName: sanitizedGameName,
        online: gameData.online || false,
        dlc: gameData.dlc || false,
        isVr: isVrGame || false,
        updateFlow: gameData.isUpdating || false,
        version: gameData.version || "",
        imgID: gameData.imgID,
        size: gameData.size || "",
        additionalDirIndex: dir || 0,
        gameID: gameData.gameID || "",
        directUrl: directUrl,
        browserDirect: downloadProvider === "direct",
        debridProviderId: routeThroughDebrid ? downloadDebridProvider.id : null,
        debridLink: routeThroughDebrid ? hostSourceLink : null,
        browserAssetGameId: gameData.browserAssetGameId,
        dir: dir,
      };

      setQueueBehindPaused(behindPaused);
      // Non-Ascend users can queue 1 download max
      if (!isAuthenticated) {
        const currentQueue = getDownloadQueue();
        if (currentQueue.length >= 1) {
          toast.error(t("download.toast.downloadQueueLimit"));
          return;
        }
        // Allow queuing 1 download
        setPendingDownloadData(downloadData);
        setShowQueuePrompt(true);
        return;
      }

      // Ascend users get the queue dialog with unlimited queue
      setPendingDownloadData(downloadData);
      setShowQueuePrompt(true);
      return;
    }

    const queueTorrentInDebrid = async magnet => {
      if (isStartingDownload) return true;
      setIsStartingDownload(true);
      toast.info(t("download.toast.processingLink"));
      try {
        const result = await debrid.submitMagnet(
          settings,
          magnet,
          gameData,
          dir ?? 0,
          pickedTorrent.provider.id
        );
        const provider = debrid.getProvider(result.providerId);
        toast.success(
          provider?.hasDownloadsPage === false
            ? t("debrid.sentToCloud", { provider: provider.name })
            : t("download.toast.downloadQueued")
        );
        navigate(result.downloadsPath);
        return true;
      } catch (error) {
        if (debrid.allowsTorrentFallback(settings, pickedTorrent.provider?.id)) {
          toast.info(t("debrid.torrentFallback"));
          return false;
        }
        toast.error(error.message);
        return true;
      } finally {
        setIsStartingDownload(false);
        clearDownloadLock();
      }
    };

    const queueLocalTorrentIfBusy = async torrentLink => {
      if (forceStart) return false;
      const busy = await hasActiveDownloads();
      if (!busy && !behindPaused) return false;
      setQueueBehindPaused(!busy);

      const downloadData = createLocalTorrentQueueData({
        torrentLink,
        gameName: sanitizedGameName,
        gameData,
        dir,
      });

      if (!isAuthenticated && getDownloadQueue().length >= 1) {
        toast.error(t("download.toast.downloadQueueLimit"));
        return true;
      }

      setPendingDownloadData(downloadData);
      setShowQueuePrompt(true);
      return true;
    };

    const startOrQueueLocalTorrent = async torrentLink => {
      if (!torrentLink) {
        console.log("[DL] EARLY RETURN: no torrent link in torrent request");
        toast.error(t("download.toast.invalidLink"));
        return;
      }
      if (!settings.torrentEnabled) {
        toast.error(
          t("download.toast.torrentDisabled") ||
            "Enable torrenting in Settings to download this game."
        );
        return;
      }
      if (await queueLocalTorrentIfBusy(torrentLink)) return;

      if (isStartingDownload) {
        console.log("Download already in progress, skipping");
        return;
      }

      setIsStartingDownload(true);
      cacheDownloadData(sanitizedGameName, gameData);

      try {
        const isVrGame = gameData.category?.includes("Virtual Reality");
        const result = await window.electron.downloadFile(
          torrentLink,
          sanitizedGameName,
          gameData.online || false,
          gameData.dlc || false,
          isVrGame || false,
          gameData.isUpdating || false,
          gameData.version || "",
          gameData.imgID,
          gameData.size || "",
          dir,
          gameData.gameID || ""
        );
        if (result?.success === false) {
          throw new Error(result.error || t("download.toast.downloadFailed"));
        }

        await consumePendingLauncherSwap(sanitizedGameName);
        notifyDownloadStart(sanitizedGameName, gameData.game);

        try {
          await fetch(`${API_URL}/stats/download`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ game: gameData.game }),
          });
        } catch (error) {
          console.error("Failed to track download:", error);
        }

        const removeDownloadListener = window.electron.onDownloadProgress(
          downloadInfo => {
            if (downloadInfo.game === sanitizedGameName) {
              setIsStartingDownload(false);
              removeDownloadListener();
              forceSyncDownloads();
            }
          }
        );

        setTimeout(() => {
          toast.success(t("download.toast.torrentSent"));
          navigate("/downloads");
        }, 2500);
      } catch (error) {
        console.error("Torrent download failed:", error);
        toast.error(error.message || t("download.toast.downloadFailed"));
        setIsStartingDownload(false);
        clearDownloadLock();
      }
    };

    if (isTorrentRequest) {
      if (cloudTorrentRequest && (await queueTorrentInDebrid(resolvedTorrentLink)))
        return;

      await startOrQueueLocalTorrent(resolvedTorrentLink);
      return;
    }
    const shouldUseDebrid = () => routeThroughDebrid;

    // Handle providers when debrid is disabled for session
    // This includes both seamless providers and debrid providers that have been disabled
    if (debridEligible && debridDisabledForSession) {
      // If directUrl is not provided, get it from gameData
      if (!directUrl) {
        let providerLinks = gameData.download_links?.[downloadProvider] || [];
        const validProviderLink = Array.isArray(providerLinks)
          ? providerLinks.find(link => link && typeof link === "string")
          : typeof providerLinks === "string"
            ? providerLinks
            : null;

        console.log(
          "[DL] debrid disabled - using direct link:",
          validProviderLink,
          "providerLinks:",
          providerLinks
        );
        if (!validProviderLink) {
          console.log("[DL] EARLY RETURN: no valid provider link with debrid disabled");
          toast.error(t("download.toast.invalidLink"));
          return;
        }

        // Properly format the link
        directUrl = validProviderLink.replace(/^(?:https?:)?\/\//, "https://");
      } else {
        // directUrl provided (e.g., from extension), ensure it has proper protocol
        console.log("[DL] Using provided directUrl with debrid disabled:", directUrl);
        directUrl = directUrl.replace(/^(?:https?:)?\/\//, "https://");
      }
    }
    // Handle seamless providers (gofile, pixeldrain) when not using debrid
    else if (
      (downloadProvider === "gofile" || downloadProvider === "pixeldrain") &&
      !shouldUseDebrid()
    ) {
      // If directUrl is not provided, get it from gameData
      if (!directUrl) {
        let providerLinks = gameData.download_links?.[downloadProvider] || [];
        const validProviderLink = Array.isArray(providerLinks)
          ? providerLinks.find(link => link && typeof link === "string")
          : typeof providerLinks === "string"
            ? providerLinks
            : null;

        console.log(
          "[DL] seamless provider link:",
          validProviderLink,
          "providerLinks:",
          providerLinks
        );
        if (!validProviderLink) {
          console.log("[DL] EARLY RETURN: no valid seamless provider link");
          toast.error(t("download.toast.invalidLink"));
          return;
        }

        // Properly format the link
        directUrl = validProviderLink.replace(/^(?:https?:)?\/\//, "https://");
      } else {
        // directUrl provided (e.g., from extension), ensure it has proper protocol
        console.log("[DL] Using provided directUrl for seamless provider:", directUrl);
        directUrl = directUrl.replace(/^(?:https?:)?\/\//, "https://");
      }
    }

    if (routeThroughDebrid) {
      if (isStartingDownload) return;
      setIsStartingDownload(true);
      try {
        // Buzzheavier puts its pages behind a bot check debrid services can't pass,
        // so open the page like Magic Link does and send them the file link instead.
        let debridLink = hostSourceLink;
        if (!directUrl && /bzzhr\.(?:to|co)|buzzheavier\.com/i.test(hostSourceLink)) {
          setLinkStage("resolving");
          const resolved = await window.electron
            .openURL(hostSourceLink.replace(/^(?:https?:)?\/\//, "https://"), {
              referrer: "https://steamrip.com/",
              autoDownload: true,
              returnUrl: true,
            })
            .catch(error => console.warn("[DL] Buzzheavier link not resolved:", error))
            .finally(() => setLinkStage(null));
          if (resolved?.url) debridLink = resolved.url;
          else if (resolved?.status === "closed") {
            // The user closed the page without downloading
            clearDownloadLock();
            return;
          }
        }
        const result = await debrid.resolveHost(
          settings,
          debridLink,
          downloadProvider,
          gameData,
          dir ?? 0,
          downloadDebridProvider.id
        );
        if (result.url) {
          directUrl = result.url;
          resolvedByDebrid = true;
        } else {
          toast.info(
            t(
              result.status === "ready"
                ? "download.toast.downloadReady"
                : "download.toast.downloadQueued"
            )
          );
          navigate(result.downloadsPath);
          return;
        }
      } catch (error) {
        toast.error(error.message);
        clearDownloadLock();
        return;
      } finally {
        setIsStartingDownload(false);
      }
    }

    // For manual downloads with other providers, check if we have a valid link
    else if (!directUrl) {
      if (!downloadProvider) {
        console.log("[DL] EARLY RETURN: no provider selected");
        return;
      }
      if (!inputLink || !isValidLink) {
        console.log(
          "[DL] EARLY RETURN: inputLink:",
          inputLink,
          "isValidLink:",
          isValidLink
        );
        return;
      }
    }

    if (isStartingDownload) {
      console.log("Download already in progress, skipping");
      return;
    }

    const urlToUse = directUrl || inputLink;
    console.log("Starting download with URL:", urlToUse);

    setIsStartingDownload(true);

    // Cache the download page data for retry functionality
    cacheDownloadData(sanitizedGameName, gameData);

    try {
      const isVrGame = gameData.category?.includes("Virtual Reality");

      const result = await window.electron.downloadFile(
        urlToUse,
        sanitizedGameName,
        gameData.online || false,
        gameData.dlc || false,
        isVrGame || false,
        gameData.isUpdating || false,
        gameData.version || "",
        gameData.imgID,
        gameData.size || "",
        dir,
        gameData.gameID || "",
        downloadProvider === "direct" || resolvedByDebrid,
        gameData.browserAssetGameId
      );
      if (result?.success === false) {
        console.error("[Download] Download did not start:", result.error);
        toast.error(
          result.code === "HELPER_MISSING"
            ? t("download.toast.downloaderMissing")
            : result.code === "DRIVE_MISSING"
              ? t("download.toast.driveMissing", { drive: result.drive })
              : `${t("download.toast.downloadFailed")}: ${result.error}`
        );
        setIsStartingDownload(false);
        clearDownloadLock();
        return;
      }

      await consumePendingLauncherSwap(sanitizedGameName);

      // Notify webapp that download started immediately
      console.log("[Download] Download initiated! Calling notifyDownloadStart");
      notifyDownloadStart(sanitizedGameName, gameData.game);

      // Track download statistics
      try {
        await fetch(`${API_URL}/stats/download`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ game: gameData.game }),
        });
      } catch (error) {
        console.error("Failed to track download:", error);
      }

      // Listen for binary spawn errors (async, fires after handler returns)
      const removeErrorListener = window.electron.onDownloadError(errData => {
        if (errData.game === sanitizedGameName) {
          console.error("[Download] download-error received:", errData.error);
          toast.error(`Download failed: ${errData.error}`);
          setIsStartingDownload(false);
          clearDownloadLock();
          removeErrorListener();
        }
      });

      // Keep isStarting true until download actually begins
      const removeDownloadListener = window.electron.onDownloadProgress(downloadInfo => {
        console.log(
          "[Download] Progress event received:",
          downloadInfo.game,
          "Looking for:",
          sanitizedGameName
        );
        if (downloadInfo.game === sanitizedGameName) {
          console.log("[Download] Download progress detected");
          setIsStartingDownload(false);
          removeDownloadListener();
          removeErrorListener();
          // Trigger immediate sync to monitor endpoint
          forceSyncDownloads();
        }
      });

      setTimeout(() => {
        toast.success(t("download.toast.downloadStarted"));
        navigate("/downloads");
      }, 2500);
    } catch (error) {
      console.error("Download failed:", error);
      toast.error(t("download.toast.downloadFailed"));
      setIsStartingDownload(false);
      clearDownloadLock();
    }
  }

  useEffect(() => {
    const checkDevMode = async () => {
      const isDevMode = await window.electron.isDev();
      setIsDev(isDevMode);
    };
    checkDevMode();
  }, []);

  const browserDirectUrl = useRef(null);
  const handledBrowserRequest = useRef(null);
  useEffect(() => {
    const receive = async request => {
      if (!request?.url || handledBrowserRequest.current === request.id) return;
      handledBrowserRequest.current = request.id;
      browserDirectUrl.current = request.url;
      setInputLink(request.url);
      setIsValidLink(true);
      await whereToDownloadRef.current(request.url);
    };
    if (state?.browserDownload) {
      void receive(state.browserDownload).catch(() =>
        toast.error(t("download.toast.downloadFailed"))
      );
      navigate(location.pathname, {
        replace: true,
        state: { ...state, browserDownload: undefined },
      });
    }
  }, [state, location.pathname, navigate, t]);

  // Intercepted download URL listener effect - handles downloads captured from the
  // external browser window used for Buzzheavier/SteamRIP referrer spoofing.
  // This intentionally does not gate on providerPatterns; if the API patterns fail
  // to load, we fall back to the local fallback patterns so the download still
  // starts automatically.
  useEffect(() => {
    let isMounted = true;

    const handler = async (event, url) => {
      if (!url?.startsWith("ascendara://") || !isMounted) {
        return;
      }

      try {
        const encodedUrl = url.replace("ascendara://", "");
        const decodedUrl = decodeURIComponent(encodedUrl);
        const cleanUrl = decodedUrl.endsWith("/") ? decodedUrl.slice(0, -1) : decodedUrl;

        if (cleanUrl === lastProcessedUrl) {
          console.log("Ignoring duplicate intercepted URL:", cleanUrl);
          return;
        }
        setLastProcessedUrl(cleanUrl);

        console.log("Handling intercepted download URL:", cleanUrl);
        if (!isValidURL(cleanUrl)) {
          toast.error(t("download.toast.invalidLink"));
          return;
        }
        // Hosts like FileDitch hand the file out from rotating domains, so a link
        // that matches no provider still downloads under the selected one
        const provider = VERIFIED_PROVIDERS.find(p =>
          matchesProvider(cleanUrl, p, providerPatterns)
        );
        // Another game was opened meanwhile: go back to the one this link is for
        const requested = magicLinkGameRef.current;
        magicLinkGameRef.current = null;
        if (requested && requested.game !== shownGameRef.current?.game) {
          pendingHandoff.current = { game: requested, url: cleanUrl, provider };
          navigate("/download", { state: { gameData: requested } });
          return;
        }
        if (provider) setSelectedProvider(provider);
        setInputLink(cleanUrl);
        setIsValidLink(true);
        setLinkStage(stage => (stage ? "starting" : stage));
        await whereToDownloadRef.current(cleanUrl);
      } catch (error) {
        console.error("Error handling intercepted download URL:", error);
        toast.error(t("download.toast.invalidProtocolUrl"));
      } finally {
        setLinkStage(null);
      }
    };

    const unsubscribe = window.electron.onInterceptedDownloadUrl(handler);
    return () => {
      isMounted = false;
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const removeListener = window.electron.onExternalWindowBlocked(() => {
      setShowProviderBlockedDialog(true);
    });
    return () => removeListener && removeListener();
  }, []);

  useEffect(() => {
    const removeListener = window.electron.onExternalWindowProgress(
      ({ stage, endsAt }) => {
        // Only while a hidden-window download is still being worked on
        setLinkStage(current => (current ? stage : current));
        if (stage === "countdown") setCountdownEndsAt(endsAt);
      }
    );
    return () => removeListener && removeListener();
  }, []);

  useEffect(() => {
    setTimemachineSetting(settings.showOldDownloadLinks);
  }, [settings.showOldDownloadLinks]);

  useEffect(() => {
    window.scrollTo(0, 0);
    checkDownloadPath();
    if (!gameData) return;
    let cancelled = false;

    const applyPrepared = prepared => {
      setArtworkOverride(prepared.override);
      setCoverGridUrl(prepared.coverGridUrl);
      setCachedImage(prepared.cachedImage);
      setArtworkReady(true);
      setSteamData(prepared.steamData);
      setSteamError(prepared.steamFailed ? STEAM_LOOKUP_FAILED : null);
      setSteamLoading(false);
    };

    const startProgressiveFallback = () => {
      const steamAppId = steamService.normalizeSteamAppId(gameData.steamAppId);
      const speculativePortraitUrl = steamAppId
        ? steamService.formatImageUrl(
            `https://cdn.cloudflare.steamstatic.com/steam/apps/${steamAppId}/library_600x900.jpg`,
            "cover_big"
          )
        : null;
      loadProgressively({ skipCachedOverrideRefresh: true });
      const inflight = gamePagePreparer.pending(gameData);
      if (inflight) {
        inflight.then(prepared => {
          if (cancelled || !prepared) return;
          setCoverGridUrl(prev =>
            prev === speculativePortraitUrl
              ? prepared.coverGridUrl
              : prev || prepared.coverGridUrl
          );
        });
      }
    };

    // Usually ready already: the card that opened this page prepared it
    const ready = gamePagePreparer.peek(gameData);
    if (ready) {
      applyPrepared(ready);
      setPagePrepared(true);
      return;
    }
    // If the opening card already waited out PREPARE_TIMEOUT_MS, render
    // progressively immediately instead of blocking for a second timeout cycle.
    if (gamePagePreparer.hasTimedOut(gameData)) {
      setPagePrepared(true);
      startProgressiveFallback();
      return () => {
        cancelled = true;
      };
    }
    // Opened from somewhere that didn't prepare it: hold the page until it's
    // ready, falling back to loading in place if that takes too long
    setPagePrepared(false);
    gamePagePreparer.prepare(gameData).then(prepared => {
      if (cancelled) return;
      if (prepared) {
        applyPrepared(prepared);
      } else {
        startProgressiveFallback();
      }
      setPagePrepared(true);
    });

    function loadProgressively({ skipCachedOverrideRefresh = false } = {}) {
      const usesOverrides = !!(gameData?.gameID && !gameData.privateSource);
      const cachedOverride = usesOverrides
        ? artworkOverrideService.peek(gameData.gameID)
        : null;
      setArtworkOverride(cachedOverride || null);
      setCoverGridUrl(cachedOverride?.gridUrl || null);
      setArtworkReady(!usesOverrides || cachedOverride !== undefined);

      const loadCachedImage = async () => {
        if (gameData?.imgID) {
          const image = await imageCacheService.getImage(gameData.imgID);
          if (!cancelled) setCachedImage(image);
          return;
        }
        // Fallback: custom-source games (no imgID) -> resolve SteamGrid cover by name
        if (gameData?.game) {
          const peeked = steamGridImageService.peek(gameData.game);
          if (peeked) {
            if (!cancelled) setCachedImage(steamGridImageService.pickUrl(peeked, "hero"));
            return;
          }
          const assets = await steamGridImageService.getAssets(gameData.game);
          if (!cancelled) setCachedImage(steamGridImageService.pickUrl(assets, "hero"));
        }
      };
      // Resolve a portrait cover (600x900) for the detail-page cover slot.
      // Approved overrides win; otherwise prefer cached SGDB cover, Steam's
      // official portrait cover when steamAppId is known, or SGDB getCover().
      const loadCoverGrid = async () => {
        if (!gameData?.game) return;
        const steamAppId = steamService.normalizeSteamAppId(gameData.steamAppId);
        if (usesOverrides) {
          if (skipCachedOverrideRefresh && cachedOverride !== undefined) {
            if (cachedOverride?.gridUrl) return;
          } else {
            // Refreshes the cached answer too, so newly approved fixes show up
            const override = await artworkOverrideService.fetch(gameData.gameID);
            if (cancelled) return;
            setArtworkOverride(override);
            setArtworkReady(true);
            if (override?.gridUrl) {
              setCoverGridUrl(override.gridUrl);
              return;
            }
            if (cachedOverride?.gridUrl) setCoverGridUrl(null);
          }
        }
        const cachedSgdb = steamGridImageService.peekCover?.(gameData.game);
        if (cachedSgdb) {
          if (!cancelled) setCoverGridUrl(cachedSgdb);
          return;
        }
        if (steamAppId) {
          const portraitUrl = steamService.formatImageUrl(
            `https://cdn.cloudflare.steamstatic.com/steam/apps/${steamAppId}/library_600x900.jpg`,
            "cover_big"
          );
          if (!cancelled) setCoverGridUrl(portraitUrl);
          return;
        }
        try {
          const cover = await steamGridImageService.getCover(gameData.game);
          if (!cancelled && cover) {
            setCoverGridUrl(cover);
          }
        } catch (e) {
          // Silent: Steam cover fallback renders automatically
        }
      };
      if (gameData.game) fetchSteamData(gameData.game, gameData.steamAppId);
      loadCoverGrid();
      loadCachedImage();
    }

    return () => {
      cancelled = true;
    };
  }, [gameData, navigate]);

  useEffect(() => {
    const savedPreference = localStorage.getItem("useAscendara");
    if (savedPreference !== null) {
      setUseAscendara(JSON.parse(savedPreference));
    }
  }, []);

  const checkDownloadPath = async () => {
    try {
      if (!settings.downloadDirectory) {
        setShowNoDownloadPath(true);
      }
    } catch (error) {
      console.error("Error getting settings:", error);
    }
  };
  const handleInputChange = async e => {
    const newLink = e.target.value;
    setInputLink(newLink);

    if (newLink.trim() === "") {
      setIsValidLink(true);
      return;
    }

    // Try to detect provider from URL if none selected
    if (!selectedProvider) {
      const provider = VERIFIED_PROVIDERS.find(p =>
        matchesProvider(newLink, p, providerPatterns)
      );
      if (provider) setSelectedProvider(provider);
    }

    setIsValidLink(isValidURL(newLink));
  };

  useEffect(() => {
    const handleKeyDown = event => {
      // This page can stay mounted while hidden (e.g. behind the persistent
      // Search page), so only react to Escape while /download is the active route.
      // An open dialog takes the Escape for itself
      const dialogOpen = document.querySelector('[role="dialog"], [role="alertdialog"]');
      if (event.key === "Escape" && location.pathname === "/download" && !dialogOpen) {
        handleBack();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [navigate, location.pathname]);

  const openBrowserLink = async ({ link, needsReferrerSpoofing, autoDownload }) => {
    if (autoDownload) {
      // The page is handled in a hidden window; only shown if it needs the user
      setLinkStage("opening");
      magicLinkGameRef.current = downloadGameData;
      let intercepted = false;
      try {
        const result = await window.electron.openURL(link, {
          referrer: "https://steamrip.com/",
          autoDownload: true,
        });
        intercepted = result?.status === "intercepted";
        if (result?.status === "shown") {
          toast.info(t("download.downloadOptions.buzzheavierReminder"));
        }
      } finally {
        // An intercepted link moves on to "starting", cleared once it's handed off
        if (!intercepted) {
          setLinkStage(null);
          magicLinkGameRef.current = null;
        }
      }
      return;
    }
    if (needsReferrerSpoofing) {
      return window.electron.openURL(link, { referrer: "https://steamrip.com/" });
    }
    return window.electron.openURL(link);
  };

  const handleCopyLink = async () => {
    let link = downloadLinks[selectedProvider][0].startsWith("//")
      ? `https:${downloadLinks[selectedProvider][0]}`
      : downloadLinks[selectedProvider][0];
    await navigator.clipboard.writeText(link);
    setShowCopySuccess(true);
    setTimeout(() => setShowCopySuccess(false), 1000);
  };

  const handleOpenInBrowser = async () => {
    let link = downloadLinks[selectedProvider][0].startsWith("//")
      ? `https:${downloadLinks[selectedProvider][0]}`
      : downloadLinks[selectedProvider][0];

    const autoDownload = isMagicLink(selectedProvider, link);
    // The referrer opens the page in Ascendara's own window, which blocks ads
    // and hands the file to Ascendara
    const needsReferrerSpoofing =
      autoDownload || opensInAppWindow(selectedProvider, link);

    const browserLink = { link, needsReferrerSpoofing, autoDownload };

    // MegaDB resolves without any window; the window is only a fallback
    if (/megadb\.(?:net|xyz)/i.test(link)) {
      setLinkStage("opening");
      let result;
      try {
        result = await window.electron.resolveMegaDbLink(link);
      } catch (error) {
        result = { error: error.message };
      }
      if (result?.url) {
        setLinkStage("starting");
        try {
          await whereToDownloadRef.current(result.url);
        } finally {
          setLinkStage(null);
        }
        return;
      }
      console.warn("MegaDB link not resolved, opening its page:", result?.error);
      await openBrowserLink(browserLink);
      return;
    }

    await openBrowserLink(browserLink);
  };

  const handleShareLink = async () => {
    const shareLink = `https://ascendara.app/game/${gameData.gameID}`;
    await navigator.clipboard.writeText(shareLink);
    setShowShareCopySuccess(true);
    setTimeout(() => setShowShareCopySuccess(false), 2000);
  };

  const downloadLinks = downloadGameData?.download_links || {};
  const hasProviders = Object.keys(downloadLinks).length > 0;
  // On Ascendara's index, no links of any kind (not just none usable with the
  // current settings) means the files were taken down because they stopped working
  const filesUnavailable =
    settings.gameSource !== "fitgirl" &&
    !isExternalSourcesMode &&
    !Object.values(downloadLinks).some(
      links =>
        Array.isArray(links) &&
        links.some(link => typeof link === "string" && link.trim().length > 0)
    );

  // A torrent-only game keeps its torrent option without a torrent route, so
  // the panel can explain how to download it instead of showing nothing
  const torrentOnlyGame = !Object.entries(downloadLinks).some(
    ([provider, links]) =>
      provider !== "torrent" &&
      Array.isArray(links) &&
      links.some(link => typeof link === "string" && link.length > 0)
  );

  const providers = hasProviders
    ? Object.entries(downloadLinks)
        .filter(([provider, links]) => {
          if (!Array.isArray(links)) return false;
          if (links.length === 0) return false;
          const hasValidLink = links.some(
            link => typeof link === "string" && link.length > 0
          );
          if (!hasValidLink) return false;
          if (provider === "torrent") {
            return canDownloadTorrentLinks(links, settings) || torrentOnlyGame;
          }
          return true;
        })
        .map(([provider]) => provider)
    : [];

  console.log("Final Available Providers:", providers);

  useEffect(() => {
    if (downloadGameData?.download_links) {
      const availableProviders = Object.keys(downloadGameData.download_links).filter(
        provider => downloadGameData.download_links[provider]?.length > 0
      );
      const ddlProviders = availableProviders.filter(p => p !== "torrent");
      const supportedDebridProvider = ddlProviders.find(provider => {
        const links = downloadGameData.download_links[provider];
        const link = Array.isArray(links)
          ? links.find(value => typeof value === "string" && value.trim())
          : links;
        return debrid.canUseForHost(settings, provider, link, debridHosts);
      });

      if (ddlProviders.includes("gofile")) {
        setSelectedProvider("gofile");
      } else if (ddlProviders.includes("buzzheavier")) {
        setSelectedProvider("buzzheavier");
      } else if (supportedDebridProvider) {
        setSelectedProvider(supportedDebridProvider);
      } else if (ddlProviders.length > 0) {
        setSelectedProvider(ddlProviders[0]);
      } else if (
        canDownloadTorrentLinks(downloadGameData.download_links.torrent, settings)
      ) {
        setSelectedProvider("torrent");
      } else if (availableProviders.includes("torrent")) {
        // No torrent route yet: the panel explains how to set one up
        setSelectedProvider("torrent");
      } else {
        setSelectedProvider("");
      }
    } else {
      setSelectedProvider("");
    }
  }, [downloadGameData, settings, debridHosts]);

  // A Magic Link file link for a game opened again after the user moved on: once
  // that game is back on screen, select the link's host over the default one...
  useEffect(() => {
    const handoff = pendingHandoff.current;
    if (!handoff || downloadGameData?.game !== handoff.game.game) return;
    pendingHandoff.current = null;
    if (handoff.provider) setSelectedProvider(handoff.provider);
    setInputLink(handoff.url);
    setIsValidLink(true);
    setHandoffUrl(handoff.url);
  }, [downloadGameData]);

  // ...then start it on the next render, which sees that host and link
  useEffect(() => {
    if (!handoffUrl) return;
    setHandoffUrl(null);
    void whereToDownloadRef.current(handoffUrl);
  }, [handoffUrl]);

  // The hero follows the selected source for its version, badges and stats
  // while the Steam description, reviews, views and artwork stay official.
  const downloadSource = gameSource(downloadGameData, settings);
  const isExternalSource = !!downloadSource && !downloadSource.official;
  // An external source carrying the exact same version shares the official
  // build remarks
  const sameVersionAsOfficial =
    isExternalSource &&
    !!downloadGameData?.version &&
    downloadGameData.version === gameData?.version;

  if (gameData && gameData.game) {
    gameData.game = sanitizeGameName(gameData.game);
  }
  if (downloadGameData && downloadGameData !== gameData && downloadGameData.game) {
    downloadGameData.game = sanitizeGameName(downloadGameData.game);
  }

  if (!gameData) {
    return (
      <div className="container mx-auto max-w-7xl p-6">
        <AlertDialog variant="destructive">
          <AlertDialogDescription>
            {t("download.toast.noGameData")}
          </AlertDialogDescription>
        </AlertDialog>
      </div>
    );
  }

  // Which download flow the panel shows for the selected provider
  const selectedLinks = downloadLinks[selectedProvider];
  const selectedHostUrl = Array.isArray(selectedLinks)
    ? selectedLinks.find(link => typeof link === "string" && link.trim())
    : selectedLinks;
  const pickedHostDebrid = debrid.getPickedHostProvider(
    settings,
    debridPick,
    selectedProvider,
    selectedHostUrl,
    debridHosts
  );
  const pickedTorrentDebrid = debrid.getPickedTorrentProvider(settings, debridPick);
  const selectedDebridProvider = pickedHostDebrid.supported
    ? pickedHostDebrid.provider
    : null;
  // With "No debrid" the host still counts as debrid-capable, as the old toggle did
  const defaultHostDebrid =
    debridPick === "none"
      ? debrid.getHostProvider(settings, selectedProvider, selectedHostUrl, debridHosts)
      : null;
  const debridAvailable = Boolean(selectedDebridProvider || defaultHostDebrid);
  const debridPickOptions = debrid.getPickerOptions(settings).map(id => ({
    id,
    name: debrid.getProvider(id)?.name || id,
  }));
  const downloadMode =
    settings.gameSource === "fitgirl" && downloadGameData.torrentLink
      ? "fitgirl"
      : selectedProvider === "torrent"
        ? "torrent"
        : debridAvailable ||
            seamlessProviders.includes(selectedProvider) ||
            MAGIC_LINK_PROVIDERS.includes(selectedProvider)
          ? "seamless"
          : "manual";
  const activeTorrentLinks =
    downloadMode === "fitgirl"
      ? [downloadGameData.torrentLink].filter(isTorrentLink)
      : downloadMode === "torrent"
        ? (Array.isArray(selectedLinks) ? selectedLinks : [selectedLinks]).filter(
            isTorrentLink
          )
        : [];
  const cloudTorrentAvailable =
    pickedTorrentDebrid.supported &&
    Boolean(pickedTorrentDebrid.provider) &&
    activeTorrentLinks.some(isMagnetLink);

  // Approved correction or a verified game means the artwork is known to be right
  const artworkVerified = !!artworkOverride || isVerified;

  const rawProviderLink = downloadLinks[selectedProvider]?.[0];
  const providerLink = rawProviderLink?.startsWith("//")
    ? `https:${rawProviderLink}`
    : rawProviderLink;

  const steamCover = steamData?.cover
    ? steamService.formatImageUrl(steamData.cover.url, "cover_big")
    : null;
  const bannerImage =
    artworkOverride?.heroUrl ||
    (steamData?.screenshots?.[0]
      ? steamService.formatImageUrl(steamData.screenshots[0].url, "screenshot_huge")
      : cachedImage);

  if (!pagePrepared) {
    return (
      <div className="mx-auto flex min-h-[60vh] w-full max-w-7xl flex-col items-center justify-center gap-4 pb-8 pt-4 fade-in">
        <div className="relative flex h-14 w-14 items-center justify-center">
          <div className="absolute inset-0 animate-ping rounded-full bg-primary/15" />
          <div className="relative flex h-14 w-14 items-center justify-center rounded-full bg-primary/10">
            <Loader className="h-6 w-6 animate-spin text-primary" />
          </div>
        </div>
        <div className="text-center">
          <p className="text-base font-semibold text-foreground">
            {t("download.preparingGame")}
          </p>
          <p className="mt-1 max-w-sm truncate text-sm text-muted-foreground">
            {sanitizeText(gameData.game)}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-7xl pb-8 pt-4 fade-in">
      <DownloadToolbar
        onBack={handleBack}
        isFavorite={isFavorite}
        onToggleFavorite={handleToggleFavorite}
        isPlayLater={isPlayLater}
        onTogglePlayLater={handlePlayLater}
        canShare={!!gameData.gameID}
        shareCopied={showShareCopySuccess}
        onShare={handleShareLink}
        canReport={settings.gameSource !== "fitgirl"}
        artwork={
          gameData.gameID && artworkReady
            ? {
                verified: artworkVerified,
                approved: !!artworkOverride,
                gameVerified: isVerified,
                submitted: hasCorrectedArtwork(gameData),
              }
            : null
        }
        onFixArtwork={() => setShowArtworkDialog(true)}
        reported={hasReportedGame(gameData)}
        onReport={() => setShowReportDialog(true)}
      />

      <div className="space-y-6">
        <DownloadNotices
          showRetryExtraction={!!retainedDownload}
          retryingExtraction={retryingExtraction}
          onRetryExtraction={handleRetryRetainedExtraction}
          isGameInstalled={isGameInstalled}
          onGoToLibrary={() => navigate("/library")}
          showAntivirusWarning={
            gameData.online &&
            !settings.excludeFolders &&
            !antivirusWarningDismissed &&
            window.electron.getPlatform() === "win32"
          }
          onEnableProtection={handleEnableProtection}
          onDismissAntivirusWarning={handleDismissAntivirusWarning}
          olderVersion={
            latestGameData
              ? { version: gameData.version, latest: latestGameData.version }
              : null
          }
          onBackToLatest={handleBackToLatest}
          onOpenTimemachine={() => setShowTimemachineSelection(true)}
        />

        {/* Game on the left, everything needed to download it on the right */}
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px] lg:grid-rows-[auto_1fr]">
          <div className="min-w-0 lg:col-start-1">
            <DownloadHero
              gameData={downloadGameData}
              bannerImage={artworkReady ? bannerImage : null}
              coverImage={artworkReady ? coverGridUrl || steamCover : null}
              coverFallback={steamCover}
              artworkLoading={!artworkReady}
              isVerified={isVerified && !isExternalSource}
              onShowVerified={() => setShowVerifiedDialog(true)}
              gameRating={gameRating}
              viewCount={viewCount}
              hasWrittenReviews={
                writtenReviews.gameID === gameData.gameID && writtenReviews.count > 0
              }
              onReadReviews={() =>
                reviewsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
              }
              steamRating={steamData?.rating ? (steamData.rating / 10).toFixed(1) : null}
              releaseDate={steamData?.release_date}
              hltbData={hltbData}
              showTimemachine={
                !isExternalSource &&
                timemachineSetting &&
                (!!gameData.hasHistory || !gameService.indexTracksHistory())
              }
              onOpenTimemachine={() => setShowTimemachineSelection(true)}
              source={downloadSource}
              showReleaseTags={!isExternalSource}
              buildSourceGameData={sameVersionAsOfficial ? gameData : downloadGameData}
            />
          </div>

          <aside className="min-w-0 space-y-6 lg:col-start-2 lg:row-span-2 lg:row-start-1">
            {macCompat && (
              <section
                className={`space-y-2 rounded-xl p-5 shadow ${macCompat.downloadWarning ? "bg-red-500/5" : "bg-card"}`}
              >
                <div className="flex items-center gap-2">
                  <Wine className="h-4 w-4 text-primary" />
                  <span className="text-sm font-medium">
                    {t("settings.macCompat.gameTitle")}
                  </span>
                </div>
                <HighballCompatibility compat={macCompat} />
              </section>
            )}
            <SourceSwitcher
              entries={sourceEntries}
              current={selectedSourceEntry || gameData}
              onSelect={handleSourceSelect}
            />
            <TorznabResults
              gameName={gameData.game}
              current={selectedSourceEntry}
              onSelect={(result, magnet) =>
                handleSourceSelect(torznabEntry(gameData, result, magnet))
              }
              onSendUsenet={handleSendUsenet}
            />
            <DownloadPanel
              mode={downloadMode}
              gameData={downloadGameData}
              settings={settings}
              providers={providers}
              filesUnavailable={filesUnavailable}
              selectedProvider={selectedProvider}
              onProviderChange={setSelectedProvider}
              debridProvider={
                downloadMode === "fitgirl" || downloadMode === "torrent"
                  ? pickedTorrentDebrid.provider
                  : selectedDebridProvider || defaultHostDebrid
              }
              debridAvailable={debridAvailable}
              cloudTorrent={cloudTorrentAvailable}
              magnetAvailable={activeTorrentLinks.some(isMagnetLink)}
              debridPick={debridPick}
              debridPickOptions={debridPickOptions}
              onDebridPickChange={setDebridPick}
              debridPickUnsupported={
                downloadMode === "fitgirl" || downloadMode === "torrent"
                  ? !pickedTorrentDebrid.supported
                  : !pickedHostDebrid.supported
              }
              isStartingDownload={isStartingDownload}
              linkStage={linkStage}
              countdownEndsAt={countdownEndsAt}
              isDev={isDev}
              providerLink={providerLink}
              showCopySuccess={showCopySuccess}
              onCopyLink={handleCopyLink}
              onOpenInBrowser={handleOpenInBrowser}
              useAscendara={useAscendara}
              onUseAscendaraChange={checked => {
                setUseAscendara(checked);
                localStorage.setItem("useAscendara", JSON.stringify(checked));
              }}
              inputLink={inputLink}
              onInputChange={handleInputChange}
              isValidLink={isValidLink}
              onDownload={() => whereToDownload()}
              canRetryBrowserLink={!!browserDirectUrl.current}
              onRetryBrowserLink={() => whereToDownload(browserDirectUrl.current)}
              showBrowserDownloadTip={showBrowserDownloadTip}
              onBrowserDownloadTipChange={show => {
                setShowBrowserDownloadTip(show);
                if (show) {
                  localStorage.removeItem("browser-download-tip-dismissed");
                } else {
                  localStorage.setItem("browser-download-tip-dismissed", "true");
                }
              }}
            />
            {!isExternalSource && !filesUnavailable && (
              <InstallGuide lines={installGuide(downloadGameData)} />
            )}
            {!isExternalSource && !filesUnavailable && (
              <OtherFiles
                files={otherFiles(sourceGameData)}
                selected={selectedFile}
                onSelect={file => setFilePick(file && { from: sourceGameData, file })}
                onOpenLink={link => window.electron.openURL(link)}
                disabled={!!linkStage || isStartingDownload}
              />
            )}
            <SystemRequirements
              minReqs={gameData.minReqs}
              gameName={gameData.game}
              steamData={steamData}
              steamAppId={gameData.steamAppId}
              downloadSize={parseSize(gameData.size)}
              downloadDirectory={settings.downloadDirectory}
            />
            {isDev && (
              <DevArtworkPreview
                key={downloadGameData.gameID || downloadGameData.game}
                gameName={sanitizeText(downloadGameData.game)}
                gameID={downloadGameData.gameID}
                imgID={downloadGameData.imgID}
                browserAssetGameId={downloadGameData.browserAssetGameId}
              />
            )}
            <ProtonDbCard
              steamAppId={steamData?.appid || gameData.steamAppId}
              controllerSupport={steamData?.controller_support}
            />
            <AscendPerks
              gameName={gameData.game}
              isAuthenticated={isAuthenticated}
              hasAccess={!!userData?.ascendSubscription?.active || hasAscendAccess}
              supportsModManaging={supportsModManaging}
              supportsFlingTrainer={supportsFlingTrainer}
              supportsAutoUpdates={
                providers.some(p => seamlessProviders.includes(p)) &&
                !isExternalSourcesMode
              }
              onGetAscend={() => navigate("/ascend")}
              onBrowseMods={
                hasAscendAccess && nexusGameData?.domainName
                  ? () => setShowModsBrowser(true)
                  : undefined
              }
            />
          </aside>

          <div className="min-w-0 space-y-6 lg:col-start-1">
            <GameOverview
              gameData={gameData}
              steamData={steamData}
              steamLoading={steamLoading}
              steamError={steamError}
              onSteamRetry={() => fetchSteamData(gameData.game)}
            />
            <GameReviews
              key={gameData.gameID}
              gameID={gameData.gameID}
              onRating={setGameRating}
              onReviewCount={setWrittenReviews}
              sectionRef={reviewsRef}
            />
          </div>
        </div>
      </div>

      {/* Dialogs */}
      <Dialog open={showModsBrowser} onOpenChange={setShowModsBrowser}>
        <DialogContent className="max-h-[85vh] max-w-5xl overflow-y-auto bg-card p-0 pt-8">
          <DialogTitle className="sr-only">{t("gameScreen.modsTitle")}</DialogTitle>
          <ModsSection {...nexusMods.sectionProps} />
        </DialogContent>
      </Dialog>
      <ModDetailsDialog {...nexusMods.detailsProps} />

      <ReportGameDialog
        open={showReportDialog}
        onOpenChange={setShowReportDialog}
        gameData={gameData}
        useV2={!!(settings.usingLocalIndex && gameData.gameID)}
        onFixArtwork={
          gameData.gameID && !artworkVerified && !hasCorrectedArtwork(gameData)
            ? () => {
                setShowReportDialog(false);
                setShowArtworkDialog(true);
              }
            : undefined
        }
      />

      {gameData.gameID && (
        <ArtworkCorrectionDialog
          open={showArtworkDialog}
          onOpenChange={setShowArtworkDialog}
          gameData={gameData}
        />
      )}

      <Dialog
        open={!!pendingCompatDownload}
        onOpenChange={open => !open && setPendingCompatDownload(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("settings.macCompat.db.confirmTitle")}</DialogTitle>
            <DialogDescription>
              {macCompat?.downloadWarning &&
                t(`settings.macCompat.db.warning.${macCompat.downloadWarning}`)}
            </DialogDescription>
          </DialogHeader>
          <HighballCompatibility compat={macCompat} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingCompatDownload(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                const args = pendingCompatDownload;
                compatAcknowledgedRef.current = true;
                setPendingCompatDownload(null);
                handleDownload(...args);
              }}
            >
              {t("settings.macCompat.db.downloadAnyway")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <TimemachineDialog
        gameData={gameData}
        latestGameData={latestGameData || gameData}
        onVersionSelect={handleTimemachineSelect}
        open={showTimemachineSelection}
        onOpenChange={setShowTimemachineSelection}
      />

      <VerifiedDialog open={showVerifiedDialog} onOpenChange={setShowVerifiedDialog} />

      <ProviderBlockedDialog
        open={showProviderBlockedDialog}
        onOpenChange={setShowProviderBlockedDialog}
      />

      <NoDownloadPathDialog
        open={showNoDownloadPath}
        onOpenChange={setShowNoDownloadPath}
        onGoToSettings={() => {
          setShowNoDownloadPath(false);
          navigate("/settings");
        }}
      />

      <UpdateDialog
        open={showUpdatePrompt}
        onOpenChange={setShowUpdatePrompt}
        gameName={gameData.game}
        onConfirm={() => {
          setShowUpdatePrompt(false);
          handleDownload(pendingDirectUrl.current);
        }}
      />

      <SelectPathDialog
        open={showSelectPath}
        onOpenChange={setShowSelectPath}
        defaultDirectory={settings.downloadDirectory}
        additionalDirectories={settings.additionalDirectories}
        game={gameData}
        onSelect={dirIndex => {
          handleDownload(pendingDirectUrl.current, dirIndex);
          setShowSelectPath(false);
        }}
      />

      <ExistingInstallDialog
        prompt={existingInstall}
        directories={installDirectories}
        busy={isResolvingConflict}
        gameName={gameData.game}
        onDirChange={dir => setExistingInstall(prev => prev && { ...prev, dir })}
        onConfirm={resolveExistingInstall}
        onGoToLibrary={() => {
          setExistingInstall(null);
          navigate("/library");
        }}
        onDismiss={() => setExistingInstall(null)}
      />

      <QueueDialog
        open={showQueuePrompt}
        onOpenChange={setShowQueuePrompt}
        isAuthenticated={isAuthenticated}
        behindPaused={queueBehindPaused}
        onCancel={() => {
          setShowQueuePrompt(false);
          setPendingDownloadData(null);
        }}
        onAddToQueue={() => {
          if (pendingDownloadData) {
            addToQueue(pendingDownloadData);
            toast.success(t("download.toast.downloadQueued"));
          }
          setShowQueuePrompt(false);
          setPendingDownloadData(null);
        }}
        onStartNow={() => {
          setShowQueuePrompt(false);
          if (pendingDownloadData) {
            // The existing-install check already ran before the queue prompt
            handleDownload(
              pendingDownloadData.directUrl,
              pendingDownloadData.dir,
              true,
              true
            );
          }
          setPendingDownloadData(null);
        }}
      />
    </div>
  );
}
