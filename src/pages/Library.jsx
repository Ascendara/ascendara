import { useLibraryConflicts } from "@/hooks/useLibraryConflicts";
import ProfileImage, { getInitial } from "@/components/ProfileImage";
import {
  libraryInstallKey,
  reconcileFolderItems,
  toFolderMember,
} from "@/lib/libraryConflicts";
import LibraryConflictDialog from "@/components/LibraryConflictDialog";
import DeleteSavesOption from "@/components/DeleteSavesOption";
import {
  normalizeGameName,
  getGameDisplayName,
  getLibraryIdentityKey,
} from "@/lib/libraryGames";
import { useLibraryBackupStore } from "@/services/library/libraryBackupStore";
import React, { useState, useEffect, useRef, useCallback, useMemo, memo } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import "@/components/ui/switch";
import "@/components/ui/label";
import { useLanguage } from "@/context/LanguageContext";
import { useLibrarySearch } from "@/hooks/useLibrarySearch";
import {
  Plus,
  EyeOff,
  FolderOpen,
  ExternalLink,
  HardDrive,
  Gamepad2,
  Gift,
  Search as SearchIcon,
  AlertTriangle,
  Heart,
  SquareLibrary,
  Tag,
  Loader,
  Import,
  CheckSquareIcon,
  CircleHelp,
  ArrowUpAZ,
  ArrowDownAZ,
  ImageUp,
  FolderPlus,
  ChevronDown,
  Cloud,
  CloudDownload,
  CloudUpload,
  Clock,
  DollarSign,
  ArrowDown,
  Play,
  Trash2,
  Sparkles,
  MessageSquareText,
  TriangleAlert,
  Timer,
  HardDriveDownload,
  Star,
  SlidersHorizontal,
  GripVertical,
  Download,
  History,
  RotateCcw,
  CheckCircle2,
  PlayCircle,
  Bookmark,
  LayoutGrid,
  List as ListIcon,
  ChevronRight,
  Wrench,
  PanelLeft,
  Info,
  X,
  Store,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { displayPlayTime, lastPlayedTime } from "@/lib/playTime";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogCancel,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import "@/components/ui/separator";
import {
  TooltipProvider,
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip";
import gameService from "@/services/games/gameService";
import imageCacheService from "@/services/images/imageCacheService";
import { safeSetItem } from "@/services/games/gameInfoCacheService";
import { toast } from "sonner";
import { useLocation, useNavigate } from "react-router-dom";
import steamService from "@/services/games/gameInfoService";
import { useSettings } from "@/context/SettingsContext";
import { blockGamePageNavigation, gamePagesDisabled } from "@/lib/gamePageAccess";
import { visibleCategories } from "@/lib/matureContent";
import { useAuth } from "@/context/AuthContext";
import {
  getCloudLibrary,
  getGameAchievements,
  syncCloudLibrary,
  syncGameAchievements,
  verifyAscendAccess,
  getFriendsList,
  deleteCloudGame,
} from "@/services/firebase/firebaseService";
import { syncFavoritesNow } from "@/services/cloud/favoritesCloudSync";
import { syncCollectionsNow } from "@/services/cloud/collectionsCloudSync";
import { restoreGameAchievementsFromCloud } from "@/services/cloud/achievementsCloudSync";
import { calculateLibraryValue } from "@/services/integrations/cheapsharkService";
import { getDownloadQueue } from "@/services/downloads/downloadQueueService";
import { normalizeDriveTotals } from "@/services/app/systemHealthService";

import ImportGamesDialog from "@/components/ImportGamesDialog";
import StoreAccountsDialog from "@/components/StoreAccountsDialog";
import WishlistTab from "@/components/WishlistTab";
import ImportFromLaunchersDialog from "@/components/ImportFromLaunchersDialog";
import CollectionGameCard from "@/components/CollectionGameCard";
import StoreOwnedGameCard from "@/components/StoreOwnedGameCard";
import DeferredLibraryCard from "@/components/DeferredLibraryCard";
import { useStoreLibrary } from "@/hooks/useStoreLibrary";
import { storeGameKey, storeLibraryEntries, storeNames } from "@/lib/storeLibrary";
import {
  collectionEntries,
  collectionSource,
  gameSource,
  LIBRARY_SOURCES,
  hasGameFolder,
  isInstalledGame,
  isUninstalledEntry,
  resolveFolderItems,
  markPlayLaterDownload,
  pruneInstalledPlayLater,
  readCollectionDisplay,
  readLibraryTabOrder,
  readPlayLater,
  removeFromPlayLater,
  SHOW_HISTORY_KEY,
  SHOW_PLAY_LATER_KEY,
} from "@/lib/libraryCollection";
import { findRemovedGame } from "@/services/library/removedGameService";
import LibraryBackupsDialog from "@/components/LibraryBackupsDialog";
import AddDownloadDialog from "@/components/AddDownloadDialog";
import NewFolderDialog from "@/components/NewFolderDialog";
import LibraryPagesDialog from "@/components/LibraryPagesDialog";
import MoveToFolderDialog from "@/components/MoveToFolderDialog";
import FolderCard from "@/components/FolderCard";
import EditCoverDialog from "@/components/EditCoverDialog";
import { addGamesToSteam, canAddToSteam, getPlayableGames } from "@/lib/steamShortcuts";
import { DndProvider, useDrag, useDrop } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { useGameRunning } from "@/hooks/useGameRunning";
import { useLoadHold } from "@/hooks/useLoadHold";
import { holdLoad, releaseWhenDecoded } from "@/lib/loadGate";
import {
  gameImageCache,
  heroImageCache,
  logoImageCache,
  loadGameCover,
  scheduleImageTask,
  subscribeGameAssetsUpdated,
  subscribeGameCoverUpdated,
} from "@/lib/gameImageCache";
import {
  loadFolders,
  saveFolders,
  createFolder,
  addGameToFolder,
  filterGamesNotInFolders,
  renameGameInFolders,
} from "@/lib/folderManager";
import { API_URL } from "@/config/api";
import { MENU_BAR_HEIGHT_PX } from "@/lib/appChromeGeometry";

const Retro = React.lazy(() => import("./Retro"));

let libraryGamesCache = null;
// Whether the library was last on its Installed page this session
let returnToInstalled = false;

// Linux games ship as ELF binaries (often extensionless), .x86_64, .AppImage
// or a .sh wrapper; .exe stays accepted everywhere for Proton/Wine
const IS_LINUX = window.electron?.getPlatform?.() === "linux";
const GAME_EXECUTABLE_EXT_RE = /\.(exe|x86_64|x86|amd64|arm64|aarch64|bin|appimage|sh)$/i;
const executableFileName = filePath => filePath.split(/[\\/]/).pop();
const isDroppableExecutable = name => {
  if (!name) return false;
  if (/\.exe$/i.test(name)) return true;
  if (!IS_LINUX) return false;
  return GAME_EXECUTABLE_EXT_RE.test(name) || !name.includes(".");
};

// Warm the pages opened from here so the first open doesn't flash the Suspense fallback
const preloadLibraryPages = () =>
  Promise.all([import("./GameScreen"), import("./FolderView")]);

// Keep deliberately retained installs independently reachable in React.
const getLibraryCardKey = game =>
  game._storeKey ||
  (game.isFolder
    ? getLibraryIdentityKey(game)
    : `${getLibraryIdentityKey(game)}:${libraryInstallKey(game)}`) ||
  `library-item:${game?.executable || game?.path || game?.installPath || "unknown"}`;

const Library = () => {
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedGames, setSelectedGames] = useState([]);
  const [isBulkRemoving, setIsBulkRemoving] = useState(false);
  const isBulkRemovingRef = useRef(isBulkRemoving);
  isBulkRemovingRef.current = isBulkRemoving;
  useEffect(() => {
    if (!selectionMode || isBulkRemoving) return;
    const cancelSelection = event => {
      if (event.key === "Escape") {
        setSelectionMode(false);
        setSelectedGames([]);
      }
    };
    window.addEventListener("keydown", cancelSelection);
    return () => window.removeEventListener("keydown", cancelSelection);
  }, [selectionMode, isBulkRemoving]);
  const handleSelectGame = useCallback(game => {
    if (
      isBulkRemovingRef.current ||
      game._isDownloading ||
      game._isQueued ||
      (!game.isCustom && !game._isStoreOwned)
    )
      return;
    const key = getLibraryCardKey(game);
    setSelectedGames(prev =>
      prev.includes(key) ? prev.filter(g => g !== key) : [...prev, key]
    );
  }, []);

  // Store-owned entries are hidden; local custom entries are removed from disk.
  const handleBulkRemove = async () => {
    if (selectedGames.length === 0 || isBulkRemoving) return;
    setIsBulkRemoving(true);
    try {
      const selected = new Set(selectedGames);
      const storeGames = ownedStoreGames.filter(game =>
        selected.has(getLibraryCardKey(game))
      );
      if (
        storeGames.length &&
        !storeLibrary.updatePreferences({
          ...storeLibrary.preferences,
          hiddenGames: [
            ...new Set([
              ...(storeLibrary.preferences.hiddenGames || []),
              ...storeGames.map(game => storeGameKey(game.store, game.id)),
            ]),
          ],
        })
      ) {
        throw new Error("Could not save hidden store games");
      }
      for (const entry of libraryRecords.filter(
        item => item.isCustom && selected.has(getLibraryCardKey(item))
      )) {
        await window.electron.removeCustomGame(entry.game, entry);
      }
      setSelectedGames([]);
      setSelectionMode(false);
      await loadGames();
    } catch (error) {
      console.error("Bulk remove failed:", error);
      toast.error(
        t(
          "storeAccounts.display.saveError",
          "Could not save this preference. Please try again."
        )
      );
    } finally {
      setIsBulkRemoving(false);
    }
  };

  const [games, setGames] = useState(() =>
    libraryGamesCache
      ? [
          ...loadFolders(),
          ...filterGamesNotInFolders(libraryGamesCache.filter(game => !game.isFolder)),
        ]
      : []
  );
  const [libraryRecords, setLibraryRecords] = useState([]);
  const library = useLibraryConflicts(libraryRecords, () =>
    toast.error("Unable to save your library choice. Please try again.")
  );
  useEffect(() => {
    if (!libraryRecords.length) return;
    const currentFolders = loadFolders().map(folder => ({
      ...folder,
      isFolder: true,
      items: reconcileFolderItems(folder.items || [], library.games),
    }));
    saveFolders(currentFolders);
    libraryGamesCache = [...currentFolders, ...filterGamesNotInFolders(library.games)];
    setGames(libraryGamesCache);
    setFolders(currentFolders);
  }, [library.games, libraryRecords]);
  const [loading, setLoading] = useState(() => libraryGamesCache === null);
  useLoadHold(loading);
  const [isAddGameOpen, setIsAddGameOpen] = useState(false);
  const [isImportGamesOpen, setIsImportGamesOpen] = useState(false);
  const [isStoreAccountsOpen, setIsStoreAccountsOpen] = useState(false);
  const [isImportChooserOpen, setIsImportChooserOpen] = useState(false);
  const storeLibrary = useStoreLibrary();
  const [isImportingGames, setIsImportingGames] = useState(false);
  const isLibraryBackupsOpen = useLibraryBackupStore(state => state.open);
  const setIsLibraryBackupsOpen = useLibraryBackupStore(state => state.setOpen);

  useEffect(() => {
    const idle = window.requestIdleCallback || (cb => setTimeout(cb, 300));
    const cancelIdle = window.cancelIdleCallback || clearTimeout;
    const handle = idle(() => preloadLibraryPages().catch(() => {}));
    return () => cancelIdle(handle);
  }, []);

  useEffect(() => {
    let active = true;
    const unsubscribe = window.electron.onGameAssetsUpdated(async ({ game, success }) => {
      if (!success) return;
      gameImageCache.delete(game);
      heroImageCache.delete(game);
      logoImageCache.delete(game);
      try {
        const image = await window.electron.getGameImage(game, "grid");
        if (!active || !image) return;
        const dataUrl = `data:image/jpeg;base64,${image}`;
        gameImageCache.set(game, dataUrl);
        window.dispatchEvent(
          new CustomEvent("game-cover-updated", { detail: { gameName: game, dataUrl } })
        );
      } catch (error) {
        console.warn("Could not refresh imported artwork:", error);
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  const [isNewFolderOpen, setIsNewFolderOpen] = useState(false);
  const [isAddDownloadOpen, setIsAddDownloadOpen] = useState(false);
  const [isLibraryPagesOpen, setIsLibraryPagesOpen] = useState(false);
  const [gameToMove, setGameToMove] = useState(null);
  const [error, setError] = useState(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [sortOrder, setSortOrder] = useState(() => {
    const saved = localStorage.getItem("library-sortOrder");
    return saved || "asc";
  });
  const [folderPlacement, setFolderPlacement] = useState(
    () => localStorage.getItem("library-folderPlacement") || "first"
  );
  const [viewMode, setViewMode] = useState(
    () => localStorage.getItem("library-viewMode") || "grid"
  );
  useEffect(() => {
    safeSetItem("library-folderPlacement", folderPlacement);
  }, [folderPlacement]);

  useEffect(() => {
    safeSetItem("library-viewMode", viewMode);
  }, [viewMode]);
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [filters, setFilters] = useState({
    favorites: false,
    vrOnly: false,
    onlineGames: false,
    source: null,
  });
  const [collectionDisplay, setCollectionDisplay] = useState(readCollectionDisplay);
  useEffect(() => {
    safeSetItem(SHOW_PLAY_LATER_KEY, String(collectionDisplay.playLater));
    safeSetItem(SHOW_HISTORY_KEY, String(collectionDisplay.history));
  }, [collectionDisplay]);
  const [lastLaunchedGame, setLastLaunchedGame] = useState(null);
  const lastLaunchedGameRef = useRef(null);
  const [isOnWindows, setIsOnWindows] = useState(true);
  const [coverSearchQuery, setCoverSearchQuery] = useState("");
  const [coverSearchResults, setCoverSearchResults] = useState([]);
  const [isCoverSearchLoading, setIsCoverSearchLoading] = useState(false);
  const [selectedGameImage, setSelectedGameImage] = useState(null);
  const [storageInfo, setStorageInfo] = useState(null);
  const [username, setUsername] = useState(null);
  const [queuedGames, setQueuedGames] = useState([]);

  const [favorites, setFavorites] = useState(() => {
    const savedFavorites = localStorage.getItem("game-favorites");
    return savedFavorites ? JSON.parse(savedFavorites) : [];
  });
  const [gameRatings, setGameRatings] = useState(() => {
    const saved = localStorage.getItem("game-ratings");
    return saved ? JSON.parse(saved) : {};
  });
  // Personal collection status (Completed / Playing / Backlog) shown as a badge
  // on Favorites Gallery cards. Stored locally only, like ratings.
  const [gameStatuses, setGameStatuses] = useState(() => {
    const saved = localStorage.getItem("game-status");
    return saved ? JSON.parse(saved) : {};
  });
  const [favGallerySortMode, setFavGallerySortMode] = useState(
    () => localStorage.getItem("fav-gallery-sort") || "rating"
  );
  const [favGalleryGenreFilter, setFavGalleryGenreFilter] = useState("all");
  const [totalGamesSize, setTotalGamesSize] = useState(0);
  const [isCalculatingSize, setIsCalculatingSize] = useState(false);
  const [showStorageDetails, setShowStorageDetails] = useState(false);
  const [folders, setFolders] = useState(() => loadFolders());
  // Cloud-only games state
  const [cloudLibraryGames, setCloudLibraryGames] = useState([]);
  const [loadingCloudGames, setLoadingCloudGames] = useState(false);
  const [restoringGame, setRestoringGame] = useState(null);
  const [deletingCloudGame, setDeletingCloudGame] = useState(null);
  const [cloudGameImages, setCloudGameImages] = useState({});
  const [wishlistTabHidden, setWishlistTabHidden] = useState(
    () => localStorage.getItem("library-wishlist-hidden") === "true"
  );
  // Sidebar pages the user turned off from the library pages dialog
  const [hiddenSidebarTabs, setHiddenSidebarTabs] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("library-hidden-tabs") || "[]");
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  });
  // Play Later games state
  const [playLaterGames, setPlayLaterGames] = useState([]);
  // History (deleted games with preserved stats) state
  const [deletedGames, setDeletedGames] = useState([]);
  const [restoringDeletedGame, setRestoringDeletedGame] = useState(null);
  const [isSyncingLibrary, setIsSyncingLibrary] = useState(false);
  const [cloudLibraryLastSynced, setCloudLibraryLastSynced] = useState(null);
  const [gameUpdates, setGameUpdates] = useState({}); // {gameID: updateInfo}
  const [isLibraryValueOpen, setIsLibraryValueOpen] = useState(false);
  const [libraryValueData, setLibraryValueData] = useState(() => {
    const cached = localStorage.getItem("library-value-cache-v2");
    return cached ? JSON.parse(cached) : null;
  });
  const [cachedGameCount, setCachedGameCount] = useState(() => {
    return parseInt(localStorage.getItem("library-value-game-count-v2") || "0", 10);
  });
  const [isCalculatingValue, setIsCalculatingValue] = useState(false);
  const [valueProgress, setValueProgress] = useState({ current: 0, total: 0, game: "" });
  const [sidebarTabOrder, setSidebarTabOrder] = useState(readLibraryTabOrder);
  const [activeTab, setActiveTab] = useState(() => {
    const order = readLibraryTabOrder();
    const hiddenTabs = localStorage.getItem("library-hidden-tabs") || "[]";
    // Coming back from a game or folder opened on the Installed page
    if (returnToInstalled && !hiddenTabs.includes('"installed"')) return "installed";
    return (
      order.find(
        id =>
          !hiddenTabs.includes(`"${id}"`) &&
          (id !== "hiddenFolders" || loadFolders().some(folder => folder.hidden))
      ) || "all"
    );
  }); // "all" | "installed" | "favoritesGallery" | "cloud" | "wishlist" | "playLater" | "history"

  const isInstalledTab = activeTab === "installed";
  const isCloudTab = activeTab === "cloud";
  // The pages that show the whole library grid
  const isGamesTab = activeTab === "all" || isInstalledTab;

  // Changing pages clears any in-progress selection, so nothing that is no
  // longer on screen stays selected.
  useEffect(() => {
    returnToInstalled = activeTab === "installed";
    if (selectionMode) {
      setSelectionMode(false);
      setSelectedGames([]);
    }
  }, [activeTab]);

  const dragTabRef = useRef(null);
  const dragOverTabRef = useRef(null);
  const [groupBy, setGroupBy] = useState(
    () => localStorage.getItem("library-groupBy") || "none"
  ); // "none" | "directory"
  const [sortMode, setSortMode] = useState(
    () => localStorage.getItem("library-sortMode") || "alpha"
  ); // "alpha" | "playtime"
  const { t } = useLanguage();
  const navigate = useNavigate();
  const location = useLocation();
  useEffect(() => {
    if (new URLSearchParams(location.search).get("tab") === "retro")
      setActiveTab("retro");
  }, [location.search]);
  const { user, userData } = useAuth();
  const { settings } = useSettings();
  const [ascendAccess, setAscendAccess] = useState({
    hasAccess: false,
    isSubscribed: false,
    isVerified: false,
  });
  const [showAscendPanel, setShowAscendPanel] = useState(false);
  const [friends, setFriends] = useState([]);
  const [friendsLoaded, setFriendsLoaded] = useState(false);
  const [addGameRestoreEntry, setAddGameRestoreEntry] = useState(null); // {gameName, stub}
  // OS file drag-and-drop → quick "add custom game" flow
  const [isDraggingExeFile, setIsDraggingExeFile] = useState(false);
  const [droppedExecutablePath, setDroppedExecutablePath] = useState(null);
  const dropZoneCounterRef = useRef(0);

  const handleLibraryDragEnter = useCallback(e => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    dropZoneCounterRef.current += 1;
    setIsDraggingExeFile(true);
  }, []);

  const handleLibraryDragOver = useCallback(e => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
  }, []);

  const handleLibraryDragLeave = useCallback(e => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    dropZoneCounterRef.current = Math.max(0, dropZoneCounterRef.current - 1);
    if (dropZoneCounterRef.current === 0) setIsDraggingExeFile(false);
  }, []);

  const handleLibraryDrop = useCallback(
    e => {
      if (!e.dataTransfer?.types?.includes("Files")) return;
      e.preventDefault();
      dropZoneCounterRef.current = 0;
      setIsDraggingExeFile(false);

      const file = e.dataTransfer.files?.[0];
      if (!file) return;

      if (!isDroppableExecutable(file.name)) {
        toast.error(t("library.addGame.dropInvalidFile"));
        return;
      }

      try {
        const filePath = window.electron.getPathForFile(file);
        if (!filePath) return;
        setDroppedExecutablePath(filePath);
        setIsAddGameOpen(true);
      } catch (error) {
        console.error("Failed to resolve dropped file path:", error);
      }
    },
    [t]
  );

  useEffect(() => {
    safeSetItem("game-favorites", JSON.stringify(favorites));
  }, [favorites]);

  useEffect(() => {
    const handleFavoritesUpdated = () => {
      const saved = localStorage.getItem("game-favorites");
      setFavorites(saved ? JSON.parse(saved) : []);
    };
    window.addEventListener("favorites-updated", handleFavoritesUpdated);
    return () => window.removeEventListener("favorites-updated", handleFavoritesUpdated);
  }, []);

  useEffect(() => {
    safeSetItem("game-ratings", JSON.stringify(gameRatings));
  }, [gameRatings]);

  useEffect(() => {
    safeSetItem("fav-gallery-sort", favGallerySortMode);
  }, [favGallerySortMode]);

  const setGameRating = (gameName, rating) => {
    setGameRatings(prev => ({ ...prev, [gameName]: rating }));
  };

  useEffect(() => {
    safeSetItem("game-status", JSON.stringify(gameStatuses));
  }, [gameStatuses]);

  const setGameStatus = (gameName, status) => {
    setGameStatuses(prev => {
      const next = { ...prev };
      if (!status) {
        delete next[gameName];
      } else {
        next[gameName] = status;
      }
      return next;
    });
  };

  useLibrarySearch();

  // Verify Ascend access
  useEffect(() => {
    const checkAscendAccess = async () => {
      if (!user) {
        setAscendAccess({
          hasAccess: false,
          isSubscribed: false,
          isVerified: false,
        });
        return;
      }

      try {
        const result = await verifyAscendAccess();
        setAscendAccess({
          hasAccess: result.hasAccess,
          isSubscribed: result.isSubscribed,
          isVerified: result.isVerified,
        });
      } catch (error) {
        console.error("Error verifying Ascend access:", error);
        setAscendAccess({
          hasAccess: false,
          isSubscribed: false,
          isVerified: false,
        });
      }
    };

    checkAscendAccess();
  }, [user]);

  useEffect(() => {
    const checkWindows = async () => {
      const isWindows = await window.electron.isOnWindows();
      setIsOnWindows(isWindows);
    };
    checkWindows();
  }, []);

  useEffect(() => {
    // Add keyframes to document
    const styleSheet = document.styleSheets[0];
    const keyframes = `
      @keyframes shimmer {
        0% { transform: translateX(-100%) }
        100% { transform: translateX(100%) }
      }
    `;
    styleSheet.insertRule(keyframes, styleSheet.cssRules.length);
  }, []);

  useEffect(() => {
    lastLaunchedGameRef.current = lastLaunchedGame;
  }, [lastLaunchedGame]);

  const toggleFavorite = useCallback(gameName => {
    setFavorites(prev => {
      const newFavorites = prev.includes(gameName)
        ? prev.filter(name => name !== gameName)
        : [...prev, gameName];
      localStorage.setItem("game-favorites", JSON.stringify(newFavorites));
      window.dispatchEvent(new CustomEvent("favorites-updated"));
      return newFavorites;
    });
  }, []);

  const storeLibraryRef = useRef(storeLibrary);
  storeLibraryRef.current = storeLibrary;
  const favoritesRef = useRef(favorites);
  favoritesRef.current = favorites;

  const nonFolderGames = useMemo(() => games.filter(g => !g.isFolder), [games]);

  const gamesInFolders = useMemo(
    () => folders.flatMap(folder => folder.items || []).filter(game => !game._missing),
    [folders]
  );

  const folderMemberNameSet = useMemo(
    () =>
      new Set(
        folders
          .flatMap(folder => folder.items || [])
          .map(game => normalizeGameName(getGameDisplayName(game)))
      ),
    [folders]
  );

  const favoritesSet = useMemo(() => new Set(favorites), [favorites]);
  const selectedGamesSet = useMemo(() => new Set(selectedGames), [selectedGames]);

  // Merge queued stubs into the display list (skip if already showing locally).
  // Compare normalized names so "Game", " game ", and sanitized folder names do not duplicate.
  const queuedStubs = useMemo(() => {
    const existingGameNames = new Set(
      nonFolderGames.map(g => normalizeGameName(g.game || g.name))
    );
    return queuedGames
      .filter(q => !existingGameNames.has(normalizeGameName(q.gameName)))
      .map(q => ({
        game: q.gameName,
        name: q.gameName,
        imgID: q.imgID || null,
        gameID: q.gameID || null,
        _isQueued: true,
        _queueId: q.id,
      }));
  }, [nonFolderGames, queuedGames]);

  const ownedStoreGames = useMemo(
    () =>
      storeLibraryEntries(storeLibrary.accounts, storeLibrary.preferences, [
        ...libraryRecords,
        ...nonFolderGames,
        ...gamesInFolders,
        ...queuedStubs,
      ]),
    [
      storeLibrary.accounts,
      storeLibrary.preferences,
      libraryRecords,
      nonFolderGames,
      gamesInFolders,
      queuedStubs,
    ]
  );

  const renameStoreGame = useCallback(
    (game, name) => {
      const currentStoreLibrary = storeLibraryRef.current;
      const key = storeGameKey(game.store, game.id);
      const saved = currentStoreLibrary.updatePreferences({
        ...currentStoreLibrary.preferences,
        names: { ...currentStoreLibrary.preferences.names, [key]: name },
      });
      // Folders are keyed by title too
      if (saved) {
        renameGameInFolders(game.game, name);
        setFolders(loadFolders());
      }
      // Favorites are keyed by title, so carry the favorite over to the new name
      if (saved && favoritesRef.current.includes(game.game)) {
        toggleFavorite(game.game);
        toggleFavorite(name);
      }
      return saved;
    },
    [toggleFavorite]
  );

  const hideStoreGame = useCallback(
    game => {
      const currentStoreLibrary = storeLibraryRef.current;
      const hiddenGames = [
        ...new Set([
          ...(currentStoreLibrary.preferences.hiddenGames || []),
          storeGameKey(game.store, game.id),
        ]),
      ];
      if (
        !currentStoreLibrary.updatePreferences({
          ...currentStoreLibrary.preferences,
          hiddenGames,
        })
      ) {
        toast.error(
          t(
            "storeAccounts.display.saveError",
            "Could not save this preference. Please try again."
          )
        );
      }
    },
    [t]
  );

  const collectionGames = useMemo(
    () =>
      collectionEntries({
        playLater: playLaterGames,
        history: deletedGames,
        display: collectionDisplay,
        taken: [
          ...libraryRecords,
          ...nonFolderGames,
          ...gamesInFolders,
          ...queuedStubs,
          ...ownedStoreGames,
        ],
      }),
    [
      playLaterGames,
      deletedGames,
      collectionDisplay,
      libraryRecords,
      nonFolderGames,
      gamesInFolders,
      queuedStubs,
      ownedStoreGames,
    ]
  );

  const resolvedFoldersByName = useMemo(() => {
    const extraGames = [...ownedStoreGames, ...collectionGames];
    const map = new Map();
    for (const game of games) {
      if (!game.isFolder) continue;
      const items = resolveFolderItems(game.items, extraGames).filter(
        entry => !isInstalledTab || isInstalledGame(entry)
      );
      let updateCount = 0;
      for (const item of items) {
        if (!isUninstalledEntry(item) && item.gameID && gameUpdates[item.gameID]) {
          updateCount += 1;
        }
      }
      map.set(game.game, {
        folder: { ...game, items },
        items,
        updateCount,
      });
    }
    return map;
  }, [games, ownedStoreGames, collectionGames, isInstalledTab, gameUpdates]);

  const folderItems = useCallback(
    folder => resolvedFoldersByName.get(folder.game)?.items || [],
    [resolvedFoldersByName]
  );

  // A folder opened from the Installed page shows only its installed games
  const openFolder = useCallback(
    folder => {
      const folderName = typeof folder === "string" ? folder : folder?.game;
      if (!folderName) return;
      navigate(
        `/folderview/${encodeURIComponent(folderName)}${isInstalledTab ? "?installed=1" : ""}`
      );
    },
    [navigate, isInstalledTab]
  );

  const gamesWithQueued = useMemo(() => {
    const extraGames = [...ownedStoreGames, ...collectionGames];
    const notInFolders = folderMemberNameSet.size
      ? extraGames.filter(
          game => !folderMemberNameSet.has(normalizeGameName(getGameDisplayName(game)))
        )
      : extraGames;
    return [...games, ...queuedStubs, ...notInFolders];
  }, [games, queuedStubs, ownedStoreGames, collectionGames, folderMemberNameSet]);

  // The sources the library holds games from, for the source filter
  const librarySources = useMemo(() => {
    const presentSources = new Set(
      gamesWithQueued
        .flatMap(game => (game.isFolder ? folderItems(game) : [game]))
        .map(gameSource)
    );
    if (filters.source) presentSources.add(filters.source);
    return LIBRARY_SOURCES.filter(source => presentSources.has(source));
  }, [gamesWithQueued, folderItems, filters.source]);

  const sourceLabel = source =>
    source === "ascendara" || source === "custom"
      ? t(`library.filters.source.${source}`)
      : t(`library.launcherImport.launchers.${source}`);

  // Filter and sort games (memoized so unrelated state updates don't redo O(N log N) work)
  const filteredGames = useMemo(() => {
    const searchLower = searchQuery.toLowerCase();
    return gamesWithQueued
      .filter(game => {
        if (game.isFolder && Boolean(game.hidden) !== (activeTab === "hiddenFolders"))
          return false;
        if (activeTab === "hiddenFolders" && !game.isFolder) return false;
        const matchesSearch = (game.game || game.name || "")
          .toLowerCase()
          .includes(searchLower);
        const matchesFavorites =
          !filters.favorites || favoritesSet.has(game.game || game.name);
        const matchesVr = !filters.vrOnly || game.isVr;
        const matchesOnline = !filters.onlineGames || game.online;
        // A folder stays when any of its games is from the chosen source
        const matchesSource =
          !filters.source ||
          (game.isFolder
            ? folderItems(game).some(item => gameSource(item) === filters.source)
            : gameSource(game) === filters.source);
        const matchesInstalled =
          !isInstalledTab ||
          (game.isFolder ? folderItems(game).length > 0 : isInstalledGame(game));
        return (
          matchesSearch &&
          matchesFavorites &&
          matchesVr &&
          matchesOnline &&
          matchesSource &&
          matchesInstalled
        );
      })
      .sort((a, b) => {
        if (Boolean(a.isFolder) !== Boolean(b.isFolder)) {
          return (a.isFolder ? -1 : 1) * (folderPlacement === "last" ? -1 : 1);
        }
        // Then favorites
        const aName = a.game || a.name || "";
        const bName = b.game || b.name || "";
        const aFavorite = favoritesSet.has(aName);
        const bFavorite = favoritesSet.has(bName);
        if (aFavorite !== bFavorite) {
          return aFavorite ? -1 : 1;
        }
        // Sort mode
        if (sortMode === "playtime") {
          const aTime = displayPlayTime(a) || 0;
          const bTime = displayPlayTime(b) || 0;
          if (aTime !== bTime) return bTime - aTime;
        }
        if (sortMode === "lastPlayed") {
          // Most recent first; never-played games go last
          const aPlayed = lastPlayedTime(a);
          const bPlayed = lastPlayedTime(b);
          if (aPlayed !== bPlayed) return bPlayed - aPlayed;
        }
        if (sortMode === "installed") {
          // Newest first; games without a known install date go last
          const aInstalled = a.installedAt || 0;
          const bInstalled = b.installedAt || 0;
          if (aInstalled !== bInstalled) return bInstalled - aInstalled;
        }
        // Alphabetical
        return sortOrder === "asc"
          ? aName.localeCompare(bName)
          : bName.localeCompare(aName);
      });
  }, [
    gamesWithQueued,
    activeTab,
    searchQuery,
    filters,
    favoritesSet,
    folderItems,
    isInstalledTab,
    folderPlacement,
    sortMode,
    sortOrder,
  ]);

  const tabGames = useMemo(
    () =>
      activeTab === "favorites"
        ? filteredGames.filter(g => !g.isFolder && favoritesSet.has(g.game || g.name))
        : filteredGames,
    [activeTab, filteredGames, favoritesSet]
  );

  const cloudOnlyGames = useMemo(() => {
    if (!cloudLibraryGames.length) return [];
    const sanitizeName = name =>
      name
        ? name
            .replace(/[<>:"/\\|?*]/g, "")
            .trim()
            .toLowerCase()
        : "";
    const localGameNames = new Set(
      [...libraryRecords, ...nonFolderGames, ...gamesInFolders].map(g =>
        sanitizeName(g.game || g.name)
      )
    );
    return cloudLibraryGames.filter(
      g => !localGameNames.has(sanitizeName(g.name)) && (g.gameID || g.isCustom)
    );
  }, [cloudLibraryGames, libraryRecords, nonFolderGames, gamesInFolders]);

  const sidebarCounts = useMemo(() => {
    const installedLocalCount = nonFolderGames.length + gamesInFolders.length;
    const installedStoreCount = ownedStoreGames.filter(isInstalledGame).length;
    const hiddenFoldersCount = folders.filter(folder => folder.hidden).length;
    return {
      all: installedLocalCount + ownedStoreGames.length + collectionGames.length,
      installed: installedLocalCount + installedStoreCount,
      hiddenFolders: hiddenFoldersCount,
      hasHiddenFolders: hiddenFoldersCount > 0,
    };
  }, [nonFolderGames, gamesInFolders, ownedStoreGames, collectionGames, folders]);

  const backupGameNames = useMemo(
    () => [
      ...new Set(
        [
          ...nonFolderGames.map(game => game.game || game.name),
          ...gamesInFolders.map(game => game.game || game.name),
        ].filter(Boolean)
      ),
    ],
    [nonFolderGames, gamesInFolders]
  );

  const handleRequestMoveToFolder = useCallback(game => setGameToMove(game), []);

  // Save sortOrder/groupBy/sortMode to localStorage whenever they change
  useEffect(() => {
    safeSetItem("library-sortOrder", sortOrder);
  }, [sortOrder]);

  useEffect(() => {
    safeSetItem("library-groupBy", groupBy);
  }, [groupBy]);

  useEffect(() => {
    safeSetItem("library-sortMode", sortMode);
  }, [sortMode]);

  // Listen for folder changes (e.g. folder deleted, games moved back)
  useEffect(() => {
    const handleFoldersUpdated = () => {
      const updatedFolders = loadFolders();
      setFolders(updatedFolders);
      setGames(prev => [...updatedFolders, ...prev.filter(game => !game.isFolder)]);
      if (!updatedFolders.some(folder => folder.hidden)) {
        setActiveTab(tab => (tab === "hiddenFolders" ? "all" : tab));
      }
      loadGames();
    };
    window.addEventListener("ascendara:folders-updated", handleFoldersUpdated);
    return () => {
      window.removeEventListener("ascendara:folders-updated", handleFoldersUpdated);
    };
  }, []);

  const fetchUsername = async () => {
    try {
      // Get username from localStorage with fallback to API
      const userPrefs = JSON.parse(localStorage.getItem("userProfile") || "{}");
      if (userPrefs.profileName) {
        setUsername(userPrefs.profileName);
        return userPrefs.profileName;
      }

      // Fallback to Electron API if not in localStorage
      const crackedUsername = await window.electron.getLocalCrackUsername();
      setUsername(crackedUsername || "Guest");
      return crackedUsername;
    } catch (error) {
      console.error("Error fetching username:", error);
      setUsername("Guest");
      return null;
    }
  };

  const formatBytes = bytes => {
    const sizes = ["Bytes", "KB", "MB", "GB", "TB"];
    if (bytes === 0) return "0 Byte";
    const i = parseInt(Math.floor(Math.log(bytes) / Math.log(1024)));
    return Math.round((bytes / Math.pow(1024, i)) * 100) / 100 + " " + sizes[i];
  };

  useEffect(() => {
    const fetchStorageInfo = async () => {
      try {
        const installPath = await window.electron.getDownloadDirectory();
        if (installPath) {
          // Drive space is a cheap statfs call, so show it right away instead of
          // waiting on the games size, which can need a full directory walk.
          setIsCalculatingSize(true);
          const gamesSizePromise = window.electron.getInstalledGamesSize();
          const [rawDriveSpace, isWindows] = await Promise.all([
            window.electron.getDriveSpace(installPath),
            window.electron.isOnWindows(),
          ]);
          // Count each volume once when several library folders share a drive
          const driveSpace = normalizeDriveTotals(rawDriveSpace, Boolean(isWindows));
          setStorageInfo(driveSpace);

          const gamesSize = await gamesSizePromise;
          setIsCalculatingSize(false);
          if (!gamesSize.success) return;
          setTotalGamesSize(gamesSize.totalSize);

          // Map the drive space directories with their corresponding game sizes
          if (driveSpace?.directories?.length > 0 && gamesSize.directorySizes) {
            setStorageInfo({
              ...driveSpace,
              directories: driveSpace.directories.map(dir => ({
                ...dir,
                gamesSize:
                  gamesSize.directorySizes.find(
                    gameSizeDir => gameSizeDir.path === dir.path
                  )?.size || 0,
              })),
            });
          }
        }
      } catch (error) {
        console.error("Error fetching storage info:", error);
        setIsCalculatingSize(false);
      }
    };

    fetchStorageInfo();
  }, []);

  useEffect(() => {
    fetchUsername();
  }, []);

  // Keep track of whether we've initialized
  const [isInitialized, setIsInitialized] = useState(false);

  // Initialize once on mount
  useEffect(() => {
    const init = async () => {
      await loadGames();
      setIsInitialized(true);
    };
    init();
  }, []);

  // Poll every 3 s while any game is actively downloading or queued
  useEffect(() => {
    const interval = setInterval(() => {
      const hasDownloading = games.some(g => g._isDownloading);
      if (hasDownloading) loadGames();
      // Refresh queue state, keeping the same array when nothing changed so an
      // idle Library does not re-render every 3 seconds
      const queue = getDownloadQueue();
      setQueuedGames(prev =>
        JSON.stringify(prev) === JSON.stringify(queue) ? prev : queue
      );
    }, 3000);
    return () => clearInterval(interval);
  }, [games]);

  // Sync queued games on mount and whenever the queue changes
  useEffect(() => {
    setQueuedGames(getDownloadQueue());
  }, []);

  // Load Play Later games from localStorage
  useEffect(() => {
    const loadPlayLaterGames = () => {
      setPlayLaterGames(readPlayLater());
    };

    loadPlayLaterGames();

    // Listen for updates from GameCard
    const handlePlayLaterUpdate = () => {
      loadPlayLaterGames();
    };
    window.addEventListener("play-later-updated", handlePlayLaterUpdate);

    return () => {
      window.removeEventListener("play-later-updated", handlePlayLaterUpdate);
    };
  }, []);

  // Handle removing a game from Play Later list
  const handleRemoveFromPlayLater = useCallback(gameName => {
    removeFromPlayLater(gameName);
  }, []);

  const handleRemovePlayLaterGame = useCallback(game => {
    removeFromPlayLater(game.game);
  }, []);

  // Handle navigating to download page for Play Later game
  const handleDownloadPlayLater = useCallback(
    game => {
      if (blockGamePageNavigation(settings, t)) return;
      // It leaves Play Later once it's installed, so a canceled download doesn't lose it
      markPlayLaterDownload(game.game);

      navigate("/download", {
        state: {
          gameData: collectionSource(game),
        },
      });
    },
    [settings, t, navigate]
  );

  const handleRestoreDeletedGame = useCallback(
    async deletedGame => {
      const gameName = deletedGame.game || deletedGame.name;

      if (!deletedGame.gameID) {
        toast.info(
          t("library.history.customGameInfo") ||
            "Add this game back with the exact same name to automatically restore its saved playtime."
        );
        setIsAddGameOpen(true);
        return;
      }

      setRestoringDeletedGame(gameName);
      try {
        const fullGame = await findRemovedGame(deletedGame);
        if (!fullGame) {
          toast.error(
            t("library.cloudRestore.gameNotFound") ||
              "Game not found. It may have been removed."
          );
          return;
        }
        navigate("/download", { state: { gameData: fullGame } });
      } finally {
        setRestoringDeletedGame(null);
      }
    },
    [t, navigate]
  );

  const handleOpenCollectionGame = useCallback(
    game => {
      if (game._collection === "playLater") {
        handleDownloadPlayLater(game);
      } else {
        handleRestoreDeletedGame(game);
      }
    },
    [handleDownloadPlayLater, handleRestoreDeletedGame]
  );

  // Permanently forget a game's History entry, discarding its saved stats
  const handleRemoveFromHistory = async deletedGame => {
    const gameName = deletedGame.game || deletedGame.name;
    try {
      await window.electron.discardDeletedGameData(gameName);
      setDeletedGames(prev => prev.filter(g => (g.game || g.name) !== gameName));
      toast.success(t("library.history.removed") || "Removed from History");
    } catch (error) {
      console.error("Error removing game from history:", error);
      toast.error(t("library.history.removeFailed") || "Failed to remove from History");
    }
  };

  // gameID|version of every catalog game, including those inside folders. The
  // games array is rebuilt every few seconds during downloads, so the update
  // check keys off this instead to only re-run when something relevant changed.
  const updateCheckKey = useMemo(
    () =>
      games
        .flatMap(g => (g.isFolder ? (g.items || []).filter(item => !item._missing) : [g]))
        .filter(g => !g.isCustom && g.gameID)
        .map(g => `${g.gameID}|${g.version || ""}`)
        .sort()
        .join("\n"),
    [games]
  );

  // Check for game updates when games are loaded (only for Ascend subscribers)
  useEffect(() => {
    if (!isInitialized) return;
    if (!user || !ascendAccess.hasAccess) {
      setGameUpdates({});
      return;
    }
    if (!updateCheckKey) {
      setGameUpdates({});
      return;
    }

    const gamesToCheck = [...new Set(updateCheckKey.split("\n"))].map(entry => {
      const sep = entry.indexOf("|");
      return { gameID: entry.slice(0, sep), version: entry.slice(sep + 1) };
    });
    let cancelled = false;

    const checkGameUpdates = async () => {
      const results = await Promise.all(
        gamesToCheck.map(({ gameID, version }) =>
          gameService.checkGameUpdate(gameID, version).catch(error => {
            console.error(`[Library] Error checking update for ${gameID}:`, error);
            return null;
          })
        )
      );
      // A newer run owns the state now
      if (cancelled) return;

      const updates = {};
      results.forEach((result, i) => {
        if (result?.updateAvailable) updates[gamesToCheck[i].gameID] = result;
      });
      console.log("[Library] Update check finished, updates found:", updates);
      setGameUpdates(updates);
    };

    checkGameUpdates();
    // Answers are cached in gameService, so re-checking only re-requests the ones
    // that failed; a single network blip shouldn't hide an update until restart
    const retry = setInterval(checkGameUpdates, 2 * 60 * 1000);
    window.addEventListener("index-refreshed", checkGameUpdates);
    return () => {
      cancelled = true;
      clearInterval(retry);
      window.removeEventListener("index-refreshed", checkGameUpdates);
    };
  }, [isInitialized, updateCheckKey, user, ascendAccess.hasAccess]);

  // Load cloud library metadata once per signed-in user (for sidebar badge &
  // sync reminder) and refresh when the user opens the Cloud tab. Never re-run
  // Firestore + IPC fetches on every 3s `games` update while on other tabs.
  const cloudFetchedForUidRef = useRef(null);
  useEffect(() => {
    if (!user) {
      cloudFetchedForUidRef.current = null;
      setCloudLibraryGames([]);
      setCloudGameImages({});
      setCloudLibraryLastSynced(null);
      setLoadingCloudGames(false);
      return undefined;
    }

    const uid = user.uid || "__signed_in__";
    if (!isCloudTab && cloudFetchedForUidRef.current === uid) {
      return undefined;
    }

    let cancelled = false;
    const loadCloudLibrary = async () => {
      setLoadingCloudGames(true);
      try {
        const cloudResult = await getCloudLibrary();
        if (cancelled) return;
        cloudFetchedForUidRef.current = uid;
        setCloudLibraryLastSynced(cloudResult.data?.lastSynced || null);
        setCloudLibraryGames(
          Array.isArray(cloudResult.data?.games) ? cloudResult.data.games : []
        );
      } catch (e) {
        if (!cancelled) console.error("Failed to load cloud library:", e);
      } finally {
        if (!cancelled) setLoadingCloudGames(false);
      }
    };

    loadCloudLibrary();
    return () => {
      cancelled = true;
    };
  }, [user, isCloudTab]);

  // Resolve cloud-only cover art only when viewing the Cloud tab, in parallel
  // with bounded concurrency.
  const cloudGameImagesRef = useRef(cloudGameImages);
  cloudGameImagesRef.current = cloudGameImages;
  useEffect(() => {
    if (!isCloudTab || !user || !cloudOnlyGames.length) return undefined;
    const candidates = cloudOnlyGames
      .filter(g => g.gameID && !g.isCustom)
      .slice(0, 20)
      .filter(g => !cloudGameImagesRef.current[g.name]);
    if (!candidates.length) return undefined;

    let cancelled = false;
    const loadCloudImages = async () => {
      const CONCURRENCY = 6;
      const loaded = {};
      let cursor = 0;

      const worker = async () => {
        while (!cancelled) {
          const index = cursor++;
          if (index >= candidates.length) return;
          const game = candidates[index];
          try {
            let imageLoaded = false;

            // 1. Try with electron
            try {
              const imageBase64 = await window.electron.getGameImage(game.name);
              if (imageBase64) {
                loaded[game.name] = `data:image/jpeg;base64,${imageBase64}`;
                imageLoaded = true;
              }
            } catch (error) {
              console.warn(
                "Electron image not found for cloud game, trying fallbacks:",
                error
              );
            }

            if (cancelled) return;
            const gameData = imageLoaded
              ? null
              : await gameService.findGameByGameID(game.gameID);
            const imageId = gameData?.imgID;

            // 2. The game index cover (cached on disk, downloaded on first use)
            if (!cancelled && !imageLoaded && imageId) {
              try {
                const image = await imageCacheService.getImage(imageId);
                if (image) loaded[game.name] = image;
              } catch (error) {
                console.error("Error loading cloud game image from API:", error);
              }
            }
          } catch (error) {
            console.error("Error loading cloud game image:", error);
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, candidates.length) }, worker)
      );
      if (!cancelled && Object.keys(loaded).length > 0) {
        setCloudGameImages(prev => ({ ...prev, ...loaded }));
      }
    };

    loadCloudImages();
    return () => {
      cancelled = true;
    };
  }, [isCloudTab, user, cloudOnlyGames]);

  // Restore game from cloud - find in local index and start download
  const handleRestoreFromCloud = async cloudGame => {
    // Handle custom games differently - they need to be manually re-added
    if (cloudGame.isCustom) {
      // Store cloud data in localStorage to restore after user manually adds the game
      const cloudRestoreData = {
        gameName: cloudGame.name,
        playTime: cloudGame.playTime,
        launchCount: cloudGame.launchCount,
        lastPlayed: cloudGame.lastPlayed,
        favorite: cloudGame.favorite,
        isCustom: true,
      };
      safeSetItem(`cloud-restore-${cloudGame.name}`, JSON.stringify(cloudRestoreData));

      // Show info toast and open add game dialog
      toast.info(t("library.cloudRestore.customGameInfo"));
      setIsAddGameOpen(true);
      return;
    }

    if (!cloudGame.gameID) {
      toast.error(t("library.cloudRestore.noGameId"));
      return;
    }

    // Checked first so no restore data is left behind for a blocked download
    if (blockGamePageNavigation(settings, t)) return;

    setRestoringGame(cloudGame.name);
    try {
      // Find the game in the local index using gameID
      const gameData = await gameService.findGameByGameID(cloudGame.gameID);
      if (!gameData) {
        toast.error(t("library.cloudRestore.gameNotFound"));
        setRestoringGame(null);
        return;
      }

      // Store cloud data in localStorage to restore after download completes
      const cloudRestoreData = {
        gameName: cloudGame.name,
        playTime: cloudGame.playTime,
        launchCount: cloudGame.launchCount,
        lastPlayed: cloudGame.lastPlayed,
        favorite: cloudGame.favorite,
      };
      safeSetItem(`cloud-restore-${cloudGame.name}`, JSON.stringify(cloudRestoreData));

      // Navigate to download page with the game data
      navigate("/download", {
        state: {
          gameData: {
            ...gameData,
            fromCloudRestore: true,
          },
          fromCloudRestore: true,
        },
      });
    } catch (error) {
      console.error("Error restoring game from cloud:", error);
      toast.error(t("library.cloudRestore.error"));
    }
    setRestoringGame(null);
  };

  // Permanently remove a cloud-only game's record from the cloud library
  const handleDeleteFromCloud = async cloudGame => {
    const gameName = cloudGame.name || cloudGame.game;
    setDeletingCloudGame(gameName);
    try {
      const result = await deleteCloudGame(gameName);
      if (result.success) {
        setCloudLibraryGames(prev => prev.filter(g => (g.name || g.game) !== gameName));
        toast.success(t("library.cloudOnly.deleted") || "Removed from cloud library");
      } else {
        toast.error(
          result.error ||
            t("library.cloudOnly.deleteFailed") ||
            "Failed to remove game from cloud"
        );
      }
    } catch (error) {
      console.error("Error deleting cloud game:", error);
      toast.error(
        t("library.cloudOnly.deleteFailed") || "Failed to remove game from cloud"
      );
    }
    setDeletingCloudGame(null);
  };

  // Check for pending cloud restores when games are loaded
  // This handles the case where a cloud game was downloaded and we need to restore its data
  const checkPendingCloudRestores = async installedGames => {
    // Get all cloud-restore keys from localStorage
    const keysToCheck = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith("cloud-restore-")) {
        keysToCheck.push(key);
      }
    }

    // Sanitize game name to match backend directory naming
    const sanitizeName = name => {
      if (!name) return "";
      return name
        .replace(/[<>:"/\\|?*]/g, "")
        .trim()
        .toLowerCase();
    };

    for (const key of keysToCheck) {
      const gameName = key.replace("cloud-restore-", "");
      // Check if this game is now installed using sanitized name comparison
      const isInstalled = installedGames.some(
        g => sanitizeName(g.game || g.name) === sanitizeName(gameName)
      );

      if (isInstalled) {
        try {
          const cloudRestoreDataStr = localStorage.getItem(key);
          if (cloudRestoreDataStr) {
            const cloudRestoreData = JSON.parse(cloudRestoreDataStr);
            console.log("Restoring cloud data for:", gameName, cloudRestoreData);

            // Restore the cloud data to the game's JSON file
            const result = await window.electron.restoreCloudGameData(
              gameName,
              cloudRestoreData
            );

            // Also restore achievements from cloud if available
            if (user) {
              try {
                // The achievements file may not exist until the watcher picks
                // the game up; achievementsCloudSync merges it in then
                const achievementsResult = await getGameAchievements(gameName);
                await restoreGameAchievementsFromCloud(
                  gameName,
                  false,
                  achievementsResult.data
                );
              } catch (achError) {
                console.error("Error restoring achievements:", achError);
              }
            }

            if (result.success) {
              toast.success(t("library.cloudRestore.restored"));
            } else {
              console.error("Failed to restore cloud data:", result.error);
            }

            // Clean up localStorage
            localStorage.removeItem(key);
          }
        } catch (error) {
          console.error("Error restoring cloud data:", error);
          localStorage.removeItem(key);
        }
      }
    }
  };

  const handleMoveToFolder = useCallback(
    (game, folderName) => {
      const folder = loadFolders().find(folder => folder.game === folderName);
      if (!folder) return;
      const gameName = normalizeGameName(getGameDisplayName(game));
      if (
        folder.items?.some(
          item => normalizeGameName(getGameDisplayName(item)) === gameName
        )
      )
        return;

      const updatedFolders = addGameToFolder(
        isUninstalledEntry(game) ? toFolderMember(game) : game,
        folderName
      );
      const updatedFolder = updatedFolders.find(folder => folder.game === folderName);
      setFolders(updatedFolders);
      setGames(prev =>
        prev
          .filter(
            item =>
              item.isFolder || normalizeGameName(getGameDisplayName(item)) !== gameName
          )
          .map(item => (item.isFolder && item.game === folderName ? updatedFolder : item))
      );
      setGameToMove(null);
      toast.success(
        t("library.moveToFolder.success", {
          game: getGameDisplayName(game),
          folder: folderName,
        })
      );
    },
    [t]
  );

  const handleCreateFolder = name => {
    // Create new folder using the folderManager library
    const newFolder = createFolder(name);

    // Add to games list
    setGames(prev => [newFolder, ...prev]);

    // Update folders state
    setFolders(loadFolders());

    setIsNewFolderOpen(false);
  };

  const loadGames = async () => {
    try {
      // Get games from main process
      const [installedGames, customGames] = await Promise.all([
        window.electron.getGames(),
        window.electron.getCustomGames(),
      ]);

      // Ensure we have arrays to work with
      const safeInstalledGames = Array.isArray(installedGames) ? installedGames : [];
      const safeCustomGames = Array.isArray(customGames)
        ? customGames.filter(g => !g._isDeleted)
        : [];

      // Track games moved to History (deleted with "Save Data") so they can
      // be shown/restored from the History tab instead of vanishing entirely.
      setDeletedGames(
        Array.isArray(customGames) ? customGames.filter(g => g._isDeleted) : []
      );

      // If a game that has a History stub has been reinstalled, silently merge
      // its saved playtime/stats back in and drop the stub, then reload once.
      const reinstalledWithStub = safeInstalledGames.filter(g => g._deletedStub);
      if (reinstalledWithStub.length > 0) {
        await Promise.all(
          reinstalledWithStub.map(g =>
            window.electron.restoreDeletedGameData(g.game || g.name).catch(() => {})
          )
        );
        return loadGames();
      }

      // Check for pending cloud restores (games that were downloaded from cloud)
      await checkPendingCloudRestores([...safeInstalledGames, ...safeCustomGames]);

      // Separate downloading games (show in library grayed out) from finished ones
      const filteredInstalledGames = safeInstalledGames.filter(
        game =>
          !game.downloadingData?.verifying &&
          (!game.downloadingData?.verifyError ||
            game.downloadingData.verifyError.length === 0)
      );

      // Combine both types of games
      const allGames = [
        ...(filteredInstalledGames || []).map(game => {
          const isActivelyDownloading =
            game.downloadingData?.downloading ||
            game.downloadingData?.extracting ||
            game.downloadingData?.updating ||
            game.downloadingData?.stopped;
          return {
            ...game,
            isCustom: false,
            _isDownloading: isActivelyDownloading || false,
          };
        }),
        ...(safeCustomGames || []).map(game => ({
          ...game,
          name: game.game,
          game: game.game, // Keep original property for compatibility
          version: game.version,
          online: game.online,
          dlc: game.dlc,
          isVr: game.isVr,
          executable: game.executable,
          playTime: game.playTime,
          isCustom: true,
          custom: true,
        })),
      ];

      pruneInstalledPlayLater(allGames);
      setLibraryRecords(allGames);
      if (!allGames.length) {
        const currentFolders = loadFolders().map(folder => ({
          ...folder,
          isFolder: true,
          items: reconcileFolderItems(folder.items || [], []),
        }));
        saveFolders(currentFolders);
        libraryGamesCache = currentFolders;
        setGames(currentFolders);
        setFolders(currentFolders);
      }
      setLoading(false);
    } catch (error) {
      console.error("Error loading games:", error);
      setError("Failed to load games");
      setLoading(false);
    }
  };

  const loadGamesRef = useRef(loadGames);
  loadGamesRef.current = loadGames;

  // Called by game cards after a delete/remove completes. Optimistically drops
  // the game from local state for an instant, seamless UI update, then
  // resyncs with disk in the background (no full page/app reload needed).
  const handleGameRemoved = useCallback(removed => {
    if (removed) {
      const key = libraryInstallKey(removed);
      setLibraryRecords(prev => prev.filter(g => libraryInstallKey(g) !== key));
      setGames(prev => prev.filter(g => g.isFolder || libraryInstallKey(g) !== key));
    }
    loadGamesRef.current();
  }, []);

  const handleCloudSync = async () => {
    if (!user) {
      navigate("/ascend");
      return;
    }

    setIsSyncingLibrary(true);
    try {
      const installedGames = (await window.electron?.getGames?.()) || [];
      const customGames = (await window.electron?.getCustomGames?.()) || [];

      const allGames = [
        ...(installedGames || []).filter(
          g => !g.downloadingData?.downloading && !g.downloadingData?.extracting
        ),
        ...(customGames || [])
          .filter(g => !g._isDeleted)
          .map(g => ({ ...g, isCustom: true })),
      ];

      const gamesWithAchievements = await Promise.all(
        allGames.map(async game => {
          try {
            const gameName = game.game || game.name;
            const isCustom = game.isCustom || game.custom || false;

            let achievementData = null;

            if (isCustom && game.achievementWatcher?.achievements) {
              achievementData = game.achievementWatcher;
            } else {
              achievementData = await window.electron?.readGameAchievements?.(
                gameName,
                isCustom
              );
            }

            if (achievementData?.achievements?.length > 0) {
              const totalAchievements = achievementData.achievements.length;
              const unlockedAchievements = achievementData.achievements.filter(
                a => a.achieved
              ).length;

              await syncGameAchievements(gameName, isCustom, achievementData);

              return {
                ...game,
                achievementStats: {
                  total: totalAchievements,
                  unlocked: unlockedAchievements,
                  percentage: Math.round(
                    (unlockedAchievements / totalAchievements) * 100
                  ),
                },
              };
            }
          } catch (e) {
            console.warn(
              `Failed to fetch/sync achievements for ${game.game || game.name}:`,
              e
            );
          }
          return { ...game, achievementStats: null };
        })
      );

      // Favorites first, so the per-game favorite flags below are up to date
      await Promise.all([syncFavoritesNow(), syncCollectionsNow()]);
      const result = await syncCloudLibrary(gamesWithAchievements);
      if (result.success) {
        toast.success(t("ascend.cloudLibrary.synced") || "Library synced to cloud!");
        setCloudLibraryLastSynced(new Date().toISOString());
      } else {
        toast.error(
          result.error || t("ascend.cloudLibrary.syncFailed") || "Failed to sync library"
        );
      }
    } catch (e) {
      console.error("Failed to sync library:", e);
      toast.error(t("ascend.cloudLibrary.syncFailed") || "Failed to sync library");
    }
    setIsSyncingLibrary(false);
  };

  const handlePlayGame = useCallback(
    async game => {
      navigate("/gamescreen", {
        state: {
          gameData: game,
        },
      });
    },
    [navigate]
  );

  // Get current library game count
  const getCurrentGameCount = () => {
    return nonFolderGames.length + gamesInFolders.length;
  };

  // Check if library has changed since last calculation
  const libraryHasChanged = () => {
    const currentCount = getCurrentGameCount();
    return currentCount !== cachedGameCount;
  };

  const handleAddAllToSteam = async () => {
    addGamesToSteam(await getPlayableGames(), t);
  };

  const handleCalculateLibraryValue = async (forceRecalculate = false) => {
    setIsLibraryValueOpen(true);

    // If we have cached data and library hasn't changed, just show it
    if (!forceRecalculate && libraryValueData && !libraryHasChanged()) {
      return;
    }

    setIsCalculatingValue(true);
    setValueProgress({ current: 0, total: 0, game: "" });

    try {
      // Get all game titles from library (including games in folders)
      const allGameTitles = [
        ...nonFolderGames.map(g => g.game || g.name),
        ...gamesInFolders.map(g => g.game || g.name),
      ];

      if (allGameTitles.length === 0) {
        const emptyResult = { totalValue: 0, games: [], notFound: [] };
        setLibraryValueData(emptyResult);
        safeSetItem("library-value-cache-v2", JSON.stringify(emptyResult));
        safeSetItem("library-value-game-count-v2", "0");
        setCachedGameCount(0);
        setIsCalculatingValue(false);
        return;
      }

      setValueProgress({ current: 0, total: allGameTitles.length, game: "" });

      const result = await calculateLibraryValue(
        allGameTitles,
        (current, total, game, price) => {
          setValueProgress({ current, total, game });
        }
      );

      // Cache the result
      setLibraryValueData(result);
      safeSetItem("library-value-cache-v2", JSON.stringify(result));
      safeSetItem("library-value-game-count-v2", String(allGameTitles.length));
      setCachedGameCount(allGameTitles.length);
    } catch (error) {
      console.error("Error calculating library value:", error);
      toast.error(t("library.libraryValue.error") || "Failed to calculate library value");
    }
    setIsCalculatingValue(false);
  };

  const searchGameCovers = React.useCallback(async query => {
    if (!query.trim()) {
      setCoverSearchResults([]);
      return;
    }

    setIsCoverSearchLoading(true);
    try {
      const gameDetails = await steamService.getGameDetails(query);
      // Transform the results to match the expected format
      const results = gameDetails
        .map(game => ({
          id: game.id,
          url:
            game.screenshots && game.screenshots.length > 0
              ? steamService.formatImageUrl(game.screenshots[0].url, "screenshot_big")
              : null,
          name: game.name,
        }))
        .filter(game => game.url); // Only include games with screenshots
      setCoverSearchResults(results);
    } catch (error) {
      console.error("Error searching game covers:", error);
      setCoverSearchResults([]);
    } finally {
      setIsCoverSearchLoading(false);
    }
  }, []);

  useEffect(() => {
    const debounceTimer = setTimeout(() => {
      searchGameCovers(coverSearchQuery);
    }, 300);
    return () => clearTimeout(debounceTimer);
  }, [coverSearchQuery, searchGameCovers]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-4 text-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
          <div className="space-y-1">
            <h3 className="text-xl font-semibold tracking-tight">
              {t("library.loadingLibrary")}
            </h3>
            <p className="text-sm text-muted-foreground">
              {t("library.loadingLibraryMessage")}
            </p>
          </div>
        </div>
      </div>
    );
  }

  const hasAscend = Boolean(
    ascendAccess.hasAccess || ascendAccess.isSubscribed || ascendAccess.isVerified
  );
  const steamAccount = storeLibrary.accounts.find(
    account => account.store === "steam" && account.connected
  );

  const allSidebarTabs = [
    {
      id: "all",
      label: t("library.pageTitle") || "All Games",
      icon: <SquareLibrary className="h-4 w-4" />,
      count: sidebarCounts.all,
    },
    {
      id: "installed",
      label: t("library.installed.title"),
      icon: <HardDrive className="h-4 w-4" />,
      count: sidebarCounts.installed,
    },
    {
      id: "hiddenFolders",
      label: t("library.hiddenFolders.title"),
      icon: <EyeOff className="h-4 w-4" />,
      count: sidebarCounts.hiddenFolders,
      hidden: !sidebarCounts.hasHiddenFolders,
    },
    {
      id: "favoritesGallery",
      label: t("library.favoritesGallery.title") || "Favorites",
      icon: <Heart className="h-4 w-4" />,
      count: favorites.length,
    },
    {
      id: "cloud",
      label: t("library.cloudOnly.title") || "Cloud Library",
      icon: <Cloud className="h-4 w-4" />,
      count: cloudOnlyGames.length,
      hidden: !user,
    },
    {
      id: "wishlist",
      label: t("library.wishlist.title"),
      icon: <Bookmark className="h-4 w-4" />,
      count: hasAscend ? steamAccount?.wishlist?.length || 0 : 0,
      // Members without Ascend can dismiss the pitch; getting Ascend brings it back
      hidden: !hasAscend && wishlistTabHidden,
    },
    {
      id: "playLater",
      label: t("library.playLater.title") || "Play Later",
      icon: <Clock className="h-4 w-4" />,
      count: playLaterGames.length,
    },
    {
      id: "history",
      label: t("library.history.title") || "History",
      icon: <History className="h-4 w-4" />,
      count: deletedGames.length,
    },
    {
      id: "retro",
      label: t("retro.title"),
      icon: <Gamepad2 className="h-4 w-4" />,
    },
  ];
  const sidebarTabs = allSidebarTabs.filter(
    tab => !tab.hidden && !hiddenSidebarTabs.includes(tab.id)
  );

  const setSidebarTabVisible = (id, visible) => {
    const next = visible
      ? hiddenSidebarTabs.filter(tabId => tabId !== id)
      : [...new Set([...hiddenSidebarTabs, id])];
    setHiddenSidebarTabs(next);
    safeSetItem("library-hidden-tabs", JSON.stringify(next));
    // Turning the wishlist back on also undoes dismissing its Ascend pitch
    if (id === "wishlist" && visible && wishlistTabHidden) {
      localStorage.removeItem("library-wishlist-hidden");
      setWishlistTabHidden(false);
    }
    if (!visible && activeTab === id) {
      setActiveTab("all");
      if (id === "retro") {
        const params = new URLSearchParams(location.search);
        params.delete("tab");
        navigate({ search: params.toString() ? `?${params}` : "" }, { replace: true });
      }
    }
  };

  // "All Games" is the fallback page, so it can't be turned off
  const libraryPages = [
    ...sidebarTabOrder.map(id => allSidebarTabs.find(tab => tab.id === id)),
    ...allSidebarTabs.filter(tab => !sidebarTabOrder.includes(tab.id)),
  ]
    .filter(tab => tab && tab.id !== "all")
    .map(tab => ({
      id: tab.id,
      label: tab.label,
      icon: tab.icon,
      visible:
        !hiddenSidebarTabs.includes(tab.id) &&
        !(tab.id === "wishlist" && !hasAscend && wishlistTabHidden),
      hint:
        tab.id === "hiddenFolders" && tab.hidden
          ? t("library.pagesDialog.hiddenFoldersHint")
          : tab.id === "cloud" && tab.hidden
            ? t("library.pagesDialog.cloudHint")
            : undefined,
    }));

  // Subtle reminder to sync the library to the cloud if it's been a while.
  // "A while" = 3+ days since the last sync (or never synced at all).
  const daysSinceCloudSync = cloudLibraryLastSynced
    ? Math.floor(
        (Date.now() - new Date(cloudLibraryLastSynced).getTime()) / (1000 * 60 * 60 * 24)
      )
    : null;
  const showCloudSyncReminder =
    ascendAccess.hasAccess &&
    !loadingCloudGames &&
    (daysSinceCloudSync === null || daysSinceCloudSync >= 3);

  return (
    <div
      data-compat-mode={settings.compatMode ? "true" : undefined}
      className={cn(
        "fixed inset-0 flex overflow-hidden bg-background",
        settings.compatMode && "compat-library"
      )}
      style={{ top: MENU_BAR_HEIGHT_PX }}
      // The wishlist only lists Steam games, so dropping a game there means nothing
      {...(activeTab !== "wishlist" && {
        onDragEnter: handleLibraryDragEnter,
        onDragOver: handleLibraryDragOver,
        onDragLeave: handleLibraryDragLeave,
        onDrop: handleLibraryDrop,
      })}
    >
      {gameToMove && (
        <MoveToFolderDialog
          game={gameToMove}
          folders={folders}
          onMove={folderName => handleMoveToFolder(gameToMove, folderName)}
          onClose={() => setGameToMove(null)}
        />
      )}
      {/* ── Left Sidebar ─────────────────────────────────────────── */}
      <aside
        className={cn(
          "flex w-60 shrink-0 flex-col border-r border-border/30 shadow-[1px_0_0_0_hsl(var(--border)/0.15)]",
          settings.compatMode && "w-52 border-border/20 shadow-none"
        )}
      >
        {settings.compatMode && (
          <div className="border-b border-border/30 px-4 py-4">
            <p className="text-sm font-semibold tracking-tight text-foreground">
              {t("common.library")}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {sidebarCounts.all} {t("library.gamesInLibrary") || "games"}
            </p>
          </div>
        )}
        {/* ── User profile strip ── */}
        <div
          className={cn(
            "mx-3 mt-3 overflow-hidden rounded-xl border border-border/40 bg-gradient-to-br from-primary/10 via-muted/30 to-muted/10",
            settings.compatMode && "hidden"
          )}
        >
          <div className="flex items-center gap-1 p-1.5">
            <button
              className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg p-1.5 text-left transition-colors hover:bg-foreground/5"
              onClick={() => navigate("/profile")}
            >
              <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary/15 ring-2 ring-primary/25">
                <ProfileImage
                  src={userData?.photoURL}
                  className="h-10 w-10 rounded-full object-cover"
                  fallback={
                    <span className="text-sm font-semibold text-primary">
                      {getInitial(userData?.displayName, user?.displayName, username)}
                    </span>
                  }
                />
              </div>
              <div className="min-w-0 flex-1">
                {/* leading-5, not leading-none: truncate clips descenders otherwise */}
                <p className="truncate text-sm font-semibold leading-5 text-foreground">
                  {(user?.uid && (userData?.displayName || user?.displayName)) ||
                    username ||
                    "Guest"}
                </p>
                {/* Wraps rather than truncating so the label is never cut to "…" */}
                <p className="flex items-start gap-1 text-xs leading-4 text-muted-foreground">
                  <Gamepad2 className="mt-0.5 h-3 w-3 shrink-0" />
                  <span>
                    <span className="font-semibold text-foreground/90">
                      {sidebarCounts.all}
                    </span>{" "}
                    {t("library.gamesInLibrary") || "games"}
                  </span>
                </p>
              </div>
            </button>
            {ascendAccess.hasAccess && (
              <button
                title={showAscendPanel ? "Hide Ascend" : "Show Ascend"}
                onClick={async () => {
                  const next = !showAscendPanel;
                  setShowAscendPanel(next);
                  if (next && !friendsLoaded) {
                    const { friends: list } = await getFriendsList();
                    setFriends(list || []);
                    setFriendsLoaded(true);
                  }
                }}
                className={cn(
                  "shrink-0 self-stretch rounded-lg px-2 transition-colors",
                  showAscendPanel
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
              >
                <Sparkles className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* ── Ascend panel ── */}
          {showAscendPanel &&
            ascendAccess.hasAccess &&
            (() => {
              const stats = userData?.profileStats;
              const level = stats?.level ?? 1;
              const xp = stats?.xp ?? 0;
              const nextXP = level * 500;
              const pct = Math.min(100, Math.round((xp / nextXP) * 100));
              const onlineFriends = friends.filter(
                f => f.status === "online" || f.status === "busy"
              );
              return (
                <div className="border-t border-border/30 px-3 pb-3 pt-2.5">
                  {/* Level + XP */}
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-primary">
                      Level {level}
                    </span>
                    <span className="text-[10px] text-muted-foreground">
                      {xp} / {nextXP} XP
                    </span>
                  </div>
                  <div className="mb-3 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>

                  {/* Online friends */}
                  {friends.length > 0 && (
                    <div>
                      <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/60">
                        Friends{" "}
                        {onlineFriends.length > 0 && (
                          <span className="text-primary">
                            · {onlineFriends.length} online
                          </span>
                        )}
                      </p>
                      <div className="space-y-1">
                        {friends.slice(0, 5).map(friend => (
                          <div key={friend.uid} className="flex items-center gap-2">
                            <div className="relative shrink-0">
                              <ProfileImage
                                src={friend.photoURL}
                                className="h-5 w-5 rounded-full object-cover"
                                fallback={
                                  <div className="flex h-5 w-5 items-center justify-center rounded-full bg-muted text-[9px] font-bold text-muted-foreground">
                                    {getInitial(friend.displayName)}
                                  </div>
                                }
                              />
                              <span
                                className={cn(
                                  "absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full ring-1 ring-background",
                                  friend.status === "online"
                                    ? "bg-green-500"
                                    : friend.status === "busy"
                                      ? "bg-yellow-500"
                                      : "bg-muted-foreground/40"
                                )}
                              />
                            </div>
                            <span className="truncate text-[11px] text-foreground/80">
                              {friend.displayName}
                            </span>
                          </div>
                        ))}
                        {friends.length > 5 && (
                          <p className="text-[10px] text-muted-foreground">
                            +{friends.length - 5} more
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                  {friends.length === 0 && friendsLoaded && (
                    <p className="text-[11px] text-muted-foreground">No friends yet</p>
                  )}
                </div>
              );
            })()}
        </div>

        {/* ── Add to library ── */}
        <div
          data-tour="library-add"
          className={cn("flex gap-1.5 px-3 pt-3", settings.compatMode && "pt-2")}
        >
          <Button
            className={cn(
              "h-9 flex-1 gap-2 text-secondary",
              settings.compatMode && "min-w-0 whitespace-nowrap px-2 text-xs"
            )}
            onClick={() => setIsAddGameOpen(true)}
          >
            <Plus className="h-4 w-4" />
            <span className="whitespace-nowrap">
              {settings.compatMode
                ? t("library.addGame.compactTitle", { defaultValue: "Add Game" })
                : t("library.addGame.title") || "Add Game"}
            </span>
          </Button>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="icon"
                className="h-9 w-9 shrink-0"
                aria-label={t("library.moreAddOptions")}
                title={t("library.moreAddOptions")}
              >
                {isImportingGames ? (
                  <Loader className="h-4 w-4 animate-spin text-primary" />
                ) : (
                  <ChevronDown className="h-4 w-4" />
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" collisionPadding={12} className="w-72 p-1.5">
              <DropdownMenuItem
                className="gap-3 rounded-md px-2 py-2"
                onSelect={() => {
                  storeLibrary.refresh();
                  setIsImportChooserOpen(true);
                }}
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                  <Import className="h-4 w-4" />
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-sm font-medium">
                    {t("library.importChooser.menuItem")}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {t("library.importChooser.menuItemDesc")}
                  </span>
                </span>
              </DropdownMenuItem>
              {!gamePagesDisabled(settings) && (
                <DropdownMenuItem
                  className="gap-3 rounded-md px-2 py-2"
                  onSelect={() => setIsAddDownloadOpen(true)}
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                    <Download className="h-4 w-4" />
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-medium">
                      {t("library.addDownload.title")}
                    </span>
                    <span className="truncate text-xs text-muted-foreground">
                      {t("library.addDownload.menuItemDesc")}
                    </span>
                  </span>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                className="gap-3 rounded-md px-2 py-2"
                onSelect={() => setIsNewFolderOpen(true)}
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                  <FolderPlus className="h-4 w-4" />
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-sm font-medium">
                    {t("library.newFolder.create") || "New Folder"}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {t("library.newFolder.menuItemDesc")}
                  </span>
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem
                className="gap-3 rounded-md px-2 py-2"
                onSelect={() => setIsLibraryPagesOpen(true)}
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                  <PanelLeft className="h-4 w-4" />
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-sm font-medium">
                    {t("library.pagesDialog.menuItem")}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {t("library.pagesDialog.menuItemDesc")}
                  </span>
                </span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* ── Library views ── */}
        <nav
          data-tour="library-tabs"
          className={cn("space-y-0.5 px-2 pt-3", settings.compatMode && "pt-2")}
        >
          <p
            className={cn(
              "mb-1 px-2 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/60",
              settings.compatMode && "sr-only"
            )}
          >
            Library
          </p>
          {(() => {
            const orderedTabs = [
              ...sidebarTabOrder
                .map(id => sidebarTabs.find(t => t.id === id))
                .filter(Boolean),
              ...sidebarTabs.filter(t => !sidebarTabOrder.includes(t.id)),
            ];
            return orderedTabs.map((tab, index) => (
              <div
                key={tab.id}
                onDragEnter={() => {
                  dragOverTabRef.current = index;
                }}
                onDragOver={e => e.preventDefault()}
                className="group/drag relative"
              >
                {/* Grip handle — absolutely positioned, doesn't affect layout */}
                {!settings.compatMode && (
                  <div
                    draggable
                    onDragStart={e => {
                      e.stopPropagation();
                      dragTabRef.current = index;
                    }}
                    onDragEnd={e => {
                      e.stopPropagation();
                      const from = dragTabRef.current;
                      const to = dragOverTabRef.current;
                      if (from === null || to === null || from === to) {
                        dragTabRef.current = null;
                        dragOverTabRef.current = null;
                        return;
                      }
                      const newOrder = orderedTabs.map(t => t.id);
                      const [moved] = newOrder.splice(from, 1);
                      newOrder.splice(to, 0, moved);
                      setSidebarTabOrder(newOrder);
                      safeSetItem("library-tab-order", JSON.stringify(newOrder));
                      dragTabRef.current = null;
                      dragOverTabRef.current = null;
                    }}
                    className="absolute right-1 top-1/2 z-10 -translate-y-1/2 cursor-grab p-1 text-muted-foreground/25 opacity-0 transition-opacity active:cursor-grabbing group-hover/drag:opacity-100"
                  >
                    <GripVertical className="h-3 w-3" />
                  </div>
                )}

                <button
                  title={settings.compatMode ? tab.label : undefined}
                  onClick={() => {
                    setActiveTab(tab.id);
                    const params = new URLSearchParams(location.search);
                    if (tab.id === "retro") params.set("tab", "retro");
                    else {
                      params.delete("tab");
                      params.delete("saves");
                    }
                    if (
                      params.toString() !==
                      new URLSearchParams(location.search).toString()
                    )
                      navigate(
                        { search: params.toString() ? `?${params}` : "" },
                        { replace: true }
                      );
                    if (tab.id === "hiddenFolders") {
                      setSearchQuery("");
                      setFilters(prev => ({
                        ...prev,
                        favorites: false,
                        vrOnly: false,
                        onlineGames: false,
                        source: null,
                      }));
                    }
                  }}
                  className={cn(
                    "relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors",
                    settings.compatMode && "rounded-md px-2 py-1.5",
                    activeTab === tab.id
                      ? "font-semibold text-primary"
                      : "font-medium text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                  )}
                >
                  {activeTab === tab.id && (
                    <motion.span
                      layoutId="library-tab-active"
                      className="absolute inset-0 rounded-lg bg-primary/10"
                      transition={{ type: "spring", stiffness: 400, damping: 34 }}
                    />
                  )}
                  <span
                    className={cn(
                      "relative flex h-6 w-6 shrink-0 items-center justify-center rounded-md",
                      activeTab === tab.id
                        ? "bg-primary/15 text-primary"
                        : "text-muted-foreground"
                    )}
                  >
                    {tab.icon}
                  </span>
                  <span
                    className={cn(
                      "relative flex-1 text-left",
                      settings.compatMode && "truncate"
                    )}
                  >
                    {tab.label}
                  </span>
                  {!settings.compatMode && tab.count > 0 && (
                    <span
                      className={cn(
                        "relative min-w-[1.25rem] rounded px-1 py-0.5 text-center text-[10px] font-bold tabular-nums transition-transform duration-150 group-hover/drag:translate-x-[-14px]",
                        activeTab === tab.id
                          ? "bg-primary/20 text-primary"
                          : "bg-muted/80 text-muted-foreground"
                      )}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              </div>
            ));
          })()}
        </nav>

        {/* ── Spacer pushes storage to bottom ── */}
        <div className="flex-1" />

        {/* ── Library tools: less frequent actions live in one menu ── */}
        <div data-tour="library-tools" className="px-2 pb-1">
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-muted-foreground outline-none transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary data-[state=open]:bg-accent/60 data-[state=open]:text-foreground">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md">
                  <Wrench className="h-4 w-4" />
                </span>
                <span className="flex-1 text-left">{t("library.toolsMenu")}</span>
                {isSyncingLibrary ? (
                  <Loader className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="right" align="end" className="w-64">
              <DropdownMenuItem
                className="gap-2"
                onSelect={() => setIsLibraryBackupsOpen(true)}
              >
                <HardDriveDownload className="h-4 w-4 text-muted-foreground" />
                {t("library.libraryBackups.button")}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="items-start gap-2"
                disabled={isSyncingLibrary}
                onSelect={handleCloudSync}
              >
                {isSyncingLibrary ? (
                  <Loader className="mt-0.5 h-4 w-4 animate-spin text-muted-foreground" />
                ) : (
                  <CloudUpload className="mt-0.5 h-4 w-4 text-muted-foreground" />
                )}
                <span className="flex flex-col">
                  {t("library.cloudSync") || "Sync to Cloud"}
                  {!user && (
                    <span className="text-xs text-muted-foreground">
                      {t("library.signInToSync") || "Sign in to sync"}
                    </span>
                  )}
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem
                className="gap-2"
                onSelect={() => handleCalculateLibraryValue()}
              >
                <DollarSign className="h-4 w-4 text-muted-foreground" />
                <span className="flex-1">
                  {t("library.libraryValue.calculate") || "Library Value"}
                </span>
                {libraryValueData && !libraryHasChanged() && (
                  <span className="text-xs font-semibold tabular-nums text-foreground">
                    ${libraryValueData.totalValue.toFixed(2)}
                  </span>
                )}
              </DropdownMenuItem>
              {canAddToSteam() && (
                <DropdownMenuItem className="gap-2" onSelect={handleAddAllToSteam}>
                  <Gamepad2 className="h-4 w-4 text-muted-foreground" />
                  {t("library.steamShortcuts.addAllToSteam")}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* Dialogs opened from the sidebar */}
        <AlertDialog
          key="add-game-dialog"
          open={isAddGameOpen}
          onOpenChange={open => {
            setIsAddGameOpen(open);
            if (!open) setDroppedExecutablePath(null);
          }}
        >
          <AlertDialogContent className="flex max-h-[90vh] flex-col border-border bg-background sm:max-w-3xl">
            <AlertDialogHeader className="space-y-2">
              <AlertDialogTitle className="text-2xl font-bold text-foreground">
                {t("library.addGame.title")}
              </AlertDialogTitle>
              <AlertDialogDescription className="text-xs text-muted-foreground">
                {t("library.addGameDescription2")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="flex-1 overflow-y-auto py-4">
              <AddGameForm
                initialExecutablePath={droppedExecutablePath}
                onRestorePrompt={entry => setAddGameRestoreEntry(entry)}
                onLibraryChanged={loadGames}
                onSuccess={() => {
                  setIsAddGameOpen(false);
                  setDroppedExecutablePath(null);
                  setSelectedGameImage(null);
                  loadGames();
                }}
              />
            </div>
          </AlertDialogContent>
        </AlertDialog>
        <ImportGamesDialog
          open={isImportGamesOpen}
          onOpenChange={setIsImportGamesOpen}
          onLibraryChanged={loadGames}
          onBusyChange={setIsImportingGames}
        />
        <ImportFromLaunchersDialog
          open={isImportChooserOpen}
          onOpenChange={setIsImportChooserOpen}
          isScanning={isImportingGames}
          connectedStores={storeLibrary.accounts
            .filter(account => account.connected)
            .map(account => account.store)}
          onScanThisPC={() => {
            setIsImportChooserOpen(false);
            setIsImportGamesOpen(true);
          }}
          onConnectStores={() => {
            setIsImportChooserOpen(false);
            setIsStoreAccountsOpen(true);
          }}
        />
        <StoreAccountsDialog
          open={isStoreAccountsOpen}
          onOpenChange={setIsStoreAccountsOpen}
          preferences={storeLibrary.preferences}
          onPreferencesChange={storeLibrary.updatePreferences}
          onShowInLibrary={() => {
            setIsStoreAccountsOpen(false);
            setActiveTab("all");
          }}
        />
        <NewFolderDialog
          open={isNewFolderOpen}
          onOpenChange={setIsNewFolderOpen}
          onCreate={handleCreateFolder}
        />
        <AddDownloadDialog open={isAddDownloadOpen} onOpenChange={setIsAddDownloadOpen} />
        <LibraryPagesDialog
          open={isLibraryPagesOpen}
          onOpenChange={setIsLibraryPagesOpen}
          pages={libraryPages}
          onToggle={setSidebarTabVisible}
        />
        <LibraryBackupsDialog
          canManage={
            !!user &&
            ascendAccess.hasAccess &&
            (ascendAccess.isSubscribed || ascendAccess.isVerified)
          }
          open={isLibraryBackupsOpen}
          onOpenChange={setIsLibraryBackupsOpen}
          gameNames={backupGameNames}
        />

        {/* ── Storage info ── */}
        <div data-tour="library-storage" className="px-4 pb-4 pt-2">
          <div className="space-y-2 rounded-lg bg-muted/30 p-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <HardDrive className="h-3 w-3" />
                <span className="font-medium">
                  {t("library.availableSpace") || "Available"}
                </span>
              </div>
              <span className="text-xs font-semibold text-foreground">
                {storageInfo ? (
                  formatBytes(storageInfo.freeSpace)
                ) : (
                  <Loader className="h-3 w-3 animate-spin" />
                )}
              </span>
            </div>
            {storageInfo && (
              <>
                <div className="relative h-1 overflow-hidden rounded-full bg-muted/50">
                  <div
                    className="absolute left-0 top-0 h-full rounded-full bg-primary"
                    style={{
                      width: `${Math.min((totalGamesSize / storageInfo.totalSpace) * 100, 100)}%`,
                      zIndex: 2,
                    }}
                  />
                  <div
                    className="absolute left-0 top-0 h-full rounded-full bg-muted-foreground/30"
                    style={{
                      width: `${Math.min(((storageInfo.totalSpace - storageInfo.freeSpace) / storageInfo.totalSpace) * 100, 100)}%`,
                      zIndex: 1,
                    }}
                  />
                </div>
                <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                  <span>
                    {isCalculatingSize ? "…" : formatBytes(totalGamesSize)} games
                  </span>
                  <span>{formatBytes(storageInfo.totalSpace)}</span>
                </div>

                {/* Multiple directories breakdown */}
                {storageInfo.directories && storageInfo.directories.length > 1 && (
                  <>
                    <button
                      onClick={() => setShowStorageDetails(prev => !prev)}
                      className="mt-1 flex w-full items-center justify-center gap-1 rounded-md py-1 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
                    >
                      {showStorageDetails ? "Hide details" : "Show details"}
                      <svg
                        className={cn(
                          "h-3 w-3 transition-transform",
                          showStorageDetails && "rotate-180"
                        )}
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth={2}
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="m19.5 8.25-7.5 7.5-7.5-7.5"
                        />
                      </svg>
                    </button>

                    {showStorageDetails && (
                      <div className="mt-2 space-y-2 border-t border-border/40 pt-2">
                        {storageInfo.directories.map((dir, idx) => {
                          const usedPct = Math.min(
                            ((dir.totalSpace - dir.freeSpace) / dir.totalSpace) * 100,
                            100
                          );
                          const gamesPct = Math.min(
                            ((dir.gamesSize || 0) / dir.totalSpace) * 100,
                            100
                          );
                          const label = dir.path.split(/[\\/]/).pop() || dir.path;
                          return (
                            <div key={dir.path || idx} className="space-y-1">
                              <div className="flex items-center justify-between text-[10px]">
                                <span
                                  className="max-w-[7rem] truncate font-medium text-foreground/80"
                                  title={dir.path}
                                >
                                  {label}
                                </span>
                                <span className="text-muted-foreground">
                                  {formatBytes(dir.freeSpace)} free
                                </span>
                              </div>
                              <div className="relative h-1 overflow-hidden rounded-full bg-muted/50">
                                <div
                                  className="absolute left-0 top-0 h-full rounded-full bg-primary/70"
                                  style={{ width: `${gamesPct}%`, zIndex: 2 }}
                                  title={`Games: ${formatBytes(dir.gamesSize || 0)}`}
                                />
                                <div
                                  className="absolute left-0 top-0 h-full rounded-full bg-muted-foreground/20"
                                  style={{ width: `${usedPct}%`, zIndex: 1 }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </aside>

      {/* ── Main Content ─────────────────────────────────────────── */}
      <div className="flex flex-1 flex-col overflow-hidden">
        {/* Sticky toolbar */}
        <div
          className={cn(
            "flex shrink-0 flex-col gap-2 bg-background/95 px-6 py-3 shadow-[0_1px_0_0_hsl(var(--border)/0.4)] backdrop-blur-sm",
            settings.compatMode &&
              "gap-1.5 border-b border-border/30 px-4 py-2 shadow-none"
          )}
        >
          <div className="flex items-center gap-3">
            <div data-tour="library-search" className="relative min-w-0 flex-1">
              <SearchIcon className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="text"
                placeholder={t("library.searchLibrary")}
                value={searchQuery}
                onChange={e => {
                  setSearchQuery(e.target.value);
                  if (e.target.value && !isGamesTab && activeTab !== "hiddenFolders") {
                    setActiveTab("all");
                    const params = new URLSearchParams(location.search);
                    if (params.has("tab")) {
                      params.delete("tab");
                      params.delete("saves");
                      navigate(
                        { search: params.toString() ? `?${params}` : "" },
                        { replace: true }
                      );
                    }
                  }
                }}
                className="h-9 pl-9"
              />
            </div>

            <TooltipProvider>
              {(isGamesTab ||
                activeTab === "favorites" ||
                activeTab === "hiddenFolders") && (
                <div
                  data-tour="library-view"
                  className="flex h-9 items-center rounded-lg border border-border/60 bg-card p-0.5"
                >
                  {[
                    { mode: "grid", icon: LayoutGrid, label: t("library.view.grid") },
                    { mode: "list", icon: ListIcon, label: t("library.view.list") },
                  ].map(({ mode, icon: Icon, label }) => (
                    <Tooltip key={mode}>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          aria-label={label}
                          aria-pressed={viewMode === mode}
                          onClick={() => setViewMode(mode)}
                          className={cn(
                            "flex h-full items-center justify-center rounded-md px-2.5 transition-all",
                            viewMode === mode
                              ? "bg-primary/10 text-primary shadow-sm"
                              : "text-muted-foreground hover:bg-accent hover:text-foreground"
                          )}
                        >
                          <Icon className="h-4 w-4" />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent className="text-secondary">{label}</TooltipContent>
                    </Tooltip>
                  ))}
                </div>
              )}
              <DropdownMenu open={isDropdownOpen} onOpenChange={setIsDropdownOpen}>
                <DropdownMenuTrigger asChild>
                  {(() => {
                    const activeFilterCount = [
                      filters.vrOnly,
                      filters.onlineGames,
                      filters.source,
                    ].filter(Boolean).length;
                    const hasActiveFilters =
                      activeFilterCount > 0 ||
                      sortMode !== "alpha" ||
                      sortOrder !== "asc" ||
                      folderPlacement !== "first" ||
                      groupBy !== "none";
                    return (
                      <button
                        type="button"
                        data-tour="library-filters"
                        className={cn(
                          "flex h-9 items-center gap-2 rounded-lg border px-3 text-sm font-medium transition-all",
                          hasActiveFilters
                            ? "border-primary/50 bg-primary/10 text-primary hover:bg-primary/15"
                            : "border-border/60 bg-card text-muted-foreground hover:bg-accent hover:text-foreground"
                        )}
                      >
                        <SlidersHorizontal className="h-4 w-4 shrink-0" />
                        <span>{t("search.filters") || "Filter"}</span>
                        {hasActiveFilters && (
                          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-secondary">
                            {activeFilterCount +
                              (sortMode !== "alpha" || sortOrder !== "asc" ? 1 : 0) +
                              (folderPlacement !== "first" ? 1 : 0) +
                              (groupBy !== "none" ? 1 : 0)}
                          </span>
                        )}
                      </button>
                    );
                  })()}
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56 p-1.5">
                  {/* Sort section */}
                  <p className="px-2 pb-1 pt-0.5 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/60">
                    {t("library.sort.title")}
                  </p>
                  {[
                    {
                      label: t("library.sort.aToZ"),
                      icon: <ArrowUpAZ className="h-4 w-4" />,
                      active: sortMode === "alpha" && sortOrder === "asc",
                      onClick: () => {
                        setSortOrder("asc");
                        setSortMode("alpha");
                      },
                    },
                    {
                      label: t("library.sort.zToA"),
                      icon: <ArrowDownAZ className="h-4 w-4" />,
                      active: sortMode === "alpha" && sortOrder === "desc",
                      onClick: () => {
                        setSortOrder("desc");
                        setSortMode("alpha");
                      },
                    },
                    {
                      label: t("library.sort.mostPlayed"),
                      icon: <Timer className="h-4 w-4" />,
                      active: sortMode === "playtime",
                      onClick: () => setSortMode("playtime"),
                    },
                    {
                      label: t("library.sort.lastPlayed"),
                      icon: <History className="h-4 w-4" />,
                      active: sortMode === "lastPlayed",
                      onClick: () => setSortMode("lastPlayed"),
                    },
                    {
                      label: t("library.sort.lastInstalled"),
                      icon: <Clock className="h-4 w-4" />,
                      active: sortMode === "installed",
                      onClick: () => setSortMode("installed"),
                    },
                  ].map(item => (
                    <DropdownMenuItem
                      key={item.label}
                      onClick={item.onClick}
                      className={cn(
                        "cursor-pointer",
                        item.active
                          ? "bg-primary/10 font-medium text-primary"
                          : "text-foreground"
                      )}
                    >
                      <span
                        className={cn(
                          "mr-2 flex h-6 w-6 shrink-0 items-center justify-center rounded-md",
                          item.active
                            ? "bg-primary/20 text-primary"
                            : "bg-muted/60 text-muted-foreground"
                        )}
                      >
                        {item.icon}
                      </span>
                      {item.label}
                      {item.active && (
                        <span className="ml-auto h-1.5 w-1.5 rounded-full bg-primary" />
                      )}
                    </DropdownMenuItem>
                  ))}

                  <DropdownMenuSeparator className="my-1.5" />

                  <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/60">
                    {t("library.sort.folderPlacement")}
                  </p>
                  {["first", "last"].map(placement => (
                    <DropdownMenuItem
                      key={placement}
                      onClick={() => setFolderPlacement(placement)}
                      className={cn(
                        "cursor-pointer",
                        folderPlacement === placement &&
                          "bg-primary/10 font-medium text-primary"
                      )}
                    >
                      <FolderOpen className="mr-2 h-4 w-4" />
                      {t(
                        placement === "first"
                          ? "library.sort.foldersFirst"
                          : "library.sort.foldersLast"
                      )}
                      {folderPlacement === placement && (
                        <span className="ml-auto h-1.5 w-1.5 rounded-full bg-primary" />
                      )}
                    </DropdownMenuItem>
                  ))}
                  <DropdownMenuSeparator className="my-1.5" />

                  {/* Group By section */}
                  <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/60">
                    {t("library.sort.groupBy")}
                  </p>
                  {[
                    {
                      label: t("library.sort.groupNone"),
                      icon: <SquareLibrary className="h-4 w-4" />,
                      active: groupBy === "none",
                      onClick: () => setGroupBy("none"),
                    },
                    {
                      label: t("library.sort.groupByDirectory"),
                      icon: <HardDriveDownload className="h-4 w-4" />,
                      active: groupBy === "directory",
                      onClick: () => setGroupBy("directory"),
                    },
                  ].map(item => (
                    <DropdownMenuItem
                      key={item.label}
                      onClick={item.onClick}
                      className={cn(
                        "cursor-pointer",
                        item.active
                          ? "bg-primary/10 font-medium text-primary"
                          : "text-foreground"
                      )}
                    >
                      <span
                        className={cn(
                          "mr-2 flex h-6 w-6 shrink-0 items-center justify-center rounded-md",
                          item.active
                            ? "bg-primary/20 text-primary"
                            : "bg-muted/60 text-muted-foreground"
                        )}
                      >
                        {item.icon}
                      </span>
                      {item.label}
                      {item.active && (
                        <span className="ml-auto h-1.5 w-1.5 rounded-full bg-primary" />
                      )}
                    </DropdownMenuItem>
                  ))}

                  <DropdownMenuSeparator className="my-1.5" />

                  {/* Filters section */}
                  <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/60">
                    {t("search.filters") || "Filters"}
                  </p>
                  <DropdownMenuItem
                    onClick={() =>
                      setFilters(prev => ({ ...prev, vrOnly: !prev.vrOnly }))
                    }
                    className={cn(
                      "cursor-pointer",
                      filters.vrOnly
                        ? "bg-primary/10 font-medium text-primary"
                        : "text-foreground"
                    )}
                  >
                    <span
                      className={cn(
                        "mr-2 flex h-6 w-6 shrink-0 items-center justify-center rounded-md",
                        filters.vrOnly
                          ? "bg-primary/20 text-primary"
                          : "bg-muted/60 text-muted-foreground"
                      )}
                    >
                      <svg
                        className="h-4 w-4"
                        viewBox="0 0 24 24"
                        fill="none"
                        xmlns="http://www.w3.org/2000/svg"
                      >
                        <path
                          d="M2 10C2 8.89543 2.89543 8 4 8H20C21.1046 8 22 8.89543 22 10V17C22 18.1046 21.1046 19 20 19H16.1324C15.4299 19 14.7788 18.6314 14.4174 18.029L12.8575 15.4292C12.4691 14.7818 11.5309 14.7818 11.1425 15.4292L9.58261 18.029C9.22116 18.6314 8.57014 19 7.86762 19H4C2.89543 19 2 18.1046 2 17V10Z"
                          stroke="currentColor"
                          strokeWidth={1.3}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                        <path
                          d="M3.81253 6.7812C4.5544 5.6684 5.80332 5 7.14074 5H16.8593C18.1967 5 19.4456 5.6684 20.1875 6.7812L21 8H3L3.81253 6.7812Z"
                          stroke="currentColor"
                          strokeWidth={1.3}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </span>
                    {t("library.filters.vrGames")}
                    {filters.vrOnly && (
                      <span className="ml-auto h-1.5 w-1.5 rounded-full bg-primary" />
                    )}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() =>
                      setFilters(prev => ({ ...prev, onlineGames: !prev.onlineGames }))
                    }
                    className={cn(
                      "cursor-pointer",
                      filters.onlineGames
                        ? "bg-primary/10 font-medium text-primary"
                        : "text-foreground"
                    )}
                  >
                    <span
                      className={cn(
                        "mr-2 flex h-6 w-6 shrink-0 items-center justify-center rounded-md",
                        filters.onlineGames
                          ? "bg-primary/20 text-primary"
                          : "bg-muted/60 text-muted-foreground"
                      )}
                    >
                      <Gamepad2 className="h-4 w-4" />
                    </span>
                    {t("library.filters.onlineGames")}
                    {filters.onlineGames && (
                      <span className="ml-auto h-1.5 w-1.5 rounded-full bg-primary" />
                    )}
                  </DropdownMenuItem>
                  {librarySources.length > 1 && (
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger
                        className={cn(
                          "cursor-pointer",
                          filters.source
                            ? "bg-primary/10 font-medium text-primary"
                            : "text-foreground"
                        )}
                      >
                        <span
                          className={cn(
                            "mr-2 flex h-6 w-6 shrink-0 items-center justify-center rounded-md",
                            filters.source
                              ? "bg-primary/20 text-primary"
                              : "bg-muted/60 text-muted-foreground"
                          )}
                        >
                          <Store className="h-4 w-4" />
                        </span>
                        <span className="truncate">
                          {filters.source
                            ? sourceLabel(filters.source)
                            : t("library.filters.source.label")}
                        </span>
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent className="min-w-44">
                        {[null, ...librarySources].map(source => (
                          <DropdownMenuItem
                            key={source || "all"}
                            onClick={() => setFilters(prev => ({ ...prev, source }))}
                            className={cn(
                              "cursor-pointer",
                              filters.source === source
                                ? "bg-primary/10 font-medium text-primary"
                                : "text-foreground"
                            )}
                          >
                            {source
                              ? sourceLabel(source)
                              : t("library.filters.source.all")}
                            {filters.source === source && (
                              <span className="ml-auto h-1.5 w-1.5 rounded-full bg-primary" />
                            )}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                  )}
                  {activeTab !== "installed" && (
                    <>
                      <DropdownMenuItem
                        onClick={() =>
                          setCollectionDisplay(prev => ({
                            ...prev,
                            playLater: !prev.playLater,
                          }))
                        }
                        className={cn(
                          "cursor-pointer",
                          collectionDisplay.playLater
                            ? "bg-primary/10 font-medium text-primary"
                            : "text-foreground"
                        )}
                      >
                        <span
                          className={cn(
                            "mr-2 flex h-6 w-6 shrink-0 items-center justify-center rounded-md",
                            collectionDisplay.playLater
                              ? "bg-primary/20 text-primary"
                              : "bg-muted/60 text-muted-foreground"
                          )}
                        >
                          <Clock className="h-4 w-4" />
                        </span>
                        {t("library.filters.showPlayLater")}
                        {collectionDisplay.playLater && (
                          <span className="ml-auto h-1.5 w-1.5 rounded-full bg-primary" />
                        )}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() =>
                          setCollectionDisplay(prev => ({
                            ...prev,
                            history: !prev.history,
                          }))
                        }
                        className={cn(
                          "cursor-pointer",
                          collectionDisplay.history
                            ? "bg-primary/10 font-medium text-primary"
                            : "text-foreground"
                        )}
                      >
                        <span
                          className={cn(
                            "mr-2 flex h-6 w-6 shrink-0 items-center justify-center rounded-md",
                            collectionDisplay.history
                              ? "bg-primary/20 text-primary"
                              : "bg-muted/60 text-muted-foreground"
                          )}
                        >
                          <History className="h-4 w-4" />
                        </span>
                        {t("library.filters.showHistory")}
                        {collectionDisplay.history && (
                          <span className="ml-auto h-1.5 w-1.5 rounded-full bg-primary" />
                        )}
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>

              {isGamesTab && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      className={cn(
                        "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border transition-all",
                        selectionMode
                          ? "border-primary/50 bg-primary/10 text-primary hover:bg-primary/15"
                          : "border-border/60 bg-card text-muted-foreground hover:bg-accent hover:text-foreground"
                      )}
                      type="button"
                      aria-label={t("library.multiselect")}
                      aria-pressed={selectionMode}
                      disabled={isBulkRemoving}
                      onClick={() => {
                        setSelectionMode(prev => !prev);
                        setSelectedGames([]);
                      }}
                    >
                      <CheckSquareIcon className="h-4 w-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent className="text-secondary">
                    {t("library.multiselect")}
                  </TooltipContent>
                </Tooltip>
              )}
            </TooltipProvider>
          </div>

          {isGamesTab && selectionMode && (
            <div className="flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-primary/20 bg-primary/5 py-1 pl-3 pr-1">
              <span className="text-sm font-semibold text-primary" aria-live="polite">
                {t("library.tools.selectedCount", {
                  count: selectedGames.length,
                  defaultValue: "{{count}} selected",
                })}
              </span>
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label={t("library.selectionHint")}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
                    >
                      <Info className="h-3.5 w-3.5" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs text-secondary">
                    {t("library.selectionHint")}
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
              <div className="ml-auto flex flex-wrap items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8"
                  disabled={
                    isBulkRemoving ||
                    !tabGames.some(
                      game =>
                        !game.isFolder &&
                        !game._isDownloading &&
                        !game._isQueued &&
                        (game.isCustom || game._isStoreOwned)
                    )
                  }
                  onClick={() =>
                    setSelectedGames(prev => [
                      ...new Set([
                        ...prev,
                        ...tabGames
                          .filter(
                            game =>
                              !game.isFolder &&
                              !game._isDownloading &&
                              !game._isQueued &&
                              (game.isCustom || game._isStoreOwned)
                          )
                          .map(getLibraryCardKey),
                      ]),
                    ])
                  }
                >
                  {t("library.selectAllVisible")}
                </Button>
                {selectedGames.length > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8"
                    disabled={isBulkRemoving}
                    onClick={() => setSelectedGames([])}
                  >
                    {t("library.clearSelection")}
                  </Button>
                )}
                <Button
                  variant="destructive"
                  size="sm"
                  className="h-8"
                  disabled={selectedGames.length === 0 || isBulkRemoving}
                  onClick={handleBulkRemove}
                >
                  {isBulkRemoving ? (
                    <Loader className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <Trash2 className="mr-2 h-4 w-4" />
                  )}
                  {t("library.tools.removeAction", { defaultValue: "Remove" })}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground"
                  aria-label={t("common.cancel")}
                  disabled={isBulkRemoving}
                  onClick={() => {
                    setSelectionMode(false);
                    setSelectedGames([]);
                  }}
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}

          {error && <div className="text-destructive text-sm">{error}</div>}
        </div>

        {/* Scrollable game grid */}
        <div
          className={cn(
            "flex-1 overflow-y-auto px-6 pt-5",
            activeTab === "retro" ? "pb-6" : "pb-28"
          )}
        >
          {/* ── Tab page header ── */}
          {activeTab !== "favoritesGallery" &&
            (() => {
              const tabMeta = {
                hiddenFolders: {
                  icon: <EyeOff className="h-5 w-5 text-primary" />,
                  title: t("library.hiddenFolders.title"),
                  subtitle: t("library.hiddenFolders.description"),
                },
                all: {
                  icon: <SquareLibrary className="h-5 w-5 text-primary" />,
                  title: t("library.pageTitle") || "My Library",
                  subtitle: t("library.pageSubtitle") || "All your games in one place.",
                },
                installed: {
                  icon: <HardDrive className="h-5 w-5 text-primary" />,
                  title: t("library.installed.title"),
                  subtitle: t("library.installed.subtitle"),
                },
                cloud: {
                  icon: <Cloud className="h-5 w-5 text-primary" />,
                  title: t("library.cloudOnly.title") || "Cloud Library",
                  subtitle:
                    t("library.cloudOnly.subtitle") ||
                    "Games stored in your cloud backup.",
                },
                playLater: {
                  icon: <Clock className="h-5 w-5 text-primary" />,
                  title: t("library.playLater.title") || "Play Later",
                  subtitle:
                    t("library.playLater.subtitle") ||
                    "Games you've saved to download later.",
                },
                history: {
                  icon: <History className="h-5 w-5 text-primary" />,
                  title: t("library.history.title") || "History",
                  subtitle:
                    t("library.history.subtitle") ||
                    "Games you've removed. Their playtime and stats are preserved here.",
                },
              };
              const meta = tabMeta[activeTab];
              if (!meta) return null;
              return (
                <div className="mb-6 flex items-center gap-4">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-primary/10">
                    {React.cloneElement(meta.icon, { className: "h-6 w-6 text-primary" })}
                  </div>
                  <div className="flex flex-col gap-0">
                    <h2 className="text-2xl font-bold leading-none text-foreground">
                      {meta.title}
                    </h2>
                    {meta.subtitle && (
                      <p className="text-sm text-muted-foreground">{meta.subtitle}</p>
                    )}
                  </div>
                </div>
              );
            })()}

          {/* ── Cloud sync reminder ── */}
          {isGamesTab && library.pendingCount > 0 && (
            <Button
              variant="outline"
              size="sm"
              className="mb-6 gap-2"
              onClick={library.review}
            >
              <EyeOff className="h-4 w-4" />
              {t("library.duplicateInstalls.reviewPending", {
                count: library.pendingCount,
                defaultValue: "Review unresolved duplicates ({{count}})",
              })}
            </Button>
          )}
          {isGamesTab && showCloudSyncReminder && (
            <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/20 bg-amber-500/5 px-4 py-3">
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/10">
                  <CloudUpload className="h-4 w-4 text-amber-500" />
                </div>
                <p className="text-sm text-muted-foreground">
                  {daysSinceCloudSync === null
                    ? t("library.cloudSyncReminder.neverSynced") ||
                      "You haven't synced your library to the cloud yet."
                    : t("library.cloudSyncReminder.stale", {
                        days: daysSinceCloudSync,
                      }) ||
                      `You haven't synced your library in ${daysSinceCloudSync} days.`}
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                className="shrink-0 gap-2 border-amber-500/30 text-amber-600 hover:bg-amber-500/10 hover:text-amber-600 dark:text-amber-400"
                onClick={handleCloudSync}
                disabled={isSyncingLibrary}
              >
                {isSyncingLibrary ? (
                  <Loader className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CloudUpload className="h-3.5 w-3.5" />
                )}
                {isSyncingLibrary
                  ? t("library.cloudSyncReminder.syncing") || "Syncing..."
                  : t("library.cloudSyncReminder.syncNow") || "Sync Now"}
              </Button>
            </div>
          )}

          {/* ── All Games / Favorites tab ── */}
          {(isGamesTab || activeTab === "favorites" || activeTab === "hiddenFolders") &&
            (() => {
              const renderGameCard = game => {
                const cardKey = getLibraryCardKey(game);
                const resolvedFolder = game.isFolder
                  ? resolvedFoldersByName.get(game.game)
                  : null;
                return (
                  <DeferredLibraryCard
                    key={cardKey}
                    viewMode={viewMode}
                    name={game.game || game.name}
                  >
                    {game._collection ? (
                      <DraggableGameCard game={game} disabled={selectionMode}>
                        <CollectionGameCard
                          game={game}
                          viewMode={viewMode}
                          disabled={selectionMode}
                          onMoveToFolder={handleRequestMoveToFolder}
                          onOpen={handleOpenCollectionGame}
                          onRemove={
                            game._collection === "playLater"
                              ? handleRemovePlayLaterGame
                              : undefined
                          }
                        />
                      </DraggableGameCard>
                    ) : game._isStoreOwned ? (
                      <DraggableGameCard game={game} disabled={selectionMode}>
                        <StoreOwnedGameCard
                          game={game}
                          viewMode={viewMode}
                          selectionMode={selectionMode}
                          isSelected={selectedGamesSet.has(cardKey)}
                          onSelect={handleSelectGame}
                          favorite={favoritesSet.has(game.game)}
                          onToggleFavorite={toggleFavorite}
                          onRemove={hideStoreGame}
                          onRename={renameStoreGame}
                          onMoveToFolder={handleRequestMoveToFolder}
                        />
                      </DraggableGameCard>
                    ) : game.isFolder ? (
                      <DroppableFolderCard
                        folder={game}
                        onOpen={openFolder}
                        onDropGame={handleMoveToFolder}
                      >
                        <FolderCard
                          name={game.game || game.name}
                          onClick={openFolder}
                          folder={resolvedFolder?.folder || game}
                          refreshKey={resolvedFolder?.items.length ?? 0}
                          variant={viewMode}
                          updateCount={resolvedFolder?.updateCount ?? 0}
                        />
                      </DroppableFolderCard>
                    ) : (
                      <DraggableGameCard game={game} disabled={selectionMode}>
                        <InstalledGameCard
                          game={game}
                          onPlay={handlePlayGame}
                          isFavorite={favoritesSet.has(game.game || game.name)}
                          onToggleFavorite={toggleFavorite}
                          selectionMode={selectionMode}
                          isSelected={selectedGamesSet.has(cardKey)}
                          onSelectCheckbox={handleSelectGame}
                          updateInfo={game.gameID ? gameUpdates[game.gameID] : null}
                          onRemoved={handleGameRemoved}
                          onMoveToFolder={handleRequestMoveToFolder}
                          viewMode={viewMode}
                        />
                      </DraggableGameCard>
                    )}
                  </DeferredLibraryCard>
                );
              };

              const gridClass =
                viewMode === "list"
                  ? "flex flex-col gap-2"
                  : "grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6";

              if (groupBy === "directory") {
                // Build directory groups from all filtered games so each section is complete
                const dirGroups = new Map();
                tabGames.forEach(game => {
                  const dir = game._collection
                    ? t(`library.${game._collection}.title`)
                    : game._isStoreOwned
                      ? storeNames[game.store]
                      : game._sourceDir || t("library.sort.addedGames");
                  if (!dirGroups.has(dir)) dirGroups.set(dir, []);
                  dirGroups.get(dir).push(game);
                });

                return (
                  <DndProvider backend={HTML5Backend}>
                    {dirGroups.size === 0 && (
                      <div className="flex flex-col items-center justify-center py-24 text-center">
                        <SquareLibrary className="mb-4 h-12 w-12 text-muted-foreground/30" />
                        <p className="text-sm text-muted-foreground">
                          {t("library.noGamesFound")}
                        </p>
                      </div>
                    )}
                    {[...dirGroups.entries()].map(([dir, dirGames]) => {
                      const label = dir.split(/[\\/]/).pop() || dir;
                      return (
                        <div key={dir} className="mb-8">
                          <div className="mb-3 flex items-center gap-2">
                            <HardDriveDownload className="h-3.5 w-3.5 shrink-0 text-primary/70" />
                            <span
                              className="text-xs font-semibold uppercase tracking-widest text-muted-foreground/70"
                              title={dir}
                            >
                              {label}
                            </span>
                            <span className="rounded bg-muted/60 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-muted-foreground">
                              {dirGames.length}
                            </span>
                            <div className="ml-1 flex-1 border-t border-border/30" />
                          </div>
                          <div className={gridClass}>{dirGames.map(renderGameCard)}</div>
                        </div>
                      );
                    })}
                  </DndProvider>
                );
              }

              return (
                <DndProvider backend={HTML5Backend}>
                  {tabGames.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-24 text-center">
                      <SquareLibrary className="mb-4 h-12 w-12 text-muted-foreground/30" />
                      <p className="text-sm text-muted-foreground">
                        {activeTab === "favorites"
                          ? t("library.filters.favorites.empty")
                          : t("library.noGamesFound") || "No games found"}
                      </p>
                    </div>
                  ) : (
                    <div className={gridClass}>{tabGames.map(renderGameCard)}</div>
                  )}
                </DndProvider>
              );
            })()}

          {activeTab === "retro" && (
            <React.Suspense
              fallback={
                <div className="flex justify-center py-20">
                  <Loader className="h-8 w-8 animate-spin" />
                </div>
              }
            >
              <Retro />
            </React.Suspense>
          )}

          {/* ── Cloud Library tab ── */}
          {activeTab === "cloud" && (
            <>
              {loadingCloudGames ? (
                <div className="flex items-center justify-center py-24">
                  <Loader className="h-8 w-8 animate-spin text-primary" />
                </div>
              ) : cloudOnlyGames.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-24 text-center">
                  <Cloud className="mb-4 h-12 w-12 text-muted-foreground/30" />
                  <p className="text-sm text-muted-foreground">
                    {t("library.cloudOnly.empty") || "No cloud-only games"}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                  {cloudOnlyGames.map(game => (
                    <CloudOnlyGameCard
                      key={getLibraryCardKey(game)}
                      game={game}
                      imageData={cloudGameImages[game.name]}
                      onRestore={() => handleRestoreFromCloud(game)}
                      isRestoring={restoringGame === game.name}
                      onDelete={() => handleDeleteFromCloud(game)}
                      isDeleting={deletingCloudGame === game.name}
                    />
                  ))}
                </div>
              )}
            </>
          )}

          {/* ── Steam wishlist tab (Ascend) ── */}
          {activeTab === "wishlist" && (
            <WishlistTab
              hasAscend={hasAscend}
              steamAccount={steamAccount}
              onConnectSteam={() => setIsStoreAccountsOpen(true)}
              onHide={() => {
                safeSetItem("library-wishlist-hidden", "true");
                setWishlistTabHidden(true);
                setActiveTab("all");
              }}
            />
          )}

          {/* ── Play Later tab ── */}
          {activeTab === "playLater" && (
            <>
              {playLaterGames.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-24 text-center">
                  <Clock className="mb-4 h-12 w-12 text-muted-foreground/30" />
                  <p className="text-sm text-muted-foreground">
                    {t("library.playLater.empty") || "No games in Play Later"}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                  {playLaterGames.map(game => (
                    <PlayLaterGameCard
                      key={getLibraryCardKey(game)}
                      game={game}
                      onDownload={() => handleDownloadPlayLater(game)}
                      onRemove={() => handleRemoveFromPlayLater(game.game)}
                    />
                  ))}
                </div>
              )}
            </>
          )}

          {/* ── History tab (games deleted with "Save Data") ── */}
          {activeTab === "history" && (
            <>
              {deletedGames.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-24 text-center">
                  <History className="mb-4 h-12 w-12 text-muted-foreground/30" />
                  <p className="text-sm font-medium text-foreground">
                    {t("library.history.empty") || "No game history yet"}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t("library.history.emptyHint") ||
                      'Delete a game and choose "Save Data" to keep it here.'}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                  {deletedGames.map(game => (
                    <DeletedGameCard
                      key={getLibraryCardKey(game)}
                      game={game}
                      onRestore={() => handleRestoreDeletedGame(game)}
                      onRemove={() => handleRemoveFromHistory(game)}
                      isRestoring={restoringDeletedGame === (game.game || game.name)}
                    />
                  ))}
                </div>
              )}
            </>
          )}

          {/* ── Favorites Gallery tab ── */}
          {activeTab === "favoritesGallery" &&
            (() => {
              // Installed games that are favorited
              const installedFavNames = new Set(
                games.filter(g => !g.isFolder).map(g => g.game || g.name)
              );
              // Stub entries for favorited games not yet installed
              const favMeta = JSON.parse(
                localStorage.getItem("game-favorites-meta") || "{}"
              );
              const uninstalledFavStubs = favorites
                .filter(name => !installedFavNames.has(name))
                .map(name => {
                  const meta = favMeta[name] || {};
                  // If this game was uninstalled with "save data" chosen, its stats
                  // live on in the History stub — merge them in so playtime doesn't
                  // appear lost in the Favorites gallery.
                  const historyStub = deletedGames.find(g => (g.game || g.name) === name);
                  return {
                    game: name,
                    name,
                    _isStub: true,
                    ...meta,
                    ...(historyStub && {
                      playTime: historyStub.playTime || meta.playTime || 0,
                      playTimeAdjustment: historyStub.playTimeAdjustment,
                      lastPlayed: historyStub.lastPlayed || meta.lastPlayed || null,
                      launchCount: historyStub.launchCount || meta.launchCount || 0,
                    }),
                  };
                });
              const favGames = [
                ...games.filter(g => !g.isFolder && favorites.includes(g.game || g.name)),
                ...uninstalledFavStubs,
              ];

              // Collect all genres from favorite games
              const genreSet = new Set();
              favGames.forEach(g => {
                const cats = Array.isArray(g.category) ? g.category : [];
                cats.forEach(c => genreSet.add(c));
              });
              const allGenres = [
                "all",
                ...visibleCategories(
                  Array.from(genreSet),
                  settings.seeInappropriateContent
                ).sort(),
              ];

              // Filter by genre
              const genreFiltered =
                favGalleryGenreFilter === "all"
                  ? favGames
                  : favGames.filter(g => {
                      const cats = Array.isArray(g.category) ? g.category : [];
                      return cats.includes(favGalleryGenreFilter);
                    });

              // Sort
              const sorted = [...genreFiltered].sort((a, b) => {
                const aName = a.game || a.name || "";
                const bName = b.game || b.name || "";
                switch (favGallerySortMode) {
                  case "rating": {
                    const ar = gameRatings[aName] || 0;
                    const br = gameRatings[bName] || 0;
                    return br !== ar ? br - ar : aName.localeCompare(bName);
                  }
                  case "playtime": {
                    const at = displayPlayTime(a) || 0;
                    const bt = displayPlayTime(b) || 0;
                    return bt !== at ? bt - at : aName.localeCompare(bName);
                  }
                  case "recentlyPlayed":
                    return lastPlayedTime(b) - lastPlayedTime(a);
                  case "recentlyAdded": {
                    const aa = a.addedAt || 0;
                    const ba = b.addedAt || 0;
                    return ba - aa;
                  }
                  case "alpha":
                  default:
                    return aName.localeCompare(bName);
                }
              });

              const sortOptions = [
                {
                  id: "rating",
                  label:
                    t("library.favoritesGallery.sort.highestRating") || "Highest Rating",
                },
                {
                  id: "playtime",
                  label: t("library.favoritesGallery.sort.mostPlayed") || "Most Played",
                },
                {
                  id: "recentlyPlayed",
                  label:
                    t("library.favoritesGallery.sort.recentlyPlayed") ||
                    "Recently Played",
                },
                {
                  id: "recentlyAdded",
                  label:
                    t("library.favoritesGallery.sort.recentlyAdded") || "Recently Added",
                },
                { id: "alpha", label: t("library.sort.aToZ") || "A → Z" },
              ];

              return (
                <div className="space-y-5">
                  {/* Header */}
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-4">
                        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-primary/10">
                          <Heart className="h-6 w-6 text-primary" />
                        </div>
                        <div className="flex flex-col gap-0">
                          <h2 className="text-2xl font-bold leading-none text-foreground">
                            {t("library.favoritesGallery.title") || "Favorites"}
                          </h2>
                          <p className="text-sm text-muted-foreground">
                            {t("library.favoritesGallery.subtitle") ||
                              "Your favorite games, rated and organized by you."}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* Sort dropdown */}
                    <div className="flex shrink-0 items-center gap-2">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button className="flex items-center gap-1.5 rounded-lg border border-border/60 bg-card px-3 py-1.5 text-sm font-medium text-foreground transition-colors hover:bg-accent">
                            <SlidersHorizontal className="h-3.5 w-3.5 text-muted-foreground" />
                            {t("library.favoritesGallery.sortBy") || "Sort by"}
                            <span className="ml-1 text-primary">
                              {sortOptions.find(s => s.id === favGallerySortMode)
                                ?.label || "Highest Rating"}
                            </span>
                            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-48">
                          {sortOptions.map(opt => (
                            <DropdownMenuItem
                              key={opt.id}
                              className={cn(
                                "cursor-pointer",
                                favGallerySortMode === opt.id &&
                                  "bg-primary/10 font-medium text-primary"
                              )}
                              onClick={() => setFavGallerySortMode(opt.id)}
                            >
                              {opt.label}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>

                  {/* Genre filter chips */}
                  {allGenres.length > 1 && (
                    <div className="flex flex-wrap gap-2">
                      {allGenres.map(genre => {
                        const count =
                          genre === "all"
                            ? favGames.length
                            : favGames.filter(g =>
                                (Array.isArray(g.category) ? g.category : []).includes(
                                  genre
                                )
                              ).length;
                        return (
                          <button
                            key={genre}
                            onClick={() => setFavGalleryGenreFilter(genre)}
                            className={cn(
                              "flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold transition-all",
                              favGalleryGenreFilter === genre
                                ? "bg-primary text-secondary shadow-sm"
                                : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground"
                            )}
                          >
                            <span className="capitalize">
                              {genre === "all"
                                ? t("library.favoritesGallery.allGames") || "All Games"
                                : genre}
                            </span>
                            <span
                              className={cn(
                                "rounded px-1 py-0.5 text-[10px] font-bold tabular-nums",
                                favGalleryGenreFilter === genre
                                  ? "bg-secondary/20 text-secondary"
                                  : "bg-muted text-muted-foreground"
                              )}
                            >
                              {count}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Gallery grid */}
                  {sorted.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-24 text-center">
                      <Heart className="mb-4 h-12 w-12 text-muted-foreground/30" />
                      <p className="text-sm font-medium text-foreground">
                        {t("library.favoritesGallery.empty") || "No favorites yet"}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {t("library.favoritesGallery.emptyHint") ||
                          "Hover over a game and click the heart icon to add it here."}
                      </p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                      {sorted.map(game => (
                        <FavoritesGalleryCard
                          key={getLibraryCardKey(game)}
                          game={game}
                          rating={gameRatings[game.game || game.name] || 0}
                          onRate={rating => setGameRating(game.game || game.name, rating)}
                          status={gameStatuses[game.game || game.name] || null}
                          onSetStatus={status =>
                            setGameStatus(game.game || game.name, status)
                          }
                          onPlay={() => !game._isStub && handlePlayGame(game)}
                          onDownload={
                            game._isStub
                              ? async () => {
                                  // Look up full game data from local index so the Download page
                                  // receives download_links, version, size, etc.
                                  const favMeta = JSON.parse(
                                    localStorage.getItem("game-favorites-meta") || "{}"
                                  );
                                  const meta = favMeta[game.game || game.name] || {};
                                  let fullGame = null;
                                  const gid = game.gameID || meta.gameID;
                                  if (gid) {
                                    try {
                                      fullGame = await gameService.findGameByGameID(gid);
                                    } catch {
                                      /* fall through */
                                    }
                                  }
                                  if (!fullGame && (game.game || game.name)) {
                                    try {
                                      const results = await gameService.searchGames(
                                        game.game || game.name
                                      );
                                      fullGame =
                                        results.find(
                                          r => r.game === (game.game || game.name)
                                        ) || null;
                                    } catch {
                                      /* fall through */
                                    }
                                  }
                                  navigate("/download", {
                                    state: { gameData: fullGame || { ...game, ...meta } },
                                  });
                                }
                              : undefined
                          }
                          onUnfavorite={() => toggleFavorite(game.game || game.name)}
                          onRemoved={handleGameRemoved}
                          onMoveToFolder={
                            !game._isStub && !game._isDownloading
                              ? () => setGameToMove(game)
                              : undefined
                          }
                        />
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
        </div>
      </div>

      <LibraryConflictDialog
        conflict={library.conflict}
        resolve={library.resolve}
        onLater={library.defer}
      />
      {/* Library Value Dialog */}
      <AlertDialog open={isLibraryValueOpen} onOpenChange={setIsLibraryValueOpen}>
        <AlertDialogContent className="flex max-h-[80vh] max-w-lg flex-col overflow-hidden">
          <AlertDialogHeader className="shrink-0">
            <AlertDialogTitle className="flex items-center gap-2">
              {t("library.libraryValue.title") || "Library Value"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("library.libraryValue.description1")}&nbsp;
              <a
                className="cursor-pointer text-primary hover:underline"
                onClick={() => window.electron.openURL("https://apidocs.cheapshark.com/")}
              >
                {t("library.libraryValue.description2")}{" "}
                <ExternalLink className="mb-1 inline-block h-3 w-3" />
              </a>
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="flex-1 overflow-y-auto py-4">
            {/* Ascend Promo for non-subscribers */}
            {!user && libraryValueData?.totalValue > 0 && (
              <div className="mb-4 rounded-lg border border-primary/30 bg-gradient-to-r from-primary/5 to-primary/10 p-4">
                <div className="flex items-start gap-3">
                  <div className="rounded-full bg-primary/20 p-2">
                    <Clock className="h-4 w-4 text-primary" />
                  </div>
                  <div className="flex-1">
                    <p className="text-sm font-medium text-primary">
                      {t("library.libraryValue.ascendPromo.title") ||
                        "You've saved a fortune!"}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t("library.libraryValue.ascendPromo.message", {
                        months: Math.floor(
                          libraryValueData.totalValue / 2
                        ).toLocaleString(),
                        years: Math.floor(
                          libraryValueData.totalValue / 2 / 12
                        ).toLocaleString(),
                      })}
                    </p>
                    <Button
                      variant="link"
                      size="sm"
                      className="mt-2 h-auto p-0 text-xs text-primary"
                      onClick={() => {
                        setIsLibraryValueOpen(false);
                        navigate("/ascend");
                      }}
                    >
                      {t("library.libraryValue.ascendPromo.cta") || "Learn about Ascend"}{" "}
                      →
                    </Button>
                  </div>
                </div>
              </div>
            )}
            {isCalculatingValue ? (
              <div className="flex flex-col items-center justify-center space-y-4 py-8">
                <Loader className="h-8 w-8 animate-spin text-primary" />
                <div className="text-center">
                  <p className="text-sm font-medium">
                    {t("library.libraryValue.calculating") || "Calculating..."}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {valueProgress.current} / {valueProgress.total}
                  </p>
                  {valueProgress.game && (
                    <p className="mt-1 max-w-[300px] truncate text-xs text-muted-foreground">
                      {valueProgress.game}
                    </p>
                  )}
                </div>
                <div className="w-full max-w-xs">
                  <div className="h-2 w-full rounded-full bg-muted">
                    <div
                      className="h-2 rounded-full bg-primary transition-all duration-300"
                      style={{
                        width: `${valueProgress.total > 0 ? (valueProgress.current / valueProgress.total) * 100 : 0}%`,
                      }}
                    />
                  </div>
                </div>
              </div>
            ) : libraryValueData ? (
              <div className="space-y-4">
                {/* Total Value */}
                <div className="rounded-lg bg-primary/10 p-4 text-center">
                  <p className="text-sm text-muted-foreground">
                    {t("library.libraryValue.totalValue") || "Total Library Value"}
                  </p>
                  <p className="text-3xl font-bold text-primary">
                    ${libraryValueData.totalValue.toFixed(2)}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t("library.libraryValue.gamesFound", {
                      count: libraryValueData.games.length,
                    }) || `${libraryValueData.games.length} games found`}
                  </p>
                </div>

                {/* Games List */}
                {libraryValueData.games.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-sm font-medium text-primary">
                      {t("library.libraryValue.breakdown") || "Price Breakdown"}
                    </p>
                    <div className="max-h-[200px] space-y-1 overflow-y-auto rounded-lg border border-border p-2">
                      {libraryValueData.games
                        .sort((a, b) => b.price - a.price)
                        .map((game, index) => (
                          <div
                            key={index}
                            className="flex items-center justify-between rounded px-2 py-1 text-sm hover:bg-muted/50"
                          >
                            <span
                              className="truncate pr-2 text-primary"
                              title={game.title}
                            >
                              {game.title}
                            </span>
                            <span className="shrink-0 font-medium text-primary">
                              ${game.price.toFixed(2)}
                            </span>
                          </div>
                        ))}
                    </div>
                  </div>
                )}

                {/* Not Found Games */}
                {libraryValueData.notFound.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-sm font-medium text-muted-foreground">
                      {t("library.libraryValue.notFound", {
                        count: libraryValueData.notFound.length,
                      }) || `${libraryValueData.notFound.length} games not found`}
                    </p>
                    <div className="max-h-[100px] space-y-1 overflow-y-auto rounded-lg border border-border/50 p-2">
                      {libraryValueData.notFound.map((game, index) => (
                        <div
                          key={index}
                          className="truncate px-2 py-1 text-xs text-muted-foreground"
                          title={game}
                        >
                          {game}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </div>

          <AlertDialogFooter className="flex justify-between sm:justify-between">
            {libraryValueData && !isCalculatingValue && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleCalculateLibraryValue(true)}
                className="mr-auto text-primary"
              >
                {t("library.libraryValue.recalculate") || "Recalculate"}
              </Button>
            )}
            <AlertDialogCancel>{t("common.close") || "Close"}</AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Restore Game Data Dialog (for re-added custom games) ── */}
      {addGameRestoreEntry &&
        (() => {
          const { gameName, stub } = addGameRestoreEntry;
          const secs = displayPlayTime(stub) || 0;
          const h = Math.floor(secs / 3600);
          const m = Math.floor((secs % 3600) / 60);
          const playtimeLabel =
            secs > 60 ? (h > 0 ? (m > 0 ? `${h}h ${m}m` : `${h}h`) : `${m}m`) : null;
          return (
            <AlertDialog open onOpenChange={() => {}}>
              <AlertDialogContent className="sm:max-w-[440px]">
                <AlertDialogHeader>
                  <AlertDialogTitle>{t("library.restoreGameDataTitle")}</AlertDialogTitle>
                  <AlertDialogDescription asChild>
                    <div className="space-y-3 pt-1">
                      <p className="text-sm text-muted-foreground">
                        {t("library.restoreGameDataDescription", { game: gameName })}
                      </p>
                      {playtimeLabel && (
                        <div className="flex items-center gap-2 rounded-lg bg-muted/40 px-3 py-2 text-sm">
                          <Timer className="h-4 w-4 shrink-0 text-primary" />
                          <span className="text-foreground/80">
                            <span className="font-medium text-foreground">
                              {playtimeLabel}
                            </span>{" "}
                            of playtime saved
                          </span>
                        </div>
                      )}
                    </div>
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter className="flex gap-2">
                  <Button
                    variant="outline"
                    className="text-primary"
                    onClick={async () => {
                      try {
                        await window.electron.discardDeletedGameData(gameName);
                      } catch (e) {}
                      setAddGameRestoreEntry(null);
                    }}
                  >
                    {t("library.restoreGameDataNo")}
                  </Button>
                  <Button
                    className="text-secondary"
                    onClick={async () => {
                      try {
                        await window.electron.restoreDeletedGameData(gameName);
                      } catch (e) {}
                      setAddGameRestoreEntry(null);
                      await loadGames();
                    }}
                  >
                    {t("library.restoreGameDataYes")}
                  </Button>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          );
        })()}

      {/* ── Drag & drop overlay: dropping an .exe adds it as a custom game ── */}
      <AnimatePresence>
        {isDraggingExeFile && activeTab !== "wishlist" && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="pointer-events-none fixed inset-0 z-[9999] flex items-center justify-center bg-background/70 backdrop-blur-sm"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
              className="flex flex-col items-center gap-4 rounded-2xl border-2 border-dashed border-primary/60 bg-card/80 px-16 py-14 shadow-2xl"
            >
              <motion.div
                animate={{ y: [0, -8, 0] }}
                transition={{ duration: 1.4, repeat: Infinity, ease: "easeInOut" }}
                className="flex h-16 w-16 items-center justify-center rounded-full bg-primary/10 text-primary"
              >
                <FolderPlus className="h-8 w-8" />
              </motion.div>
              <div className="space-y-1 text-center">
                <p className="text-lg font-semibold text-foreground">
                  {t("library.addGame.dropTitle")}
                </p>
                <p className="text-sm text-muted-foreground">
                  {t("library.addGame.dropDescription")}
                </p>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

const AddGameCard = React.forwardRef((props, ref) => {
  const { t } = useLanguage();
  return (
    <Card
      ref={ref}
      className={cn(
        "group relative overflow-hidden transition-colors",
        "cursor-pointer border-2 border-dashed border-muted hover:border-primary"
      )}
      {...props}
    >
      <CardContent className="flex h-full min-h-[240px] flex-col items-center justify-center p-6 text-muted-foreground group-hover:text-primary">
        <div className="rounded-full bg-muted p-6 group-hover:bg-primary/10">
          <Plus className="h-8 w-8" />
        </div>
        <h3 className="mt-4 text-lg font-semibold">{t("library.addGame.title")}</h3>
        <p className="mt-2 text-center text-sm">{t("library.addGameDescription1")}</p>
      </CardContent>
    </Card>
  );
});

AddGameCard.displayName = "AddGameCard";

const hasShownRatingDisclaimer = () => !!localStorage.getItem("rating-disclaimer-shown");

const StarRating = ({ value, onChange, size = "sm" }) => {
  const [hovered, setHovered] = useState(null);
  const iconClass = size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4";
  return (
    <div className="flex items-center gap-0.5">
      {[1, 2, 3, 4, 5].map(star => {
        const filled = (hovered ?? value) >= star;
        return (
          <button
            key={star}
            type="button"
            className="focus:outline-none"
            onMouseEnter={() => setHovered(star)}
            onMouseLeave={() => setHovered(null)}
            onClick={e => {
              e.stopPropagation();
              onChange(value === star ? 0 : star);
            }}
          >
            <Star
              className={cn(
                iconClass,
                "transition-colors",
                filled
                  ? "fill-yellow-400 text-yellow-400"
                  : "fill-none text-muted-foreground/50 hover:text-yellow-300"
              )}
            />
          </button>
        );
      })}
    </div>
  );
};

const STATUS_META = {
  completed: { icon: CheckCircle2, color: "text-green-400", bg: "bg-green-500/90" },
  playing: { icon: PlayCircle, color: "text-blue-400", bg: "bg-blue-500/90" },
  backlog: { icon: Bookmark, color: "text-amber-400", bg: "bg-amber-500/90" },
};

const FavoritesGalleryCard = memo(
  ({
    game,
    rating,
    onRate,
    status,
    onSetStatus,
    onPlay,
    onDownload,
    onUnfavorite,
    onRemoved,
    onMoveToFolder,
  }) => {
    const { t } = useLanguage();
    const navigate = useNavigate();
    const [imageData, setImageData] = useState(
      () => gameImageCache.get(game.game || game.name) ?? null
    );
    const [pendingRating, setPendingRating] = useState(null);
    const [showRatingDisclaimer, setShowRatingDisclaimer] = useState(false);
    const [contextMenuOpen, setContextMenuOpen] = useState(false);
    const [contextMenuPosition, setContextMenuPosition] = useState({ x: 0, y: 0 });
    const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
    const [isSaveDataDialogOpen, setIsSaveDataDialogOpen] = useState(false);
    const [deleteSaves, setDeleteSaves] = useState(false);
    const [isUninstalling, setIsUninstalling] = useState(false);
    const [showEditCoverDialog, setShowEditCoverDialog] = useState(false);
    const [isRemoving, setIsRemoving] = useState(false);

    const handleContextMenu = e => {
      e.preventDefault();
      e.stopPropagation();
      const menuWidth = 240;
      const menuHeight = 380;
      let x = e.clientX;
      let y = e.clientY;
      if (x + menuWidth > window.innerWidth)
        x = Math.max(0, window.innerWidth - menuWidth);
      if (y + menuHeight > window.innerHeight) y = Math.max(0, y - menuHeight);
      setContextMenuPosition({ x, y });
      setContextMenuOpen(true);
    };

    const confirmDelete = () => {
      setIsDeleteDialogOpen(false);
      if (!game.isCustom) {
        setDeleteSaves(false);
        setIsSaveDataDialogOpen(true);
      } else {
        performDelete(false);
      }
    };

    const performDelete = async saveData => {
      try {
        setIsUninstalling(true);
        const gameId = game.game || game.name;
        if (saveData) {
          await window.electron.saveDeletedGameData(gameId, game);
        }
        if (game.isCustom) {
          await window.electron.removeCustomGame(gameId, game);
        } else {
          await window.electron.deleteGame(gameId, game, { deleteSaves });
        }
        setIsUninstalling(false);
        setIsSaveDataDialogOpen(false);
        setIsRemoving(true);
        setTimeout(() => onRemoved?.(game), 280);
      } catch {
        setIsUninstalling(false);
      }
    };

    const handleRate = newRating => {
      if (!hasShownRatingDisclaimer()) {
        setPendingRating(newRating);
        setShowRatingDisclaimer(true);
      } else {
        onRate(newRating);
      }
    };
    const gameName = game.game || game.name || "";
    const categories = Array.isArray(game.category) ? game.category.slice(0, 2) : [];

    useEffect(() => {
      let cancelled = false;
      const gameId = game.game || game.name;

      const loadImage = async () => {
        if (gameImageCache.has(gameId)) {
          setImageData(gameImageCache.get(gameId));
          return;
        }
        // Custom/installed cover lookup works regardless of install status:
        // installed games resolve via their game folder, while any game
        // (including uninstalled favorites) can have a cover saved to the
        // shared "games" cover folder via the Change Cover dialog.
        try {
          const base64 =
            (await window.electron.getGameImage(gameId, "grid")) ||
            (await window.electron.getGameImage(gameId, "hero")) ||
            (await window.electron.getGameImage(gameId));
          if (!cancelled && base64) {
            const dataUrl = `data:image/jpeg;base64,${base64}`;
            gameImageCache.set(gameId, dataUrl);
            setImageData(dataUrl);
            return;
          }
        } catch {
          /* fall through */
        }

        // Stub (uninstalled, no custom cover set yet): use imageCacheService by
        // imgID, then SteamGridDB by name
        if (game._isStub) {
          if (game.imgID) {
            try {
              const { default: imageCacheSvc } =
                await import("@/services/images/imageCacheService");
              const url = await imageCacheSvc.getImage(game.imgID, {
                priority: "normal",
                quality: "high",
              });
              if (url && !cancelled) {
                gameImageCache.set(gameId, url);
                setImageData(url);
                return;
              }
            } catch {
              /* fall through */
            }
          }
          if (gameId) {
            try {
              const { default: sgSvc } =
                await import("@/services/images/steamGridImageService");
              const assets = await sgSvc.getAssets(gameId);
              const url = sgSvc.pickUrl(assets, "card");
              if (url && !cancelled) {
                gameImageCache.set(gameId, url);
                setImageData(url);
              }
            } catch {
              /* silent */
            }
          }
        }
      };

      loadImage();

      // Reflect cover changes made via the Change Cover dialog immediately
      const unsubscribeCover = subscribeGameCoverUpdated(gameId, ({ dataUrl }) => {
        if (dataUrl && !cancelled) {
          gameImageCache.set(gameId, dataUrl);
          setImageData(dataUrl);
        }
      });

      return () => {
        cancelled = true;
        unsubscribeCover();
      };
    }, [game.game, game.name, game._isStub, game.imgID]);

    const formatPlaytime = secs => {
      if (!secs || secs < 60) return t("library.neverPlayed") || "Never played";
      const h = Math.floor(secs / 3600);
      const m = Math.floor((secs % 3600) / 60);
      if (h === 0) return `${m} minutes`;
      if (m === 0) return `${h} hours`;
      return `${h} hours ${m} minutes`;
    };

    return (
      <>
        <AlertDialog open={showRatingDisclaimer} onOpenChange={setShowRatingDisclaimer}>
          <AlertDialogContent className="sm:max-w-sm">
            <AlertDialogHeader>
              <AlertDialogTitle className="flex items-center gap-2">
                {t("library.favoritesGallery.ratingDisclaimer.title") ||
                  "Personal Rating"}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {t("library.favoritesGallery.ratingDisclaimer.description") ||
                  "This rating is stored locally on your device only. It's purely personal and is never shared, posted, or submitted anywhere."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogAction
                onClick={() => {
                  localStorage.setItem("rating-disclaimer-shown", "true");
                  setShowRatingDisclaimer(false);
                  if (pendingRating !== null) {
                    onRate(pendingRating);
                    setPendingRating(null);
                  }
                }}
              >
                {t("common.gotIt") || "Got it"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* Change Cover Dialog — works for installed games and uninstalled favorites alike */}
        <EditCoverDialog
          open={showEditCoverDialog}
          onOpenChange={setShowEditCoverDialog}
          gameName={gameName}
          onImageUpdate={dataUrl => {
            gameImageCache.set(gameName, dataUrl);
            setImageData(dataUrl);
          }}
        />

        {/* Delete confirmation */}
        <AlertDialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("library.confirmDelete")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("library.confirmDeleteDescription", { game: game.game || game.name })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction onClick={confirmDelete} disabled={isUninstalling}>
                {isUninstalling
                  ? t("library.uninstalling")
                  : t("library.delete", { game: game.game || game.name })}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* Save Game Data Dialog */}
        <AlertDialog open={isSaveDataDialogOpen} onOpenChange={setIsSaveDataDialogOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="text-2xl font-bold text-foreground">
                {t("library.saveGameDataTitle")}
              </AlertDialogTitle>
              <AlertDialogDescription className="text-muted-foreground">
                {t("library.saveGameDataDescription", { game: game.game || game.name })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <DeleteSavesOption
              checked={deleteSaves}
              onCheckedChange={setDeleteSaves}
              disabled={isUninstalling}
            />
            <AlertDialogFooter className="flex gap-2">
              <Button
                variant="outline"
                className="text-primary"
                onClick={() => performDelete(false)}
                disabled={isUninstalling}
              >
                {t("library.saveGameDataNo")}
              </Button>
              <Button
                className="text-secondary"
                onClick={() => performDelete(true)}
                disabled={isUninstalling}
              >
                {isUninstalling ? (
                  <>
                    <Loader className="mr-2 h-4 w-4 animate-spin" />
                    {t("library.deleting")}
                  </>
                ) : (
                  t("library.saveGameDataYes")
                )}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* Context menu portal */}
        {contextMenuOpen &&
          createPortal(
            <div
              className="fixed inset-0 z-[9999]"
              onClick={() => setContextMenuOpen(false)}
              onContextMenu={e => e.preventDefault()}
            >
              <div className="absolute inset-0 bg-black/20 backdrop-blur-sm" />
              <div
                className="absolute duration-200 animate-in fade-in zoom-in-95"
                style={{ top: contextMenuPosition.y, left: contextMenuPosition.x }}
                onClick={e => e.stopPropagation()}
              >
                <div className="min-w-[240px] overflow-hidden rounded-xl border border-border/50 bg-popover/95 shadow-2xl backdrop-blur-xl">
                  <div className="flex items-center justify-center border-b border-border/50 px-3 py-3">
                    <span className="text-sm font-semibold text-foreground">
                      {game.game || game.name}
                    </span>
                  </div>
                  <div className="max-h-[60vh] overflow-y-auto p-1.5">
                    {!game._isStub && game.executable && (
                      <button
                        onClick={() => {
                          setContextMenuOpen(false);
                          onPlay();
                        }}
                        className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-all hover:translate-x-0.5 hover:bg-accent"
                      >
                        <div className="flex h-8 w-8 items-center justify-center rounded-md bg-primary/20">
                          <Play className="h-4 w-4 text-primary" />
                        </div>
                        <div className="flex-1">
                          <div className="font-medium text-foreground">
                            {t("common.contextMenu.playGame")}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {t("common.contextMenu.playGameDescription")}
                          </div>
                        </div>
                      </button>
                    )}
                    {onMoveToFolder && (
                      <button
                        onClick={() => {
                          setContextMenuOpen(false);
                          onMoveToFolder();
                        }}
                        className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-all hover:translate-x-0.5 hover:bg-accent"
                      >
                        <div className="flex h-8 w-8 items-center justify-center rounded-md bg-accent/30">
                          <FolderPlus className="h-4 w-4 text-foreground" />
                        </div>
                        <div className="flex-1">
                          <div className="font-medium text-foreground">
                            {t("library.moveToFolder.title")}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {t("library.moveToFolder.menuDescription")}
                          </div>
                        </div>
                      </button>
                    )}
                    {!game._isStub && hasGameFolder(game) && (
                      <button
                        onClick={async () => {
                          setContextMenuOpen(false);
                          try {
                            await window.electron.openGameDirectory(
                              game.game || game.name,
                              game.isCustom,
                              game
                            );
                          } catch {}
                        }}
                        className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-all hover:translate-x-0.5 hover:bg-accent"
                      >
                        <div className="flex h-8 w-8 items-center justify-center rounded-md bg-accent/30">
                          <FolderOpen className="h-4 w-4 text-foreground" />
                        </div>
                        <div className="flex-1">
                          <div className="font-medium text-foreground">
                            {t("common.contextMenu.openDirectory")}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {t("common.contextMenu.openDirectoryDescription")}
                          </div>
                        </div>
                      </button>
                    )}
                    <button
                      onClick={() => {
                        setContextMenuOpen(false);
                        setShowEditCoverDialog(true);
                      }}
                      className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-all hover:translate-x-0.5 hover:bg-accent"
                    >
                      <div className="flex h-8 w-8 items-center justify-center rounded-md bg-accent/30">
                        <ImageUp className="h-4 w-4 text-foreground" />
                      </div>
                      <div className="flex-1">
                        <div className="font-medium text-foreground">
                          {t("library.changeCoverImage") || "Change Cover Image"}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {t("library.searchForCoverImage") ||
                            "Search for a cover image to replace the current one"}
                        </div>
                      </div>
                    </button>

                    <div className="my-1.5 h-px bg-gradient-to-r from-transparent via-border to-transparent" />

                    {/* Personal collection status */}
                    <div className="px-3 pb-1 pt-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {t("library.favoritesGallery.status.label") || "Status"}
                    </div>
                    {["completed", "playing", "backlog"].map(key => {
                      const meta = STATUS_META[key];
                      const StatusIcon = meta.icon;
                      const isActive = status === key;
                      const labels = {
                        completed:
                          t("library.favoritesGallery.status.completed") || "Completed",
                        playing:
                          t("library.favoritesGallery.status.playing") || "Playing",
                        backlog:
                          t("library.favoritesGallery.status.backlog") || "Backlog",
                      };
                      return (
                        <button
                          key={key}
                          onClick={() => {
                            setContextMenuOpen(false);
                            onSetStatus(isActive ? null : key);
                          }}
                          className={cn(
                            "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-all hover:translate-x-0.5 hover:bg-accent",
                            isActive && "bg-accent/50"
                          )}
                        >
                          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-accent/30">
                            <StatusIcon className={cn("h-4 w-4", meta.color)} />
                          </div>
                          <div className="flex-1">
                            <div className="font-medium text-foreground">
                              {labels[key]}
                            </div>
                          </div>
                          {isActive && <CheckCircle2 className="h-4 w-4 text-primary" />}
                        </button>
                      );
                    })}

                    <div className="my-1.5 h-px bg-gradient-to-r from-transparent via-border to-transparent" />

                    <button
                      onClick={() => {
                        setContextMenuOpen(false);
                        onUnfavorite();
                      }}
                      className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-all hover:translate-x-0.5 hover:bg-accent"
                    >
                      <div className="flex h-8 w-8 items-center justify-center rounded-md bg-accent/30">
                        <Heart className="h-4 w-4 text-primary" />
                      </div>
                      <div className="flex-1">
                        <div className="font-medium text-foreground">
                          {t("library.favoritesGallery.removeFromFavorites") ||
                            "Remove from favorites"}
                        </div>
                      </div>
                    </button>
                    {!game._isStub && (
                      <>
                        <div className="my-1.5 h-px bg-gradient-to-r from-transparent via-border to-transparent" />
                        <button
                          onClick={() => {
                            setContextMenuOpen(false);
                            game.isCustom ? confirmDelete() : setIsDeleteDialogOpen(true);
                          }}
                          className="hover:bg-destructive/10 flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-all hover:translate-x-0.5"
                        >
                          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-red-500/20">
                            <Trash2 className="h-4 w-4 text-foreground" />
                          </div>
                          <div className="flex-1">
                            <div className="font-medium text-foreground">
                              {game.isCustom
                                ? t("common.contextMenu.removeGame")
                                : t("common.contextMenu.deleteGame")}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {game.isCustom
                                ? t("common.contextMenu.removeGameDescription")
                                : t("common.contextMenu.deleteGameDescription")}
                            </div>
                          </div>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>,
            document.body
          )}

        <Card
          className={cn(
            "group relative overflow-hidden rounded-xl border border-border bg-card shadow-md transition-all duration-200",
            !isRemoving &&
              "press cursor-pointer hover:-translate-y-1 hover:border-primary/40 hover:shadow-2xl",
            isRemoving &&
              "pointer-events-none duration-300 animate-out fade-out zoom-out-95 slide-out-to-bottom-2"
          )}
          onClick={game._isStub ? onDownload : onPlay}
          onContextMenu={handleContextMenu}
        >
          <CardContent className="p-0">
            <div className="relative aspect-[2/3] overflow-hidden">
              {imageData ? (
                <img
                  src={imageData}
                  alt={gameName}
                  className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-muted">
                  <Gamepad2 className="h-12 w-12 text-muted-foreground/30" />
                </div>
              )}

              {/* Star badge top-left */}
              {rating > 0 && (
                <div className="absolute left-2 top-2 z-20 flex items-center gap-0.5 rounded-md bg-black/60 px-1.5 py-0.5 backdrop-blur-sm">
                  <Star className="h-3 w-3 fill-yellow-400 text-yellow-400" />
                  <span className="text-[11px] font-bold text-white">{rating}.0</span>
                </div>
              )}

              {/* Status badge top-right (Completed / Playing / Backlog) */}
              {status &&
                STATUS_META[status] &&
                (() => {
                  const StatusIcon = STATUS_META[status].icon;
                  const labels = {
                    completed:
                      t("library.favoritesGallery.status.completed") || "Completed",
                    playing: t("library.favoritesGallery.status.playing") || "Playing",
                    backlog: t("library.favoritesGallery.status.backlog") || "Backlog",
                  };
                  return (
                    <div
                      className={cn(
                        "absolute right-2 top-2 z-20 flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-bold text-white shadow backdrop-blur-sm",
                        STATUS_META[status].bg
                      )}
                      title={labels[status]}
                    >
                      <StatusIcon className="h-3 w-3" />
                      <span className="hidden sm:inline">{labels[status]}</span>
                    </div>
                  );
                })()}

              {/* Hover overlay */}
              <div className="pointer-events-none absolute inset-0 flex flex-col justify-end bg-gradient-to-t from-black/90 via-black/30 to-transparent p-3 opacity-0 transition-opacity duration-200 group-hover:pointer-events-auto group-hover:opacity-100">
                <p className="mb-1.5 line-clamp-2 text-sm font-bold leading-tight text-white">
                  {gameName}
                </p>

                {/* Genre chips */}
                {categories.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-1">
                    {categories.map(cat => (
                      <span
                        key={cat}
                        className="rounded-full bg-white/15 px-2 py-0.5 text-[10px] font-medium text-white/90"
                      >
                        {cat}
                      </span>
                    ))}
                  </div>
                )}

                {/* Playtime row — shown whenever we have playtime data, even for
                uninstalled favorites whose stats were preserved via History */}
                {(!game._isStub || displayPlayTime(game) > 0) && (
                  <div className="mb-2 flex items-center gap-1.5 text-xs text-white/70">
                    <Clock className="h-3 w-3 shrink-0" />
                    <span>{formatPlaytime(displayPlayTime(game))}</span>
                  </div>
                )}

                {/* Download badge for uninstalled stubs */}
                {game._isStub && (
                  <div className="mb-2 flex w-fit items-center gap-1 rounded-md bg-primary/80 px-2 py-1 text-[11px] font-semibold text-white">
                    <Download className="h-3 w-3" />
                    {t("gameCard.viewDetails") || "Not installed"}
                  </div>
                )}

                {/* Star rating row */}
                <div className="flex items-center justify-between">
                  <StarRating value={rating} onChange={handleRate} />
                  <button
                    type="button"
                    className="rounded-md p-1 hover:bg-white/20"
                    onClick={e => {
                      e.stopPropagation();
                      onUnfavorite();
                    }}
                    title={
                      t("library.favoritesGallery.removeFromFavorites") ||
                      "Remove from favorites"
                    }
                  >
                    <Heart className="h-4 w-4 fill-primary text-primary" />
                  </button>
                </div>
              </div>
            </div>
          </CardContent>
          <CardFooter className="flex flex-col items-start gap-0.5 px-3 py-2">
            <h3 className="w-full truncate text-sm font-semibold leading-tight text-foreground">
              {gameName}
            </h3>
            {game._hasMultipleInstalls && (
              <p
                className="w-full truncate text-xs text-muted-foreground"
                title={game.executable || game._sourceDir}
              >
                {game._sourceDir || game.executable}
              </p>
            )}
            <div className="flex w-full items-center justify-between">
              <p className="text-xs text-muted-foreground">
                {formatPlaytime(displayPlayTime(game))}
              </p>
              {rating > 0 ? (
                <div className="flex items-center gap-0.5">
                  {[1, 2, 3, 4, 5].map(s => (
                    <Star
                      key={s}
                      className={cn(
                        "h-2.5 w-2.5",
                        s <= rating
                          ? "fill-yellow-400 text-yellow-400"
                          : "fill-none text-muted-foreground/30"
                      )}
                    />
                  ))}
                </div>
              ) : (
                <span className="text-[10px] text-muted-foreground/50">
                  {t("library.favoritesGallery.noRating") || "Unrated"}
                </span>
              )}
            </div>
          </CardFooter>
        </Card>
      </>
    );
  }
);

FavoritesGalleryCard.displayName = "FavoritesGalleryCard";

const InstalledGameCard = memo(
  ({
    game,
    onPlay,
    isSelected,
    isFavorite,
    onToggleFavorite,
    selectionMode,
    onSelectCheckbox,
    updateInfo,
    onRemoved,
    onMoveToFolder,
    viewMode = "grid",
  }) => {
    const { t } = useLanguage();
    const { settings } = useSettings();
    const navigate = useNavigate();
    const gameId = game.game || game.name;
    const isRunning = useGameRunning(gameId);
    const [imageData, setImageData] = useState(() => gameImageCache.get(gameId) ?? null);
    const [contextMenuOpen, setContextMenuOpen] = useState(false);
    const [contextMenuPosition, setContextMenuPosition] = useState({ x: 0, y: 0 });
    const [logoData, setLogoData] = useState(() => logoImageCache.get(gameId) ?? null);
    const [heroData, setHeroData] = useState(() => heroImageCache.get(gameId) ?? null);
    const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
    const [isSaveDataDialogOpen, setIsSaveDataDialogOpen] = useState(false);
    const [deleteSaves, setDeleteSaves] = useState(false);
    const [isUninstalling, setIsUninstalling] = useState(false);
    const [isReportOpen, setIsReportOpen] = useState(false);
    const [isRemoving, setIsRemoving] = useState(false);
    const [showEditCoverDialog, setShowEditCoverDialog] = useState(false);

    // Load game image via IPC (no localStorage caching - data URLs blow out
    // the per-origin localStorage quota; IPC reads from disk are fast).
    // Module-level gameImageCache keeps images in memory across page switches.
    useEffect(() => {
      let isMounted = true;

      const loadGameImage = async () => {
        const cached = gameImageCache.get(gameId);
        if (cached !== undefined) {
          setImageData(cached);
          return;
        }
        const image = await loadGameCover(game);
        if (image && isMounted) setImageData(image);
      };

      const unsubscribeCover = subscribeGameCoverUpdated(gameId, ({ dataUrl }) => {
        if (dataUrl && isMounted) {
          gameImageCache.set(gameId, dataUrl);
          setImageData(dataUrl);
        }
      });

      // Artwork downloaded elsewhere (game page, another card's retry)
      const unsubscribeAssets = subscribeGameAssetsUpdated(gameId, () => {
        if (!gameImageCache.get(gameId)) loadGameImage();
      });

      loadGameImage();

      return () => {
        isMounted = false;
        unsubscribeCover();
        unsubscribeAssets();
      };
    }, [gameId]); // Only depend on game ID

    // Defer logo fetching in Grid view until list view, context menu, or edit
    // cover dialog needs it.
    const shouldLoadLogo = viewMode === "list" || contextMenuOpen || showEditCoverDialog;
    useEffect(() => {
      if (!shouldLoadLogo) return undefined;
      let isMounted = true;

      const loadLogo = async (force = false) => {
        if (!force && logoImageCache.has(gameId)) {
          setLogoData(logoImageCache.get(gameId));
          return;
        }
        const releaseLoad = holdLoad();
        let dataUrl = null;
        try {
          const logoBase64 = await scheduleImageTask(() =>
            window.electron.getGameImage(gameId, "logo")
          );
          if (!isMounted) return;
          dataUrl = logoBase64 ? `data:image/png;base64,${logoBase64}` : null;
          logoImageCache.set(gameId, dataUrl);
          setLogoData(dataUrl);
        } catch (e) {
          if (isMounted) setLogoData(null);
        } finally {
          releaseWhenDecoded(releaseLoad, dataUrl);
        }
      };

      loadLogo();
      const unsubscribe = subscribeGameAssetsUpdated(gameId, () => {
        loadLogo(true);
      });

      return () => {
        isMounted = false;
        unsubscribe();
      };
    }, [shouldLoadLogo, gameId]);

    // Load the wide hero art used behind the logo in list view
    useEffect(() => {
      if (viewMode !== "list") return undefined;
      let isMounted = true;

      const loadHero = async (force = false) => {
        if (!force && heroImageCache.has(gameId)) {
          setHeroData(heroImageCache.get(gameId));
          return;
        }
        const releaseLoad = holdLoad();
        let dataUrl = null;
        try {
          const heroBase64 = await scheduleImageTask(() =>
            window.electron.getGameImage(gameId, "hero")
          );
          if (!isMounted) return;
          dataUrl = heroBase64 ? `data:image/jpeg;base64,${heroBase64}` : null;
          heroImageCache.set(gameId, dataUrl);
          setHeroData(dataUrl);
        } catch {
          /* falls back to the blurred cover */
        } finally {
          releaseWhenDecoded(releaseLoad, dataUrl);
        }
      };

      loadHero();
      const unsubscribe = subscribeGameAssetsUpdated(gameId, () => {
        loadHero(true);
      });

      return () => {
        isMounted = false;
        unsubscribe();
      };
    }, [viewMode, gameId]);

    const handleContextMenu = e => {
      e.preventDefault();
      e.stopPropagation();

      if (game._isDownloading) return;

      const x = e.clientX;
      const y = e.clientY;
      const menuWidth = 260; // min-w-[260px] from the menu
      const menuHeight = 250; // More realistic estimate based on typical menu size
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;

      let adjustedX = x;
      let adjustedY = y;

      // Check if menu would go off right side
      if (x + menuWidth > viewportWidth) {
        adjustedX = Math.max(0, viewportWidth - menuWidth);
      }

      // Check if menu would go off bottom of screen
      if (y + menuHeight > viewportHeight) {
        // Open upward instead
        adjustedY = y - menuHeight;
      }

      // Ensure it doesn't go off top
      if (adjustedY < 0) {
        adjustedY = Math.max(0, Math.min(y, viewportHeight - menuHeight));
      }

      setContextMenuPosition({ x: adjustedX, y: adjustedY });
      setContextMenuOpen(true);
    };

    const handlePlayFromContext = async e => {
      e.stopPropagation();
      setContextMenuOpen(false);

      if (!game.executable && !game.isCustom) {
        toast.error(t("library.noExecutableSet"));
        return;
      }

      navigate("/gamescreen", {
        state: {
          gameData: game,
        },
      });
    };

    const handleRemoveGame = e => {
      e.stopPropagation();
      setContextMenuOpen(false);
      if (game.isCustom) {
        confirmDeleteGame();
      } else {
        setIsDeleteDialogOpen(true);
      }
    };

    const handleDeleteGame = e => {
      e.stopPropagation();
      setContextMenuOpen(false);
      setIsDeleteDialogOpen(true);
    };

    const confirmDeleteGame = () => {
      setIsDeleteDialogOpen(false);
      if (!game.isCustom) {
        setDeleteSaves(false);
        setIsSaveDataDialogOpen(true);
      } else {
        performDelete(false);
      }
    };

    const performDelete = async saveData => {
      try {
        setIsUninstalling(true);
        const gameId = game.game || game.name;

        if (saveData) {
          await window.electron.saveDeletedGameData(gameId, game);
        }

        if (game.isCustom) {
          await window.electron.removeCustomGame(gameId, game);
        } else {
          await window.electron.deleteGame(gameId, game, { deleteSaves });
        }

        setIsUninstalling(false);
        setIsSaveDataDialogOpen(false);
        setIsRemoving(true);
        setTimeout(() => onRemoved?.(game), 280);
      } catch (error) {
        console.error("Error deleting game:", error);
        setIsUninstalling(false);
      }
    };

    const handleOpenDirectory = async e => {
      e.stopPropagation();
      setContextMenuOpen(false);

      try {
        await window.electron.openGameDirectory(
          game.game || game.name,
          game.isCustom,
          game
        );
      } catch (error) {
        console.error("Failed to open directory:", error);
        toast.error(t("library.failedToOpenDirectory"));
      }
    };

    const handleCardClick = e => {
      if (game._isDownloading || game._isQueued) return;
      if (selectionMode) {
        if (game.isCustom) {
          e.stopPropagation();
          onSelectCheckbox(game);
        }
        return;
      }
      onPlay(game);
    };

    const selectionAccessibility =
      selectionMode && game.isCustom
        ? {
            role: "checkbox",
            "aria-checked": Boolean(isSelected),
            "aria-label": game.game || game.name,
            tabIndex: 0,
            onKeyDown: event => {
              if (
                event.target === event.currentTarget &&
                (event.key === " " || event.key === "Enter")
              ) {
                event.preventDefault();
                handleCardClick(event);
              }
            },
          }
        : {};

    const bulkDeleteHelp = selectionMode && !game.isCustom && (
      <TooltipProvider delayDuration={150}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={t("library.multiselectInstalledHelp")}
              onClick={event => event.stopPropagation()}
              onPointerDown={event => event.stopPropagation()}
              className={cn(
                "z-20 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-background/90 text-muted-foreground shadow backdrop-blur-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
                viewMode === "list" ? "ml-1" : "absolute left-2 top-2"
              )}
            >
              <CircleHelp className="h-5 w-5" />
            </button>
          </TooltipTrigger>
          <TooltipContent className="max-w-xs text-secondary">
            {t("library.multiselectInstalledHelp")}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );

    const contextMenuPortal =
      contextMenuOpen &&
      createPortal(
        <div
          className="fixed inset-0 z-[9999] flex items-start justify-start"
          onClick={e => {
            e.preventDefault();
            e.stopPropagation();
            setContextMenuOpen(false);
          }}
          onContextMenu={e => e.preventDefault()}
        >
          {/* Backdrop with blur */}
          <div className="absolute inset-0 bg-black/20 backdrop-blur-sm" />

          {/* Context Menu */}
          <div
            className="absolute transition-all duration-200 animate-in fade-in zoom-in-95"
            style={{
              top: contextMenuPosition.y,
              left: contextMenuPosition.x,
            }}
            onClick={e => e.stopPropagation()}
          >
            <div className="max-h-[80vh] min-w-[260px] overflow-hidden rounded-xl border border-border/50 bg-popover/95 shadow-2xl backdrop-blur-xl">
              {/* Header: game art behind a dark scrim so light logos stay legible in any theme */}
              <div className="relative flex items-center justify-center overflow-hidden border-b border-border/50 bg-zinc-900 px-3 py-3">
                {heroData || imageData ? (
                  <img
                    src={heroData || imageData}
                    alt=""
                    aria-hidden
                    className={cn(
                      "absolute inset-0 h-full w-full object-cover",
                      !heroData && "scale-110 blur-md"
                    )}
                  />
                ) : (
                  <div className="absolute inset-0 bg-gradient-to-br from-primary/40 via-zinc-900 to-zinc-950" />
                )}
                <div className="absolute inset-0 bg-black/55" />
                {logoData ? (
                  <img
                    src={logoData}
                    alt={game.game || game.name}
                    className="relative h-8 max-w-[200px] object-contain drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]"
                  />
                ) : (
                  <span className="relative text-sm font-semibold text-white drop-shadow-[0_1px_4px_rgba(0,0,0,0.8)]">
                    {game.game || game.name}
                  </span>
                )}
              </div>

              {/* Menu Items */}
              <div className="max-h-[calc(80vh-60px)] overflow-y-auto p-1.5">
                {game.executable ? (
                  <button
                    onClick={handlePlayFromContext}
                    className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-all hover:translate-x-0.5 hover:bg-accent"
                  >
                    <div className="flex h-8 w-8 items-center justify-center rounded-md bg-primary/20 transition-all group-hover:bg-primary">
                      <Play className="h-4 w-4 text-primary" />
                    </div>
                    <div className="flex-1">
                      <div className="font-medium text-foreground">
                        {t("common.contextMenu.playGame")}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {t("common.contextMenu.playGameDescription")}
                      </div>
                    </div>
                  </button>
                ) : null}
                <button
                  onClick={() => {
                    setContextMenuOpen(false);
                    onMoveToFolder(game);
                  }}
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-all hover:translate-x-0.5 hover:bg-accent"
                >
                  <div className="flex h-8 w-8 items-center justify-center rounded-md bg-accent/30">
                    <FolderPlus className="h-4 w-4 text-foreground" />
                  </div>
                  <div className="flex-1">
                    <div className="font-medium text-foreground">
                      {t("library.moveToFolder.title")}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {t("library.moveToFolder.menuDescription")}
                    </div>
                  </div>
                </button>

                {hasGameFolder(game) && (
                  <button
                    onClick={handleOpenDirectory}
                    className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-all hover:translate-x-0.5 hover:bg-accent"
                  >
                    <div className="flex h-8 w-8 items-center justify-center rounded-md bg-accent/30">
                      <FolderOpen className="h-4 w-4 text-foreground" />
                    </div>
                    <div className="flex-1">
                      <div className="font-medium text-foreground">
                        {t("common.contextMenu.openDirectory")}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {t("common.contextMenu.openDirectoryDescription")}
                      </div>
                    </div>
                  </button>
                )}

                <button
                  onClick={e => {
                    e.stopPropagation();
                    setContextMenuOpen(false);
                    setShowEditCoverDialog(true);
                  }}
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-all hover:translate-x-0.5 hover:bg-accent"
                >
                  <div className="flex h-8 w-8 items-center justify-center rounded-md bg-accent/30">
                    <ImageUp className="h-4 w-4 text-foreground" />
                  </div>
                  <div className="flex-1">
                    <div className="font-medium text-foreground">
                      {t("library.changeCoverImage")}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {t("library.chooseOrUploadCoverImage")}
                    </div>
                  </div>
                </button>

                {canAddToSteam() && game.executable && (
                  <button
                    onClick={e => {
                      e.stopPropagation();
                      setContextMenuOpen(false);
                      addGamesToSteam([game], t);
                    }}
                    className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-all hover:translate-x-0.5 hover:bg-accent"
                  >
                    <div className="flex h-8 w-8 items-center justify-center rounded-md bg-accent/30">
                      <Gamepad2 className="h-4 w-4 text-foreground" />
                    </div>
                    <div className="flex-1">
                      <div className="font-medium text-foreground">
                        {t("library.steamShortcuts.addToSteam")}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {t("library.steamShortcuts.addToSteamDescription")}
                      </div>
                    </div>
                  </button>
                )}

                {game.isCustom ? (
                  <button
                    onClick={handleRemoveGame}
                    className="hover:bg-destructive/10 flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-all hover:translate-x-0.5"
                  >
                    <div className="flex h-8 w-8 items-center justify-center rounded-md bg-red-500/20">
                      <Trash2 className="h-4 w-4 text-foreground" />
                    </div>
                    <div className="flex-1">
                      <div className="font-medium text-foreground">
                        {t("common.contextMenu.removeGame")}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {t("common.contextMenu.removeGameDescription")}
                      </div>
                    </div>
                  </button>
                ) : (
                  <button
                    onClick={handleDeleteGame}
                    className="hover:bg-destructive/10 flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-all hover:translate-x-0.5"
                  >
                    <div className="flex h-8 w-8 items-center justify-center rounded-md bg-red-500/20">
                      <Trash2 className="h-4 w-4 text-foreground" />
                    </div>
                    <div className="flex-1">
                      <div className="font-medium text-foreground">
                        {t("common.contextMenu.deleteGame")}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {t("common.contextMenu.deleteGameDescription")}
                      </div>
                    </div>
                  </button>
                )}

                {/* Divider between game actions and default options */}
                <div className="my-1.5 h-px bg-gradient-to-r from-transparent via-border to-transparent" />

                {/* Report Issue */}
                <button
                  onClick={e => {
                    e.stopPropagation();
                    setIsReportOpen(true);
                    setContextMenuOpen(false);
                  }}
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-all hover:translate-x-0.5 hover:bg-accent"
                >
                  <div className="flex h-8 w-8 items-center justify-center rounded-md bg-accent/30">
                    <TriangleAlert className="h-4 w-4 text-foreground" />
                  </div>
                  <div className="flex-1">
                    <div className="font-medium text-foreground">
                      {t("common.reportIssue")}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {t("common.contextMenu.reportIssueDescription")}
                    </div>
                  </div>
                </button>

                {/* Give Feedback */}
                <button
                  onClick={e => {
                    e.stopPropagation();
                    window.electron.openURL("https://ascendara.app/feedback");
                    setContextMenuOpen(false);
                  }}
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-all hover:translate-x-0.5 hover:bg-accent"
                >
                  <div className="flex h-8 w-8 items-center justify-center rounded-md bg-accent/30">
                    <MessageSquareText className="h-4 w-4 text-foreground" />
                  </div>
                  <div className="flex-1">
                    <div className="font-medium text-foreground">
                      {t("common.giveFeedback")}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {t("common.contextMenu.shareFeedbackDescription")}
                    </div>
                  </div>
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      );

    return (
      <>
        <EditCoverDialog
          open={showEditCoverDialog}
          onOpenChange={setShowEditCoverDialog}
          gameName={game.game || game.name}
          onImageUpdate={dataUrl => {
            gameImageCache.set(game.game || game.name, dataUrl);
            setImageData(dataUrl);
          }}
        />

        {/* Delete/Remove Game Confirmation Dialog */}
        <AlertDialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="text-2xl font-bold text-foreground">
                {t("library.confirmDelete")}
              </AlertDialogTitle>
              <AlertDialogDescription className="space-y-4 text-muted-foreground">
                {t("library.deleteConfirmMessage", { game: game.game || game.name })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="flex gap-2">
              <Button
                variant="outline"
                className="text-primary"
                onClick={() => setIsDeleteDialogOpen(false)}
              >
                {t("common.cancel")}
              </Button>
              <Button
                className="text-secondary"
                onClick={confirmDeleteGame}
                disabled={isUninstalling}
              >
                {isUninstalling ? (
                  <>
                    <Loader className="mr-2 h-4 w-4 animate-spin" />
                    {t("library.deleting")}
                  </>
                ) : (
                  t("library.delete", { game: game.game || game.name })
                )}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* Save Game Data Dialog */}
        <AlertDialog open={isSaveDataDialogOpen} onOpenChange={setIsSaveDataDialogOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="text-2xl font-bold text-foreground">
                {t("library.saveGameDataTitle")}
              </AlertDialogTitle>
              <AlertDialogDescription className="space-y-4 text-muted-foreground">
                {t("library.saveGameDataDescription", { game: game.game || game.name })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <DeleteSavesOption
              checked={deleteSaves}
              onCheckedChange={setDeleteSaves}
              disabled={isUninstalling}
            />
            <AlertDialogFooter className="flex gap-2">
              <Button
                variant="outline"
                className="text-primary"
                onClick={() => performDelete(false)}
                disabled={isUninstalling}
              >
                {t("library.saveGameDataNo")}
              </Button>
              <Button
                className="text-secondary"
                onClick={() => performDelete(true)}
                disabled={isUninstalling}
              >
                {isUninstalling ? (
                  <>
                    <Loader className="mr-2 h-4 w-4 animate-spin" />
                    {t("library.deleting")}
                  </>
                ) : (
                  t("library.saveGameDataYes")
                )}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {viewMode === "list" ? (
          <div
            {...selectionAccessibility}
            className={cn(
              "group relative flex items-center gap-4 rounded-xl border border-border/60 bg-card p-2 pr-4 shadow-sm transition-all duration-200",
              !game._isDownloading &&
                !game._isQueued &&
                "cursor-pointer hover:border-primary/30 hover:bg-accent/30 hover:shadow-md",
              (game._isDownloading || game._isQueued) && "cursor-default opacity-60",
              selectionMode && !game.isCustom && "opacity-60",
              isSelected &&
                "border-primary bg-primary/10 ring-2 ring-primary ring-offset-2 ring-offset-background",
              isRemoving &&
                "pointer-events-none duration-300 animate-out fade-out slide-out-to-left-2"
            )}
            onClick={handleCardClick}
            onContextMenu={handleContextMenu}
          >
            {contextMenuPortal}

            {bulkDeleteHelp}
            {selectionMode && game.isCustom && (
              <input
                type="checkbox"
                checked={isSelected}
                tabIndex={-1}
                readOnly
                className="pointer-events-none ml-1 h-5 w-5 shrink-0 rounded border-muted accent-primary"
              />
            )}

            {/* Banner: hero art behind a dark scrim so light logos stay legible in any theme */}
            <div className="relative h-[72px] w-56 shrink-0 overflow-hidden rounded-lg bg-zinc-900 shadow-sm md:w-64">
              {heroData || imageData ? (
                <img
                  src={heroData || imageData}
                  alt=""
                  aria-hidden
                  className={cn(
                    "absolute inset-0 h-full w-full object-cover transition-transform duration-500 group-hover:scale-105",
                    !heroData && "scale-110 blur-md"
                  )}
                />
              ) : (
                <div className="absolute inset-0 bg-gradient-to-br from-primary/40 via-zinc-900 to-zinc-950" />
              )}
              <div className="absolute inset-0 bg-gradient-to-r from-black/75 via-black/45 to-black/10" />

              <div className="absolute inset-0 flex items-center px-4">
                {logoData ? (
                  <img
                    src={logoData}
                    alt={game.game || game.name}
                    className="max-h-12 max-w-full object-contain object-left drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]"
                  />
                ) : (
                  <span className="line-clamp-2 text-sm font-bold leading-tight text-white drop-shadow-[0_1px_4px_rgba(0,0,0,0.8)]">
                    {game.game || game.name}
                  </span>
                )}
              </div>

              {isRunning && (
                <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-green-500 to-emerald-400" />
              )}
              {game._isDownloading && (
                <div className="absolute inset-x-0 bottom-0 h-1 bg-black/50">
                  <div
                    className="h-full bg-primary transition-all duration-500"
                    style={{
                      width: `${parseFloat(game.downloadingData?.progressCompleted || 0)}%`,
                    }}
                  />
                </div>
              )}
            </div>

            {/* Title + tags */}
            <div className="flex min-w-0 flex-1 flex-col justify-center gap-2">
              <div className="min-w-0">
                <h3 className="truncate text-sm font-semibold leading-tight text-foreground">
                  {game.game || game.name}
                </h3>
                {game._hasMultipleInstalls && (
                  <p
                    className="mt-0.5 truncate text-xs text-muted-foreground"
                    title={game.executable || game._sourceDir}
                  >
                    {game._sourceDir || game.executable}
                  </p>
                )}
              </div>
              <div
                className={cn(
                  "flex min-w-0 flex-wrap items-center gap-1.5",
                  selectionMode && "hidden"
                )}
              >
                {typeof game.launchCount === "undefined" &&
                  !game.isCustom &&
                  !game._isDownloading &&
                  !game._isQueued && (
                    <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary">
                      {t("library.newBadge")}
                    </span>
                  )}
                {updateInfo?.updateAvailable && (
                  <span className="flex items-center gap-1 rounded-full bg-primary px-2 py-0.5 text-[10px] font-semibold text-secondary">
                    <Import className="h-3 w-3" />
                    {t("gameScreen.updateBadge")}
                  </span>
                )}
                {isRunning && (
                  <span className="flex items-center gap-1.5 rounded-full bg-green-500/10 px-2 py-0.5 text-[10px] font-semibold text-green-600 dark:text-green-400">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-green-500" />
                    {t("library.view.playing")}
                  </span>
                )}
                {game.online && (
                  <span className="flex items-center gap-1 rounded-full border border-border/60 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                    <Gamepad2 className="h-3 w-3" />
                    {t("library.view.online")}
                  </span>
                )}
                {game.dlc && (
                  <span className="flex items-center gap-1 rounded-full border border-border/60 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                    <Gift className="h-3 w-3" />
                    {t("library.view.dlc")}
                  </span>
                )}
                {game.version && (
                  <span className="max-w-[10rem] truncate rounded-full border border-border/60 px-2 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
                    {t("library.view.version", { version: game.version })}
                  </span>
                )}
              </div>
            </div>

            {/* Status / playtime */}
            <div className="hidden h-12 w-36 shrink-0 flex-col items-end justify-center gap-1 border-l border-border/50 pl-4 text-right lg:flex">
              {game._isQueued ? (
                <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <Loader className="h-3.5 w-3.5 animate-spin" />
                  {t("library.view.queued")}
                </span>
              ) : game._isDownloading ? (
                (() => {
                  const pct = parseFloat(game.downloadingData?.progressCompleted || 0);
                  return (
                    <>
                      <span className="text-xs font-medium tabular-nums text-foreground">
                        {game.downloadingData?.extracting
                          ? t("library.view.extracting")
                          : game.downloadingData?.stopped
                            ? t("library.view.paused", { progress: pct.toFixed(0) })
                            : t("library.view.downloading", {
                                progress: pct.toFixed(0),
                              })}
                      </span>
                      <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-primary transition-all duration-500"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </>
                  );
                })()
              ) : (
                <>
                  <span className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/60">
                    {t("library.view.playtime")}
                  </span>
                  <span className="flex items-center gap-1.5 text-xs font-medium tabular-nums text-foreground">
                    <Timer className="h-3.5 w-3.5 text-muted-foreground" />
                    {(() => {
                      const s = displayPlayTime(game);
                      if (!s || s < 60) return t("library.view.notPlayed");
                      const h = Math.floor(s / 3600);
                      const m = Math.floor((s % 3600) / 60);
                      return h === 0
                        ? t("library.view.playtimeMinutes", { minutes: m })
                        : t("library.view.playtimeHours", { hours: h, minutes: m });
                    })()}
                  </span>
                </>
              )}
            </div>

            {/* Actions */}
            <div
              className={cn(
                "flex shrink-0 items-center gap-1",
                selectionMode && "hidden"
              )}
            >
              <Button
                variant="ghost"
                size="icon"
                aria-label={
                  isFavorite
                    ? t("library.view.removeFavorite")
                    : t("library.view.addFavorite")
                }
                className={cn(
                  "h-8 w-8 transition-opacity hover:text-primary",
                  isFavorite ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                )}
                onClick={e => {
                  e.stopPropagation();
                  onToggleFavorite(game.game || game.name);
                }}
              >
                <Heart
                  className={cn(
                    "h-4 w-4",
                    isFavorite ? "fill-primary text-primary" : "fill-none"
                  )}
                />
              </Button>
              {!game._isDownloading && !game._isQueued && !selectionMode && (
                <Button
                  size="sm"
                  className="h-8 gap-1.5 px-3 text-secondary"
                  onClick={e => {
                    e.stopPropagation();
                    onPlay(game);
                  }}
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  {t("library.view.play")}
                </Button>
              )}
            </div>
          </div>
        ) : (
          <Card
            {...selectionAccessibility}
            className={cn(
              "group relative overflow-hidden rounded-xl border border-border bg-card shadow-md transition-all duration-200",
              !game._isDownloading &&
                !game._isQueued &&
                "press hover:-translate-y-1 hover:border-primary/30 hover:shadow-xl",
              (game._isDownloading || game._isQueued) && "cursor-default opacity-60",
              selectionMode && !game.isCustom && "opacity-60",
              isSelected &&
                "border-primary bg-primary/10 ring-2 ring-primary ring-offset-2 ring-offset-background",
              selectionMode && game.isCustom && "selectable-card",
              !game._isDownloading && !game._isQueued && "cursor-pointer",
              isRemoving &&
                "pointer-events-none duration-300 animate-out fade-out zoom-out-95 slide-out-to-bottom-2"
            )}
            onClick={handleCardClick}
            onContextMenu={handleContextMenu}
          >
            {bulkDeleteHelp}
            {selectionMode && game.isCustom && (
              <div className="absolute left-2 top-2 z-20 flex items-center justify-center rounded bg-white/80 p-0.5 shadow backdrop-blur-sm">
                <input
                  type="checkbox"
                  checked={isSelected}
                  tabIndex={-1}
                  readOnly
                  className="pointer-events-none h-5 w-5 rounded border-muted accent-primary focus:ring-primary"
                />
              </div>
            )}
            {contextMenuPortal}

            <CardContent className="p-0">
              <div className="relative aspect-[2/3] overflow-hidden">
                {imageData ? (
                  <img
                    src={imageData}
                    alt={game.game}
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                    onError={() => {
                      // Corrupt file on disk: show the placeholder instead of a blank card
                      gameImageCache.delete(game.game || game.name);
                      setImageData(null);
                    }}
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center bg-muted">
                    <Gamepad2 className="h-12 w-12 text-muted-foreground/30" />
                  </div>
                )}
                {/* Queued overlay */}
                {game._isQueued && (
                  <>
                    <div className="absolute inset-0 bg-black/60" />
                    <div className="absolute inset-0 flex items-center justify-center">
                      <span className="flex items-center gap-1 rounded bg-black/70 px-2 py-1 text-xs font-bold text-white">
                        <Loader className="h-3 w-3 animate-spin" />
                        Queued
                      </span>
                    </div>
                  </>
                )}
                {/* Download progress fill overlay */}
                {game._isDownloading &&
                  (() => {
                    const pct = parseFloat(game.downloadingData?.progressCompleted || 0);
                    const isExtracting = game.downloadingData?.extracting;
                    const isStopped = game.downloadingData?.stopped;
                    const label = isExtracting
                      ? `Extracting…`
                      : isStopped
                        ? `Paused · ${pct.toFixed(0)}%`
                        : `${pct.toFixed(0)}%`;
                    return (
                      <>
                        {/* dark mask covering the unfilled portion from top */}
                        <div
                          className="absolute inset-x-0 top-0 bg-black/60 transition-all duration-500"
                          style={{ height: `${100 - pct}%` }}
                        />
                        {/* colored fill from bottom */}
                        <div
                          className="absolute inset-x-0 bottom-0 bg-primary/30 transition-all duration-500"
                          style={{ height: `${pct}%` }}
                        />
                        {/* progress bar line at fill boundary */}
                        <div
                          className="absolute inset-x-0 h-0.5 bg-primary transition-all duration-500"
                          style={{ bottom: `${pct}%` }}
                        />
                        {/* label */}
                        <div className="absolute inset-0 flex items-center justify-center">
                          <span className="rounded bg-black/70 px-2 py-1 text-xs font-bold text-white">
                            {label}
                          </span>
                        </div>
                      </>
                    );
                  })()}
                {/* Running indicator */}
                {isRunning && (
                  <div className="absolute left-0 top-0 h-1 w-full bg-gradient-to-r from-green-500 to-emerald-400" />
                )}
                {/* Badges row */}
                <div
                  className={cn(
                    "absolute left-2 top-2 z-20 flex flex-col items-start gap-1",
                    selectionMode && "hidden"
                  )}
                >
                  {typeof game.launchCount === "undefined" &&
                    !game.isCustom &&
                    !game._isDownloading &&
                    !game._isQueued && (
                      <span className="rounded-full border border-white/10 bg-black/60 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white shadow-sm backdrop-blur-md">
                        {t("library.newBadge")}
                      </span>
                    )}
                  {updateInfo?.updateAvailable && (
                    <span className="flex items-center gap-1 rounded-full bg-primary px-2 py-0.5 text-[10px] font-semibold text-secondary shadow-sm">
                      <Import className="h-3 w-3" />
                      {t("gameScreen.updateBadge")}
                    </span>
                  )}
                </div>
                {/* Hover overlay with title + actions */}
                <div
                  className={cn(
                    "pointer-events-none absolute inset-0 flex flex-col justify-end bg-gradient-to-t from-black/80 via-black/20 to-transparent p-3 opacity-0 transition-opacity duration-200",
                    selectionMode
                      ? "hidden"
                      : "group-hover:pointer-events-auto group-hover:opacity-100"
                  )}
                >
                  <p className="mb-2 line-clamp-2 text-sm font-semibold leading-tight text-white">
                    {game.game}
                  </p>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1">
                      {game.online && <Gamepad2 className="h-3.5 w-3.5 text-white/70" />}
                      {game.dlc && <Gift className="h-3.5 w-3.5 text-white/70" />}
                      {isRunning && (
                        <span className="text-xs font-medium text-green-400">
                          Playing
                        </span>
                      )}
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-white hover:bg-white/20 hover:text-primary"
                      onClick={e => {
                        e.stopPropagation();
                        onToggleFavorite(game.game || game.name);
                      }}
                    >
                      <Heart
                        className={cn(
                          "h-4 w-4",
                          isFavorite
                            ? "fill-primary text-primary"
                            : "fill-none text-white"
                        )}
                      />
                    </Button>
                  </div>
                </div>
              </div>
            </CardContent>
            <CardFooter className="flex flex-col items-start gap-1 px-3 py-2">
              <h3 className="w-full truncate text-sm font-semibold leading-tight text-foreground">
                {game.game}
              </h3>
              {game._hasMultipleInstalls && (
                <p
                  className="w-full truncate text-xs text-muted-foreground"
                  title={game.executable || game._sourceDir}
                >
                  {game._sourceDir || game.executable}
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                {(() => {
                  const s = displayPlayTime(game);
                  if (!s || s < 60) return t("library.neverPlayed");
                  const h = Math.floor(s / 3600);
                  const m = Math.floor((s % 3600) / 60);
                  if (h === 0) return `${m} minutes`;
                  if (m === 0) return `${h} hours`;
                  return `${h} hours ${m} minutes`;
                })()}
              </p>
            </CardFooter>
          </Card>
        )}
      </>
    );
  }
);

InstalledGameCard.displayName = "InstalledGameCard";

// Cloud-only game card with gray animation effect
const CloudOnlyGameCard = memo(
  ({ game, imageData, onRestore, isRestoring, onDelete, isDeleting }) => {
    const { t } = useLanguage();
    const [isConfirmDeleteOpen, setIsConfirmDeleteOpen] = useState(false);

    const formatPlaytime = seconds => {
      if (!seconds || seconds < 60) return t("library.neverPlayed");
      const hours = Math.floor(seconds / 3600);
      const minutes = Math.floor((seconds % 3600) / 60);
      if (hours === 0) return `${minutes} minutes`;
      if (minutes === 0) return `${hours} hours`;
      return `${hours} hours ${minutes} minutes`;
    };

    const isCustomGame = game.isCustom;

    // Card-body click: this game isn't installed locally, so launching/inspecting
    // it isn't possible. Surface a clear warning telling the user to use the
    // Add & Restore button instead. The button's own onClick is stopped from
    // bubbling so it still works normally.
    const handleCardClick = () => {
      if (isRestoring || isDeleting) return;
      toast.warning(
        isCustomGame
          ? t("library.cloudOnly.noFilesFoundCustom") ||
              'No local files found for this custom game. Click "Add & Restore" to re-add it and recover your cloud playtime.'
          : t("library.cloudOnly.noFilesFound") ||
              'No local files found for this game. Click "Download & Restore" to install it and recover your cloud playtime.'
      );
    };

    return (
      <>
        <Card
          onClick={handleCardClick}
          role="button"
          tabIndex={0}
          onKeyDown={e => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              handleCardClick();
            }
          }}
          className={cn(
            "press group relative cursor-pointer overflow-hidden rounded-xl border border-border bg-card shadow-lg transition-all duration-200",
            "press hover:-translate-y-1 hover:shadow-xl",
            "focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          )}
        >
          <CardContent className="p-0">
            <div className="relative aspect-[2/3] overflow-hidden">
              {/* Gray overlay with shimmer animation */}
              <div
                className={cn(
                  "absolute inset-0 z-10",
                  isCustomGame
                    ? "bg-gradient-to-br from-purple-400/60 via-purple-500/50 to-purple-600/60"
                    : "bg-gradient-to-br from-gray-400/60 via-gray-500/50 to-gray-600/60"
                )}
              >
                {/* Animated shimmer effect */}
                <div
                  className="absolute inset-0 -translate-x-full animate-[shimmer_2s_infinite]"
                  style={{
                    background:
                      "linear-gradient(90deg, transparent, rgba(255,255,255,0.15), transparent)",
                  }}
                />
              </div>
              {imageData ? (
                <img
                  src={imageData}
                  alt={game.name}
                  className="h-full w-full border-b border-border object-cover grayscale"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-muted">
                  <Gamepad2 className="h-12 w-12 text-muted-foreground/30" />
                </div>
              )}
              {/* Cloud badge - different color for custom games */}
              <span
                className={cn(
                  "absolute left-2 top-2 z-20 flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium text-white",
                  isCustomGame ? "bg-purple-500/90" : "bg-blue-500/90"
                )}
              >
                <Cloud className="h-3 w-3" />
                {isCustomGame
                  ? t("library.cloudOnly.customBadge")
                  : t("library.cloudOnly.badge")}
              </span>
              {/* Remove from cloud button */}
              <button
                onClick={e => {
                  e.stopPropagation();
                  setIsConfirmDeleteOpen(true);
                }}
                disabled={isDeleting}
                className="absolute right-2 top-2 z-20 rounded-full bg-black/50 p-1.5 text-white opacity-0 transition-opacity hover:bg-black/70 disabled:opacity-100 group-hover:opacity-100"
                title={t("library.cloudOnly.delete") || "Remove from Cloud"}
              >
                {isDeleting ? (
                  <Loader className="h-3 w-3 animate-spin" />
                ) : (
                  <Trash2 className="h-3 w-3" />
                )}
              </button>
            </div>
          </CardContent>
          <CardFooter className="flex flex-col items-start gap-1.5 px-3 py-2">
            <div className="flex w-full items-center gap-1.5">
              <h3 className="flex-1 truncate text-sm font-semibold leading-tight text-foreground">
                {game.name}
              </h3>
              {game.online && (
                <Gamepad2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              )}
              {game.dlc && (
                <Gift className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              )}
            </div>
            <div className="flex w-full items-center gap-1.5 text-xs text-muted-foreground">
              <Clock className="h-3 w-3 shrink-0" />
              <span className="truncate">{formatPlaytime(displayPlayTime(game))}</span>
            </div>
            <Button
              size="sm"
              onClick={e => {
                e.stopPropagation();
                onRestore?.();
              }}
              disabled={isRestoring}
              className={cn(
                "w-full gap-1.5 text-xs text-white",
                isCustomGame
                  ? "bg-gradient-to-r from-purple-500 to-pink-500 hover:from-purple-600 hover:to-pink-600"
                  : "bg-gradient-to-r from-blue-500 to-cyan-500 hover:from-blue-600 hover:to-cyan-600"
              )}
            >
              {isRestoring ? (
                <>
                  <Loader className="h-3.5 w-3.5 animate-spin" />
                  {t("library.cloudOnly.restoring")}
                </>
              ) : isCustomGame ? (
                <>
                  <Plus className="h-3.5 w-3.5" />
                  {t("library.cloudOnly.restoreCustom")}
                </>
              ) : (
                <>
                  <CloudDownload className="h-3.5 w-3.5" />
                  {t("library.cloudOnly.restore")}
                </>
              )}
            </Button>
          </CardFooter>
        </Card>

        <AlertDialog open={isConfirmDeleteOpen} onOpenChange={setIsConfirmDeleteOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {t("library.cloudOnly.deleteConfirmTitle") ||
                  "Remove from Cloud Library?"}
              </AlertDialogTitle>
              <AlertDialogDescription className="text-muted-foreground">
                {t("library.cloudOnly.deleteConfirmDescription", { game: game.name }) ||
                  `This will permanently remove "${game.name}" and its saved playtime from your cloud library. This cannot be undone.`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  setIsConfirmDeleteOpen(false);
                  onDelete?.();
                }}
              >
                {t("library.cloudOnly.delete") || "Remove from Cloud"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </>
    );
  }
);

CloudOnlyGameCard.displayName = "CloudOnlyGameCard";

const persistPlayLaterCoverUrl = (gameName, url) => {
  if (!gameName || !url || url.startsWith("blob:")) return;
  try {
    const list = JSON.parse(localStorage.getItem("play-later-games") || "[]");
    const index = list.findIndex(g => g.game === gameName);
    if (index === -1 || list[index].coverUrl === url) return;
    list[index] = { ...list[index], coverUrl: url };
    safeSetItem("play-later-games", JSON.stringify(list));
  } catch (error) {
    console.warn("Failed to persist Play Later cover URL:", error);
  }
};

// Play Later game card
const PlayLaterGameCard = memo(({ game, onDownload, onRemove }) => {
  const { t } = useLanguage();
  const [imageData, setImageData] = useState(() => game.coverUrl || null);

  // Load Play Later card image. If we already have a persisted cover URL from
  // a previous session, use it immediately and skip re-fetching entirely.
  useEffect(() => {
    if (game.coverUrl) {
      setImageData(game.coverUrl);
      return;
    }

    let isMounted = true;
    const loadImage = async () => {
      // 1. Load via imgID when available (games from Search/Download always have one)
      if (game.imgID) {
        try {
          const imageCacheService = await import("@/services/images/imageCacheService");
          const url = await imageCacheService.default.getImage(game.imgID, {
            priority: "normal",
            quality: "high",
          });
          if (url && isMounted) {
            setImageData(url);
            persistPlayLaterCoverUrl(game.game, url);
            return;
          }
        } catch (error) {
          console.warn("imageCacheService failed for play later image:", error);
        }
      }

      // 2. Try SteamGridDB fallback when no imgID is available
      if (game.game && !game.imgID) {
        try {
          const steamGridImageService =
            await import("@/services/images/steamGridImageService");
          const assets = await steamGridImageService.default.getAssets(game.game);
          const imageUrl = steamGridImageService.default.pickUrl(assets, "card");
          if (imageUrl && isMounted) {
            setImageData(imageUrl);
            persistPlayLaterCoverUrl(game.game, imageUrl);
            return;
          }
        } catch (error) {
          console.warn("SteamGridDB fallback failed for play later image:", error);
        }
      }
    };
    loadImage();
    return () => {
      isMounted = false;
    };
  }, [game.game, game.imgID, game.coverUrl]);

  const formatAddedDate = timestamp => {
    if (!timestamp) return "";
    const date = new Date(timestamp);
    return date.toLocaleDateString();
  };

  return (
    <Card
      className={cn(
        "group relative overflow-hidden rounded-xl border border-border bg-card shadow-lg transition-all duration-200",
        "press hover:-translate-y-1 hover:shadow-xl"
      )}
    >
      <CardContent className="p-0">
        <div className="relative aspect-[2/3] overflow-hidden">
          {/* Amber overlay with shimmer animation */}
          <div className="absolute inset-0 z-10 bg-gradient-to-br from-amber-400/40 via-orange-500/30 to-amber-600/40">
            <div
              className="absolute inset-0 -translate-x-full animate-[shimmer_2s_infinite]"
              style={{
                background:
                  "linear-gradient(90deg, transparent, rgba(255,255,255,0.15), transparent)",
              }}
            />
          </div>
          {imageData ? (
            <img
              src={imageData}
              alt={game.game}
              className="h-full w-full border-b border-border object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-muted">
              <Gamepad2 className="h-12 w-12 text-muted-foreground/30" />
            </div>
          )}
          {/* Play Later badge */}
          <span className="absolute left-2 top-2 z-20 flex items-center gap-1 rounded bg-amber-500/90 px-2 py-0.5 text-xs font-medium text-white">
            <Clock className="h-3 w-3" />
            {t("library.playLater.badge")}
          </span>
          {/* Remove button */}
          <button
            onClick={e => {
              e.stopPropagation();
              onRemove();
            }}
            className="absolute right-2 top-2 z-20 rounded-full bg-black/50 p-1.5 text-white opacity-0 transition-opacity hover:bg-black/70 group-hover:opacity-100"
            title={t("library.playLater.remove")}
          >
            <Plus className="h-3 w-3 rotate-45" />
          </button>
        </div>
      </CardContent>
      <CardFooter className="flex flex-col items-start gap-2 px-3 py-2">
        <div className="flex w-full items-center gap-1.5">
          <h3 className="flex-1 truncate text-sm font-semibold leading-tight text-foreground">
            {game.game}
          </h3>
          {game.online && <Gamepad2 className="h-3.5 w-3.5 text-muted-foreground" />}
          {game.dlc && <Gift className="h-3.5 w-3.5 text-muted-foreground" />}
        </div>
        <div className="flex w-full items-center justify-between text-xs text-muted-foreground">
          {game.size && <span>{game.size}</span>}
          {game.addedAt && (
            <span>
              {t("library.playLater.addedOn")} {formatAddedDate(game.addedAt)}
            </span>
          )}
        </div>
        <Button
          onClick={onDownload}
          className="w-full gap-2 bg-gradient-to-r from-amber-500 to-orange-500 text-white hover:from-amber-600 hover:to-orange-600"
        >
          <ArrowDown className="h-4 w-4" />
          {t("library.playLater.download")}
        </Button>
      </CardFooter>
    </Card>
  );
});

PlayLaterGameCard.displayName = "PlayLaterGameCard";

const DeletedGameCard = memo(({ game, onRestore, onRemove, isRestoring }) => {
  const { t } = useLanguage();
  const [imageData, setImageData] = useState(
    () => gameImageCache.get(game.game || game.name) ?? null
  );
  const [isConfirmRemoveOpen, setIsConfirmRemoveOpen] = useState(false);
  const gameName = game.game || game.name || "";
  const isCustomGame = !game.gameID;

  useEffect(() => {
    let cancelled = false;
    if (gameImageCache.has(gameName)) {
      setImageData(gameImageCache.get(gameName));
      return;
    }
    (async () => {
      if (game.imgID) {
        try {
          const { default: imageCacheSvc } =
            await import("@/services/images/imageCacheService");
          const url = await imageCacheSvc.getImage(game.imgID, {
            priority: "low",
            quality: "high",
          });
          if (url && !cancelled) {
            gameImageCache.set(gameName, url);
            setImageData(url);
            return;
          }
        } catch {
          /* fall through */
        }
      }
      if (gameName) {
        try {
          const { default: sgSvc } =
            await import("@/services/images/steamGridImageService");
          const assets = await sgSvc.getAssets(gameName);
          const url = sgSvc.pickUrl(assets, "card");
          if (url && !cancelled) {
            gameImageCache.set(gameName, url);
            setImageData(url);
          }
        } catch {
          /* silent */
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [gameName, game.imgID]);

  const formatPlaytime = seconds => {
    if (!seconds || seconds < 60)
      return t("library.neverPlayed") || "You haven't played this game yet";
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    if (hours === 0) return `${minutes} ${t("library.minutes") || "minutes"}`;
    if (minutes === 0) return `${hours} ${t("library.hours") || "hours"}`;
    return `${hours} ${t("library.hours") || "hours"} ${minutes} ${t("library.minutes") || "minutes"}`;
  };

  const formatDeletedAt = timestamp => {
    if (!timestamp) return "";
    try {
      return new Date(timestamp).toLocaleDateString();
    } catch {
      return "";
    }
  };

  return (
    <>
      <Card
        className={cn(
          "group relative overflow-hidden rounded-xl border border-border bg-card shadow-lg transition-all duration-200",
          "press hover:-translate-y-1 hover:shadow-xl"
        )}
      >
        <CardContent className="p-0">
          <div className="relative aspect-[2/3] overflow-hidden">
            {/* Muted overlay to distinguish from active library cards */}
            <div className="absolute inset-0 z-10 bg-background/60" />
            {imageData ? (
              <img
                src={imageData}
                alt={gameName}
                className="h-full w-full border-b border-border object-cover grayscale"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center bg-muted">
                <History className="h-12 w-12 text-muted-foreground/30" />
              </div>
            )}
            {/* History badge */}
            <span className="absolute left-2 top-2 z-20 flex items-center gap-1 rounded bg-muted-foreground/80 px-2 py-0.5 text-xs font-medium text-white">
              <History className="h-3 w-3" />
              {t("library.history.badge") || "Removed"}
            </span>
            {/* Remove from history button */}
            <button
              onClick={e => {
                e.stopPropagation();
                setIsConfirmRemoveOpen(true);
              }}
              className="absolute right-2 top-2 z-20 rounded-full bg-black/50 p-1.5 text-white opacity-0 transition-opacity hover:bg-black/70 group-hover:opacity-100"
              title={t("library.history.removeForever") || "Remove from History"}
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        </CardContent>
        <CardFooter className="flex flex-col items-start gap-1.5 px-3 py-2">
          <div className="flex w-full items-center gap-1.5">
            <h3 className="flex-1 truncate text-sm font-semibold leading-tight text-foreground">
              {gameName}
            </h3>
            {game._hasMultipleInstalls && (
              <p
                className="w-full truncate text-xs text-muted-foreground"
                title={game.executable || game._sourceDir}
              >
                {game._sourceDir || game.executable}
              </p>
            )}
            {game.online && (
              <Gamepad2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            )}
            {game.dlc && <Gift className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
          </div>
          <div className="flex w-full items-center gap-1.5 text-xs text-muted-foreground">
            <Clock className="h-3 w-3 shrink-0" />
            <span className="truncate">{formatPlaytime(displayPlayTime(game))}</span>
          </div>
          {game.deletedAt && (
            <div className="flex w-full items-center gap-1.5 text-[11px] text-muted-foreground/70">
              <span className="truncate">
                {t("library.history.removedOn") || "Removed"}{" "}
                {formatDeletedAt(game.deletedAt)}
              </span>
            </div>
          )}
          <Button
            size="sm"
            onClick={onRestore}
            disabled={isRestoring}
            className="w-full gap-1.5 bg-gradient-to-r from-primary to-primary/70 text-xs text-white hover:from-primary/90 hover:to-primary/60"
          >
            {isRestoring ? (
              <>
                <Loader className="h-3.5 w-3.5 animate-spin" />
                {t("library.history.restoring") || "Finding game..."}
              </>
            ) : isCustomGame ? (
              <>
                <RotateCcw className="h-3.5 w-3.5" />
                {t("library.history.restoreCustom") || "Re-add & Restore"}
              </>
            ) : (
              <>
                <RotateCcw className="h-3.5 w-3.5" />
                {t("library.history.restore") || "Redownload & Restore"}
              </>
            )}
          </Button>
        </CardFooter>
      </Card>

      <AlertDialog open={isConfirmRemoveOpen} onOpenChange={setIsConfirmRemoveOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("library.history.removeForeverTitle") || "Remove from History?"}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-muted-foreground">
              {t("library.history.removeForeverDescription", { game: gameName }) ||
                `This will permanently delete the saved playtime and stats for ${gameName}. This action cannot be undone.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setIsConfirmRemoveOpen(false);
                onRemove();
              }}
            >
              {t("library.history.removeForever") || "Remove from History"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
});

DeletedGameCard.displayName = "DeletedGameCard";

const AddGameForm = ({
  onSuccess,
  onRestorePrompt,
  onLibraryChanged,
  initialExecutablePath,
}) => {
  const { t } = useLanguage();
  const [mode, setMode] = useState("manual");
  const [scanBusy, setScanBusy] = useState(false);

  useEffect(() => {
    if (initialExecutablePath) setMode("manual");
  }, [initialExecutablePath]);

  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={scanBusy}
          className={cn(
            "h-9 flex-1 text-sm text-foreground",
            mode === "manual" && "border-primary/50 bg-primary/10 text-primary"
          )}
          onClick={() => setMode("manual")}
        >
          {t("library.addGame.folderScan.modeManual")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={scanBusy}
          className={cn(
            "h-9 flex-1 text-sm text-foreground",
            mode === "scan" && "border-primary/50 bg-primary/10 text-primary"
          )}
          onClick={() => setMode("scan")}
        >
          {t("library.addGame.folderScan.modeFolder")}
        </Button>
      </div>
      {mode === "manual" ? (
        <ManualAddGameForm
          onSuccess={onSuccess}
          onRestorePrompt={onRestorePrompt}
          initialExecutablePath={initialExecutablePath}
        />
      ) : (
        <FolderScanGameForm
          onSuccess={onSuccess}
          onLibraryChanged={onLibraryChanged}
          onBusyChange={setScanBusy}
        />
      )}
    </div>
  );
};

const FolderScanGameForm = ({ onSuccess, onLibraryChanged, onBusyChange }) => {
  const { t } = useLanguage();
  const [isScanning, setIsScanning] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [hasScanned, setHasScanned] = useState(false);
  const [rootPath, setRootPath] = useState("");
  const [games, setGames] = useState([]);
  const [skippedCount, setSkippedCount] = useState(0);
  const [inaccessibleCount, setInaccessibleCount] = useState(0);
  const [existingNames, setExistingNames] = useState(() => new Set());

  useEffect(() => {
    onBusyChange?.(isScanning || isSubmitting);
  }, [isScanning, isSubmitting, onBusyChange]);

  const updateRow = (id, patch) => {
    setGames(prev => prev.map(g => (g.id === id ? { ...g, ...patch } : g)));
  };

  const handleScan = async () => {
    if (isScanning || isSubmitting) return;
    setIsScanning(true);
    try {
      const result = await window.electron.scanGameFolders();
      if (!result) {
        toast.error(t("library.addGame.folderScan.scanFailed"));
        return;
      }
      if (result.canceled) return;
      if (!result.success) {
        toast.error(result.error || t("library.addGame.folderScan.scanFailed"));
        return;
      }

      const installed = await window.electron.getGames();
      const custom = await window.electron.getCustomGames();
      const names = new Set();
      [...(installed || []), ...(custom || []).filter(game => !game._isDeleted)].forEach(
        game => {
          const normalized = normalizeGameName(game.game || game.name);
          if (normalized) names.add(normalized);
        }
      );
      setExistingNames(names);

      setRootPath(result.rootPath || "");
      setSkippedCount(result.skipped || 0);
      setInaccessibleCount(result.inaccessible || 0);
      setGames(
        (result.games || []).map(candidate => ({
          ...candidate,
          id: candidate.folderPath,
          included: true,
          name: candidate.name,
          executable:
            candidate.executables.length === 1 ? candidate.executables[0].path : "",
          version: "",
          isOnline: false,
          hasDLC: false,
          error: "",
        }))
      );
      setHasScanned(true);
    } catch (error) {
      console.error("[FolderScanGameForm] Scan failed:", error);
      toast.error(t("library.addGame.folderScan.scanFailed"));
    } finally {
      setIsScanning(false);
    }
  };

  const getRowError = game => {
    const normalized = normalizeGameName(game.name);
    if (!game.name.trim()) return t("library.addGame.folderScan.missingName");
    if (!game.executable) return t("library.addGame.folderScan.missingExecutable");
    if (existingNames.has(normalized))
      return t("library.addGame.folderScan.duplicateExisting");
    if (
      games.some(
        g => g.id !== game.id && g.included && normalizeGameName(g.name) === normalized
      )
    ) {
      return t("library.addGame.folderScan.duplicateScan");
    }
    return "";
  };

  const includedGames = games.filter(g => g.included);
  const canImport =
    !isScanning &&
    !isSubmitting &&
    includedGames.length > 0 &&
    includedGames.every(g => !getRowError(g));

  const handleImport = async () => {
    if (!canImport) return;
    setIsSubmitting(true);
    const failed = [];
    let successCount = 0;
    for (const game of games) {
      if (!game.included) continue;
      try {
        const result = await window.electron.addGame(
          game.name.trim(),
          game.isOnline,
          game.hasDLC,
          game.version.trim(),
          game.executable
        );
        if (result && result.success === true) {
          successCount += 1;
        } else {
          failed.push({
            ...game,
            error: result?.error || t("library.addGame.folderScan.scanFailed"),
          });
        }
      } catch (error) {
        failed.push({
          ...game,
          error: error.message || t("library.addGame.folderScan.scanFailed"),
        });
      }
    }
    if (successCount > 0) onLibraryChanged?.();
    setIsSubmitting(false);
    if (failed.length === 0) {
      toast.success(t("library.addGame.folderScan.success", { count: successCount }));
      onSuccess();
      return;
    }
    setGames(failed);
    toast.error(
      t("library.addGame.folderScan.partialFailure", {
        success: successCount,
        failed: failed.length,
      })
    );
  };

  return (
    <div className="space-y-4">
      <Button
        type="button"
        variant="outline"
        className="h-9 w-full justify-start text-sm font-normal hover:bg-accent"
        onClick={handleScan}
        disabled={isScanning || isSubmitting}
      >
        {isScanning ? (
          <Loader className="mr-2 h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" />
        ) : (
          <FolderOpen className="mr-2 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="truncate font-semibold text-muted-foreground">
          {isScanning
            ? t("library.addGame.folderScan.scanning")
            : hasScanned
              ? t("library.addGame.folderScan.scanAgain")
              : t("library.addGame.folderScan.chooseFolder")}
        </span>
      </Button>

      {!hasScanned && (
        <p className="text-center text-xs text-muted-foreground">
          {t("library.addGame.folderScan.intro")}
        </p>
      )}

      {hasScanned && (
        <div className="space-y-1 text-xs text-muted-foreground">
          <p className="truncate" title={rootPath}>
            {rootPath}
          </p>
          <p>{t("library.addGame.folderScan.found", { count: games.length })}</p>
          {skippedCount > 0 && (
            <p>{t("library.addGame.folderScan.skipped", { count: skippedCount })}</p>
          )}
          {inaccessibleCount > 0 && (
            <p>
              {t("library.addGame.folderScan.inaccessible", { count: inaccessibleCount })}
            </p>
          )}
        </div>
      )}

      {hasScanned && games.length === 0 && (
        <p className="text-center text-xs text-muted-foreground">
          {t("library.addGame.folderScan.noGames")}
        </p>
      )}

      <div className="space-y-3">
        {games.map(game => {
          const rowError = game.included ? getRowError(game) : "";
          return (
            <div
              key={game.id}
              className={cn(
                "space-y-2 rounded-lg border border-border p-3",
                !game.included && "opacity-60"
              )}
            >
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={game.included}
                  disabled={isSubmitting}
                  onChange={e =>
                    updateRow(game.id, { included: e.target.checked, error: "" })
                  }
                  className="h-4 w-4 shrink-0 accent-primary"
                />
                <Input
                  value={game.name}
                  disabled={!game.included || isSubmitting}
                  onChange={e => updateRow(game.id, { name: e.target.value, error: "" })}
                  className="h-8 flex-1 bg-background text-sm"
                />
              </div>

              {game.included && game.executables.length > 1 && !game.executable && (
                <p className="flex items-center gap-1.5 text-xs font-medium text-amber-500">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  {t("library.addGame.folderScan.multipleExecutables")}
                </p>
              )}

              <Select
                value={game.executable}
                disabled={!game.included || isSubmitting}
                onValueChange={value =>
                  updateRow(game.id, { executable: value, error: "" })
                }
              >
                <SelectTrigger
                  className="h-8 px-2"
                  aria-label={t("library.addGame.folderScan.executable")}
                >
                  <SelectValue
                    placeholder={t("library.addGame.folderScan.selectExecutable")}
                  />
                </SelectTrigger>
                <SelectContent>
                  {game.executables.map(exe => (
                    <SelectItem key={exe.path} value={exe.path}>
                      {exe.relativePath}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              {game.truncated && (
                <p className="flex items-center gap-1.5 text-xs font-medium text-amber-500">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  {t("library.addGame.folderScan.scanTruncated")}
                </p>
              )}

              <div className="space-y-2">
                <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/60">
                  {t("library.addGame.folderScan.metadata")}
                </p>
                <Input
                  value={game.version}
                  disabled={!game.included || isSubmitting}
                  onChange={e => updateRow(game.id, { version: e.target.value })}
                  placeholder={t("library.addGame.folderScan.version")}
                  className="h-8 bg-background text-sm"
                />
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={!game.included || isSubmitting}
                    onClick={() => updateRow(game.id, { isOnline: !game.isOnline })}
                    className={cn(
                      "flex items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition-colors",
                      game.isOnline
                        ? "border-primary/50 bg-primary/10 text-primary"
                        : "border-border bg-muted/30 text-muted-foreground hover:bg-muted/60"
                    )}
                  >
                    <Gamepad2 className="h-3.5 w-3.5" />
                    {t("library.addGame.folderScan.online")}
                  </button>
                  <button
                    type="button"
                    disabled={!game.included || isSubmitting}
                    onClick={() => updateRow(game.id, { hasDLC: !game.hasDLC })}
                    className={cn(
                      "flex items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition-colors",
                      game.hasDLC
                        ? "border-primary/50 bg-primary/10 text-primary"
                        : "border-border bg-muted/30 text-muted-foreground hover:bg-muted/60"
                    )}
                  >
                    <Gift className="h-3.5 w-3.5" />
                    {t("library.addGame.folderScan.dlc")}
                  </button>
                </div>
              </div>

              {(rowError || game.error) && game.included && (
                <p className="flex items-center gap-1.5 text-xs font-medium text-red-600 dark:text-red-400">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  {rowError || game.error}
                </p>
              )}
            </div>
          );
        })}
      </div>

      <AlertDialogFooter>
        <Button
          variant="outline"
          onClick={() => onSuccess()}
          disabled={isScanning || isSubmitting}
          className="text-primary"
        >
          {t("common.cancel")}
        </Button>
        <Button
          type="button"
          onClick={handleImport}
          disabled={!canImport}
          className="bg-primary text-secondary"
        >
          {isSubmitting ? (
            <>
              <Loader className="mr-2 h-4 w-4 animate-spin" />
              {t("library.addGame.folderScan.importing")}
            </>
          ) : (
            t("library.addGame.folderScan.importSelected", {
              count: includedGames.length,
            })
          )}
        </Button>
      </AlertDialogFooter>
    </div>
  );
};

const ManualAddGameForm = ({ onSuccess, onRestorePrompt, initialExecutablePath }) => {
  const { t } = useLanguage();
  const { settings } = useSettings();
  const [formData, setFormData] = useState({
    executable: "",
    name: "",
    hasVersion: false,
    version: "",
    isOnline: false,
    hasDLC: false,
  });
  const [coverSearch, setCoverSearch] = useState({
    query: "",
    isLoading: false,
    results: [],
    selectedCover: null,
  });
  const [coverImageUrls, setCoverImageUrls] = useState({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Add debounce timer ref
  const searchDebounceRef = useRef(null);
  const minSearchLength = 2;

  const handleCoverSearch = async query => {
    // Update query immediately for UI responsiveness
    setCoverSearch(prev => ({ ...prev, query }));

    // Clear previous timer
    if (searchDebounceRef.current) {
      clearTimeout(searchDebounceRef.current);
    }

    // Don't search if query is too short
    if (!query.trim() || query.length < minSearchLength) {
      setCoverSearch(prev => ({ ...prev, results: [], isLoading: false }));
      setCoverImageUrls({});
      return;
    }

    // Set up new debounce timer
    searchDebounceRef.current = setTimeout(async () => {
      setCoverSearch(prev => ({ ...prev, isLoading: true }));
      try {
        // Use SteamGridDB for proper grid covers (600x900 portrait)
        const searchUrl = `${API_URL}/api/proxy/steamgrid/search/autocomplete/${encodeURIComponent(query)}`;
        const searchResponse = await fetch(searchUrl);

        if (!searchResponse.ok) {
          throw new Error("SteamGridDB search failed");
        }

        const searchData = await searchResponse.json();

        if (searchData.success && searchData.data && searchData.data.length > 0) {
          // Get grid images for the first few results
          const results = [];
          const imageUrls = {};

          for (const game of searchData.data.slice(0, 9)) {
            try {
              // Fetch 600x900 grid images for this game
              const gridsUrl = `${API_URL}/api/proxy/steamgrid/grids/game/${game.id}?styles=alternate&dimensions=600x900`;
              const gridsResponse = await fetch(gridsUrl);

              if (gridsResponse.ok) {
                const gridsData = await gridsResponse.json();

                if (gridsData.success && gridsData.data && gridsData.data.length > 0) {
                  // Use the first grid image
                  const firstGrid = gridsData.data[0];
                  const gameId = game.id.toString();

                  results.push({
                    game: game.name,
                    title: game.name,
                    gameID: gameId,
                    imgID: gameId,
                    img: firstGrid.url,
                  });

                  imageUrls[gameId] = firstGrid.url;
                }
              }
            } catch (gridError) {
              console.warn(`Could not fetch grids for ${game.name}:`, gridError);
            }
          }

          if (results.length > 0) {
            const firstResult = results[0];
            setCoverSearch(prev => ({
              ...prev,
              results: results,
              selectedCover: firstResult,
              isLoading: false,
            }));
            setCoverImageUrls(imageUrls);
            return;
          }
        }

        // If no results found, show empty state
        setCoverSearch(prev => ({
          ...prev,
          results: [],
          selectedCover: null,
          isLoading: false,
        }));
        setCoverImageUrls({});
      } catch (error) {
        console.error("Error searching covers:", error);
        setCoverSearch(prev => ({
          ...prev,
          results: [],
          selectedCover: null,
          isLoading: false,
        }));
        setCoverImageUrls({});
        toast.error(t("library.coverSearchError"));
      }
    }, 300); // 300ms debounce
  };

  // Shared by manual file picking and OS drag-and-drop of an .exe onto the library
  const applyExecutablePath = filePath => {
    const gameName = executableFileName(filePath).replace(GAME_EXECUTABLE_EXT_RE, "");
    setFormData(prev => ({
      ...prev,
      executable: filePath,
      name: gameName,
    }));

    // Automatically search for game cover using Steam API
    if (gameName) {
      handleCoverSearch(gameName);
    }
  };

  // Prefill the form when a .exe was dropped onto the library page
  useEffect(() => {
    if (initialExecutablePath) {
      applyExecutablePath(initialExecutablePath);
    }
  }, [initialExecutablePath]);

  // Without an executable to search by, the cover search follows the typed name
  // until the user searches for something else
  const handleNameChange = name => {
    if (!formData.executable && coverSearch.query === formData.name) {
      handleCoverSearch(name);
    }
    setFormData(prev => ({ ...prev, name }));
  };

  const handleChooseExecutable = async () => {
    const file = await window.electron.openFileDialog();
    if (file) {
      applyExecutablePath(file);
    }
  };

  const handleSubmit = async e => {
    if (e) e.preventDefault();

    console.log("[AddGameForm] handleSubmit called", { formData, isSubmitting });

    if (isSubmitting) {
      console.log("[AddGameForm] Already submitting, returning");
      return;
    }

    setIsSubmitting(true);

    try {
      console.log("[AddGameForm] Checking for duplicate games...");
      // Check if a game with this name already exists in the library
      const installedGames = await window.electron.getGames();
      const customGames = await window.electron.getCustomGames();

      console.log("[AddGameForm] Got games:", {
        installedCount: installedGames?.length,
        customCount: customGames?.length,
      });

      const allExistingGames = [
        ...(installedGames || []),
        ...(customGames || []).filter(g => !g._isDeleted),
      ];

      const normalizedFormName = normalizeGameName(formData.name);
      const gameExists = allExistingGames.some(
        game => normalizeGameName(game.game || game.name) === normalizedFormName
      );

      console.log("[AddGameForm] Duplicate check result:", {
        gameExists,
        gameName: formData.name,
      });

      if (gameExists) {
        console.log("[AddGameForm] Duplicate found, showing error");
        setIsSubmitting(false);
        onSuccess(); // Close the add game dialog
        toast.error(t("library.addGame.duplicateError"));
        return;
      }

      console.log("[AddGameForm] Adding game to library...");
      // Pass the actual image URL from SteamGridDB (600x900 grid)
      const coverImageUrl = coverSearch.selectedCover?.img;
      const result = await window.electron.addGame(
        formData.name,
        formData.isOnline,
        formData.hasDLC,
        formData.version,
        formData.executable,
        coverImageUrl
      );

      console.log("[AddGameForm] Add game result:", result);

      if (result && !result.success) {
        console.error("[AddGameForm] Failed to add game:", result.error);
        setIsSubmitting(false);
        toast.error(result.error || "Failed to add game. Please try again.");
        return;
      }

      console.log("[AddGameForm] Game added successfully");
      // Characters a file name can't hold are dropped from the saved title
      const savedName = result?.game || formData.name;

      // Download all game assets (grid, logo, hero) if a cover was selected
      if (coverSearch.selectedCover?.gameID) {
        console.log("[AddGameForm] Downloading game assets...");
        const assetTypes = [
          {
            type: "grids",
            key: "grid",
            filename: "grid.ascendara.jpg",
            params: "?styles=alternate&dimensions=600x900",
          },
          {
            type: "logos",
            key: "logo",
            filename: "logo.ascendara.png",
            params: "?styles=white&sort=score",
          },
          {
            type: "heroes",
            key: "hero",
            filename: "hero.ascendara.jpg",
            params: "?styles=alternate",
          },
        ];

        let downloadedCount = 0;
        for (const { type, filename, params } of assetTypes) {
          try {
            const url = `${API_URL}/api/proxy/steamgrid/${type}/game/${coverSearch.selectedCover.gameID}${params}`;
            const response = await fetch(url);

            if (response.ok) {
              const data = await response.json();
              if (data.success && data.data && data.data.length > 0) {
                const assetUrl = data.data[0].url;

                // Download the image
                const imageResponse = await fetch(assetUrl);
                const blob = await imageResponse.blob();

                // Convert to base64
                const reader = new FileReader();
                const base64Promise = new Promise(resolve => {
                  reader.onloadend = () => resolve(reader.result);
                  reader.readAsDataURL(blob);
                });

                const dataUrl = await base64Promise;

                // Save to game directory via IPC
                await window.electron.saveGameAsset(savedName, filename, dataUrl);
                downloadedCount++;

                // If this is the grid image, notify library card via event
                if (type === "grids") {
                  window.dispatchEvent(
                    new CustomEvent("game-cover-updated", {
                      detail: { gameName: savedName, dataUrl },
                    })
                  );
                }
              }
            }
          } catch (e) {
            console.warn(`[AddGameForm] Failed to download ${type}:`, e);
          }
        }
        console.log(`[AddGameForm] Downloaded ${downloadedCount} assets`);
      }

      // Check if there is a saved deletion stub for this game name — prompt to restore
      try {
        const freshCustomGames = await window.electron.getCustomGames();
        const stub = (freshCustomGames || []).find(
          g => g._isDeleted && normalizeGameName(g.game) === normalizeGameName(savedName)
        );
        if (stub && onRestorePrompt) {
          onRestorePrompt({ gameName: savedName, stub });
        }
      } catch (e) {
        console.warn("[AddGameForm] Could not check for restore stub:", e);
      }

      toast.success(t("library.addGame.success"));
      setIsSubmitting(false);
      onSuccess();
    } catch (error) {
      console.error("[AddGameForm] Error in handleSubmit:", error);
      setIsSubmitting(false);
      toast.error("Failed to add game. Please try again.");
    }
  };

  return (
    <div className="space-y-4">
      {/* ── Executable picker + Steam import ── */}
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          className="h-9 flex-1 justify-start truncate text-left text-sm font-normal text-foreground hover:bg-accent"
          onClick={handleChooseExecutable}
        >
          <FolderOpen className="mr-2 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate font-semibold text-muted-foreground">
            {formData.executable
              ? executableFileName(formData.executable)
              : t("library.chooseExecutableFile")}
          </span>
        </Button>
      </div>

      {!formData.executable && (
        <p className="text-xs text-muted-foreground">
          {t("library.addGame.executableOptional")}
        </p>
      )}

      {/* ── Game name ── */}
      <Input
        id="name"
        value={formData.name}
        onChange={e => handleNameChange(e.target.value)}
        placeholder={t("library.gameName")}
        className="h-9 bg-background text-sm"
      />

      {/* ── Toggles row ── */}
      <div className="grid grid-cols-3 gap-2">
        <button
          type="button"
          onClick={() =>
            setFormData(prev => ({
              ...prev,
              hasVersion: !prev.hasVersion,
              version: prev.hasVersion ? "" : prev.version,
            }))
          }
          className={cn(
            "flex flex-col items-center gap-1 rounded-lg border px-3 py-2 text-xs transition-colors",
            formData.hasVersion
              ? "border-primary/50 bg-primary/10 text-primary"
              : "border-border bg-muted/30 text-muted-foreground hover:bg-muted/60"
          )}
        >
          <Tag className="h-3.5 w-3.5" />
          {t("library.version")}
        </button>
        <button
          type="button"
          onClick={() => setFormData(prev => ({ ...prev, isOnline: !prev.isOnline }))}
          className={cn(
            "flex flex-col items-center gap-1 rounded-lg border px-3 py-2 text-xs transition-colors",
            formData.isOnline
              ? "border-primary/50 bg-primary/10 text-primary"
              : "border-border bg-muted/30 text-muted-foreground hover:bg-muted/60"
          )}
        >
          <Gamepad2 className="h-3.5 w-3.5" />
          {t("library.hasOnlineFix")}
        </button>
        <button
          type="button"
          onClick={() => setFormData(prev => ({ ...prev, hasDLC: !prev.hasDLC }))}
          className={cn(
            "flex flex-col items-center gap-1 rounded-lg border px-3 py-2 text-xs transition-colors",
            formData.hasDLC
              ? "border-primary/50 bg-primary/10 text-primary"
              : "border-border bg-muted/30 text-muted-foreground hover:bg-muted/60"
          )}
        >
          <Gift className="h-3.5 w-3.5" />
          {t("library.includesAllDLCs")}
        </button>
      </div>

      {/* ── Version input (revealed when toggled) ── */}
      {formData.hasVersion && (
        <Input
          id="version"
          value={formData.version}
          onChange={e => setFormData(prev => ({ ...prev, version: e.target.value }))}
          placeholder={t("library.versionPlaceholder")}
          className="h-9 bg-background text-sm"
        />
      )}

      {/* ── Cover art search ── */}
      <div className="flex gap-3">
        <div className="flex-1 space-y-2">
          <div className="relative">
            <SearchIcon className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="coverSearch"
              value={coverSearch.query}
              onChange={e => handleCoverSearch(e.target.value)}
              className="h-9 bg-background pl-8 text-sm"
              placeholder={t("library.searchGameCover")}
              minLength={minSearchLength}
            />
          </div>

          {coverSearch.query.length < minSearchLength ? (
            <p className="text-center text-xs text-muted-foreground">
              {t("library.enterMoreChars", { count: minSearchLength })}
            </p>
          ) : coverSearch.isLoading ? (
            <div className="flex justify-center py-3">
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            </div>
          ) : coverSearch.results.length > 0 ? (
            <div className="grid grid-cols-4 gap-2">
              {coverSearch.results.map((cover, index) => (
                <div
                  key={index}
                  onClick={() =>
                    setCoverSearch(prev => ({ ...prev, selectedCover: cover }))
                  }
                  className={cn(
                    "relative aspect-[3/4] cursor-pointer overflow-hidden rounded-md border-2 transition-all",
                    coverSearch.selectedCover === cover
                      ? "border-primary shadow-md"
                      : "border-transparent hover:border-primary/40"
                  )}
                >
                  <img
                    src={cover.img}
                    alt={cover.title}
                    className="h-full w-full object-cover"
                  />
                  {coverSearch.selectedCover === cover && (
                    <div className="absolute inset-0 flex items-center justify-center bg-primary/20">
                      <div className="rounded-full bg-primary p-1">
                        <svg
                          className="text-primary-foreground h-3 w-3"
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                          strokeWidth={3}
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M5 13l4 4L19 7"
                          />
                        </svg>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-center text-xs text-muted-foreground">
              {t("library.noResultsFound")}
            </p>
          )}
        </div>

        {/* Selected cover preview */}
        {coverSearch.selectedCover && (
          <div className="relative aspect-[3/4] w-24 shrink-0 overflow-hidden rounded-lg border-2 border-primary shadow-md">
            <img
              src={coverSearch.selectedCover.img}
              alt={coverSearch.selectedCover.title}
              className="h-full w-full object-cover"
            />
          </div>
        )}
      </div>

      {/* ── Footer ── */}
      <AlertDialogFooter>
        <Button variant="outline" onClick={() => onSuccess()} className="text-primary">
          {t("common.cancel")}
        </Button>
        <Button
          type="button"
          onClick={handleSubmit}
          disabled={!formData.name.trim() || isSubmitting}
          className="bg-primary text-secondary"
        >
          {isSubmitting ? (
            <>
              <Loader className="mr-2 h-4 w-4 animate-spin" />
              {t("common.loading")}
            </>
          ) : (
            t("library.addGame.title")
          )}
        </Button>
      </AlertDialogFooter>
    </div>
  );
};

// Drag and Drop Components

// Draggable wrapper for game cards
const DraggableGameCard = ({ game, children, disabled = false }) => {
  const [{ isDragging }, drag] = useDrag(
    () => ({
      type: "GAME",
      item: { ...game },
      canDrag: !disabled,
      collect: monitor => ({
        isDragging: monitor.isDragging(),
      }),
    }),
    [game, disabled]
  );

  return (
    <div ref={drag} data-tour="library-game" style={{ opacity: isDragging ? 0.5 : 1 }}>
      {children}
    </div>
  );
};

// Droppable wrapper for folder cards
const DroppableFolderCard = memo(({ folder, onOpen, onDropGame, children }) => {
  const [{ isOver, canDrop }, drop] = useDrop(
    () => ({
      accept: "GAME",
      drop: item => {
        if (onDropGame) onDropGame(item, folder.game);
      },
      canDrop: item => {
        // Prevent dropping a game that's already in this folder, even if casing or
        // filesystem sanitization differs.
        const droppedName = normalizeGameName(item.game || item.name);
        return !folder.items?.some(
          g => normalizeGameName(g.game || g.name) === droppedName
        );
      },
      collect: monitor => ({
        isOver: monitor.isOver(),
        canDrop: monitor.canDrop(),
      }),
    }),
    [folder, onDropGame]
  );

  return (
    <div
      ref={drop}
      style={{
        background: isOver && canDrop ? "#e0e7ff" : "transparent",
        borderRadius: "8px",
        transition: "background-color 0.2s",
      }}
      onClick={() => onOpen?.(folder)}
    >
      {children}
    </div>
  );
});

DroppableFolderCard.displayName = "DroppableFolderCard";

export default Library;
