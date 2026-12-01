import {
  libraryInstallKey,
  resolveLibraryConflicts,
  readLibraryChoices,
  reconcileFolderItems,
} from "@/lib/libraryConflicts";
import React, { useEffect, useMemo, useState, useRef } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import "@/components/ui/button";
import {
  ChevronLeft,
  Heart,
  Gamepad2,
  Gift,
  FolderUp,
  Pencil,
  Folder,
  Import,
} from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import {
  getFolderByName,
  deleteFolder,
  removeGameFromFolder,
  updateFolderName,
  loadFolders,
} from "@/lib/folderManager";
import { Input } from "@/components/ui/input";
import { gameImageCache, loadGameCover } from "@/lib/gameImageCache";
import { useAuth } from "@/context/AuthContext";
import { verifyAscendAccess } from "@/services/firebase/firebaseService";
import gameService from "@/services/games/gameService";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { useSettings } from "@/context/SettingsContext";
import { useStoreLibrary } from "@/hooks/useStoreLibrary";
import { blockGamePageNavigation } from "@/lib/gamePageAccess";
import {
  collectionEntries,
  collectionSource,
  isInstalledGame,
  isUninstalledEntry,
  markPlayLaterDownload,
  readCollectionDisplay,
  readPlayLater,
  resolveFolderItems,
} from "@/lib/libraryCollection";
import { getGameDisplayName, normalizeGameName } from "@/lib/libraryGames";
import { storeLibraryEntries } from "@/lib/storeLibrary";
import { findRemovedGame } from "@/services/library/removedGameService";
import { MENU_BAR_HEIGHT_PX } from "@/lib/appChromeGeometry";
import { displayPlayTime } from "@/lib/playTime";

// Shared with Library/GameScreen so covers already loaded there appear instantly
const imageCache = {
  get: id => gameImageCache.get(id),
  set: (id, url) => gameImageCache.set(id, url),
};

// Defined outside FolderView so it never gets recreated on parent re-render,
// which was causing the cleanup `cancelled = true` to fire before IPC resolved.
const GameCard = React.memo(
  ({ game, favorites, hasUpdate, onPlay, onRemove, onToggleFavorite, t }) => {
    const [isHovered, setIsHovered] = useState(false);
    const [imageData, setImageData] = useState(
      () => imageCache.get(game.game || game.name) ?? null
    );
    const gameId = game.game || game.name;
    const isFavorite = favorites.includes(gameId);
    const playTime = displayPlayTime(game);

    useEffect(() => {
      let cancelled = false;
      if (imageCache.get(gameId)) {
        setImageData(imageCache.get(gameId));
        return;
      }
      loadGameCover(game).then(image => {
        if (!cancelled && image) setImageData(image);
      });
      return () => {
        cancelled = true;
      };
    }, [gameId, game.isCustom]);

    return (
      <Card
        className={cn(
          "group relative overflow-hidden rounded-xl border border-border bg-card shadow-md transition-all duration-200",
          "press hover:-translate-y-1 hover:border-primary/30 hover:shadow-xl",
          "cursor-pointer"
        )}
        onClick={e => {
          if (e.target.closest("button")) return;
          onPlay(game);
        }}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
      >
        <CardContent className="p-0">
          <div className="relative aspect-[2/3] overflow-hidden">
            {imageData ? (
              <img
                src={imageData}
                alt={gameId}
                className={cn(
                  "h-full w-full object-cover transition-transform duration-300 group-hover:scale-105",
                  game._collection && "opacity-50 grayscale-[40%]"
                )}
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center bg-muted">
                <Gamepad2 className="h-12 w-12 text-muted-foreground/30" />
              </div>
            )}
            {game._collection && (
              <span className="absolute left-2 top-2 z-10 rounded bg-black/60 px-2 py-0.5 text-[10px] font-semibold text-white">
                {t("library.collection.notInstalled")}
              </span>
            )}
            {hasUpdate && (
              <span className="absolute left-2 top-2 z-10 flex items-center gap-1 rounded-full bg-primary px-2 py-0.5 text-[10px] font-semibold text-secondary">
                <Import className="h-3 w-3" />
                {t("gameScreen.updateBadge")}
              </span>
            )}
            <div
              className={cn(
                "absolute inset-0 flex flex-col justify-end bg-gradient-to-t from-black/80 via-black/20 to-transparent p-3 transition-opacity duration-200",
                isHovered ? "opacity-100" : "opacity-0"
              )}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  {game.online && <Gamepad2 className="h-3.5 w-3.5 text-white/70" />}
                  {game.dlc && <Gift className="h-3.5 w-3.5 text-white/70" />}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    className="rounded-full bg-black/40 p-1.5 text-white hover:bg-black/60"
                    title={t("library.removeFromFolder")}
                    onClick={e => {
                      e.stopPropagation();
                      onRemove(gameId);
                    }}
                  >
                    <FolderUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    className="rounded-full bg-black/40 p-1.5 text-white hover:bg-black/60"
                    title={
                      isFavorite ? t("library.removeFavorite") : t("library.addFavorite")
                    }
                    onClick={e => {
                      e.stopPropagation();
                      onToggleFavorite(gameId);
                    }}
                  >
                    <Heart
                      className={cn(
                        "h-3.5 w-3.5",
                        isFavorite ? "fill-primary text-primary" : "fill-none text-white"
                      )}
                    />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </CardContent>
        <CardFooter className="flex flex-col items-start gap-1 px-3 py-2">
          <h3 className="w-full truncate text-sm font-semibold leading-tight text-foreground">
            {gameId}
          </h3>
          <p className="text-xs text-muted-foreground">
            {game._collection
              ? t(`library.${game._collection}.title`)
              : playTime !== undefined
                ? playTime < 60
                  ? t("library.lessThanMinute")
                  : playTime < 3600
                    ? `${Math.floor(playTime / 60)}m`
                    : `${Math.floor(playTime / 3600)}h`
                : t("library.neverPlayed")}
          </p>
        </CardFooter>
      </Card>
    );
  }
);

// Games the folder remembers but that aren't installed stay out of sight
const installedItems = items => (items || []).filter(game => !game._missing);

// Cheap equality check over what the grid renders, to skip no-op re-renders
const sameFolderGames = (a, b) =>
  a.length === b.length &&
  a.every((g, i) => {
    const h = b[i];
    return (
      (g.game || g.name) === (h.game || h.name) &&
      g._sourceDir === h._sourceDir &&
      g.executable === h.executable &&
      g.gameID === h.gameID &&
      g.version === h.version &&
      g.playTime === h.playTime &&
      g.playTimeAdjustment === h.playTimeAdjustment &&
      g.online === h.online &&
      g.dlc === h.dlc
    );
  });

const FolderView = () => {
  const { folderName } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useLanguage();
  const [folderGames, setFolderGames] = useState(() =>
    installedItems(getFolderByName(decodeURIComponent(folderName))?.items)
  );
  const { settings } = useSettings();
  const installedOnly = new URLSearchParams(location.search).get("installed") === "1";
  const storeLibrary = useStoreLibrary();
  // Games the folder remembers that aren't installed, and the library records needed
  // to tell which of them are in the library some other way
  const [missingItems, setMissingItems] = useState([]);
  const [libraryRecords, setLibraryRecords] = useState(null);
  const [favorites, setFavorites] = useState([]);
  const lastFolderNameRef = useRef(folderName);
  const lastFolderGamesRef = useRef([]);
  const isMounted = useRef(true);
  // Latest installed + custom records, so opening a game doesn't rescan disk
  const libraryRecordsRef = useRef(null);
  const [isLoading, setIsLoading] = useState(false);
  const [showRenameDialog, setShowRenameDialog] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [renameError, setRenameError] = useState("");
  const { user } = useAuth();
  const [hasAscendAccess, setHasAscendAccess] = useState(false);
  const [gameUpdates, setGameUpdates] = useState({}); // {gameID: updateInfo}

  useEffect(() => {
    let cancelled = false;
    if (!user) {
      setHasAscendAccess(false);
      return;
    }
    verifyAscendAccess()
      .then(result => !cancelled && setHasAscendAccess(!!result?.hasAccess))
      .catch(() => !cancelled && setHasAscendAccess(false));
    return () => {
      cancelled = true;
    };
  }, [user]);

  // Same check the library runs; answers are shared through gameService's cache
  const updateCheckKey = folderGames
    .filter(g => !g.isCustom && g.gameID)
    .map(g => `${g.gameID}|${g.version || ""}`)
    .sort()
    .join("\n");
  useEffect(() => {
    if (!hasAscendAccess || !updateCheckKey) {
      setGameUpdates({});
      return;
    }
    const gamesToCheck = [...new Set(updateCheckKey.split("\n"))].map(entry => {
      const sep = entry.indexOf("|");
      return { gameID: entry.slice(0, sep), version: entry.slice(sep + 1) };
    });
    let cancelled = false;
    Promise.all(
      gamesToCheck.map(({ gameID, version }) =>
        gameService.checkGameUpdate(gameID, version).catch(() => null)
      )
    ).then(results => {
      if (cancelled) return;
      const updates = {};
      results.forEach((result, i) => {
        if (result?.updateAvailable) updates[gamesToCheck[i].gameID] = result;
      });
      setGameUpdates(updates);
    });
    return () => {
      cancelled = true;
    };
  }, [hasAscendAccess, updateCheckKey]);

  // Keep the last valid folderName and games for smooth transition
  React.useEffect(() => {
    if (folderName) lastFolderNameRef.current = folderName;
  }, [folderName]);
  React.useEffect(() => {
    if (folderGames && folderGames.length > 0) lastFolderGamesRef.current = folderGames;
  }, [folderGames]);

  // Debounced folder/favorites loading to prevent flicker
  // Track component mount/unmount
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  // Immediate folder loading on initial mount and folder change
  useEffect(() => {
    // Immediately load folder data when component mounts or folder changes
    // This prevents the empty state when switching folders
    if (!isMounted.current) return;

    // Set loading state
    setIsLoading(true);

    // Immediately load and cache folder data
    const folder = getFolderByName(decodeURIComponent(folderName));
    if (folder && folder.items) {
      // Keep previous games visible until new ones are ready
      // Only update if the games actually changed
      const newGames = installedItems(folder.items);
      const isSame =
        folderGames.length === newGames.length &&
        folderGames.every(
          (g, i) => (g.game || g.name) === (newGames[i].game || newGames[i].name)
        );
      if (!isSame) {
        setFolderGames(newGames);
      }
    }

    // Load folder-specific favorites
    const favoritesObj = JSON.parse(localStorage.getItem("folder-favorites") || "{}");
    const folderKey = decodeURIComponent(folderName);
    const newFavs = favoritesObj[folderKey] || [];
    const favsSame =
      favorites.length === newFavs.length && favorites.every((f, i) => f === newFavs[i]);
    if (!favsSame) {
      setFavorites(newFavs);
    }

    // Clear loading state
    setIsLoading(false);

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderName]);

  // Folder items are saved snapshots; refresh playtime from the game records.
  useEffect(() => {
    let cancelled = false;
    let requestId = 0;

    const refreshPlaytime = async () => {
      const currentRequest = ++requestId;
      try {
        const [installedGames, customGames] = await Promise.all([
          window.electron.getGames(),
          window.electron.getCustomGames(),
        ]);
        if (cancelled || currentRequest !== requestId) return;

        const records = [
          ...(Array.isArray(installedGames) ? installedGames : []).map(game => ({
            ...game,
            isCustom: false,
          })),
          ...(Array.isArray(customGames) ? customGames : []).map(game => ({
            ...game,
            isCustom: true,
          })),
        ];
        const visible = resolveLibraryConflicts(records, readLibraryChoices()).games;
        libraryRecordsRef.current = records;
        const folder = getFolderByName(decodeURIComponent(folderName));
        const members = reconcileFolderItems(folder?.items || [], visible);
        const next = installedItems(members);
        setMissingItems(members.filter(game => game._missing));
        setLibraryRecords(records);
        // Only re-render the grid when something visible actually changed
        setFolderGames(prev => (sameFolderGames(prev, next) ? prev : next));
      } catch (error) {
        console.error("Error refreshing folder playtime:", error);
      }
    };

    // Wait for the folder slide-in to finish before scanning the library from
    // disk, so the IPC work and re-render don't land mid-animation.
    const initialRefresh = setTimeout(refreshPlaytime, 300);
    window.addEventListener("focus", refreshPlaytime);
    window.addEventListener("library-install-choices-updated", refreshPlaytime);
    const unsubscribe = window.electron.onGameClosed(refreshPlaytime);
    return () => {
      cancelled = true;
      clearTimeout(initialRefresh);
      window.removeEventListener("focus", refreshPlaytime);
      window.removeEventListener("library-install-choices-updated", refreshPlaytime);
      unsubscribe();
    };
  }, [folderName, location.key]);

  const uninstalledGames = useMemo(() => {
    if (!libraryRecords || !missingItems.length) return [];
    const display = readCollectionDisplay();
    const installed = libraryRecords.filter(game => !game._isDeleted);
    const storeGames = storeLibraryEntries(
      storeLibrary.accounts,
      storeLibrary.preferences,
      installed
    );
    const entries = collectionEntries({
      playLater: readPlayLater(),
      history: libraryRecords.filter(game => game._isDeleted),
      display,
      taken: [...installed, ...storeGames],
    });
    return resolveFolderItems(missingItems, [...storeGames, ...entries]).filter(
      game => !installedOnly || isInstalledGame(game)
    );
  }, [
    libraryRecords,
    missingItems,
    storeLibrary.accounts,
    storeLibrary.preferences,
    installedOnly,
  ]);

  // Sort games to show favorites at the top
  useEffect(() => {
    // Only resort if we have games and either favorites changed or folder changed
    if (folderGames.length > 0) {
      // Get the original folder data to maintain original order for non-favorites
      const folder = getFolderByName(decodeURIComponent(folderName));
      const originalItems = folder?.items || [];

      // Create a map of original positions
      const originalPositions = {};
      originalItems.forEach((game, index) => {
        const gameId = game.game || game.name;
        originalPositions[gameId] = index;
      });

      const sortedGames = [...folderGames].sort((a, b) => {
        const aId = a.game || a.name;
        const bId = b.game || b.name;
        const aIsFav = favorites.includes(aId);
        const bIsFav = favorites.includes(bId);

        // If both are favorites or both are not favorites, use original order
        if (aIsFav === bIsFav) {
          return originalPositions[aId] - originalPositions[bId];
        }

        // Otherwise, favorites go first
        return aIsFav ? -1 : 1;
      });

      setFolderGames(prev => (sameFolderGames(prev, sortedGames) ? prev : sortedGames));
    }
  }, [favorites, folderName]);

  // Folder-specific favorite toggle (multiple favorites per folder, pinned to top)
  const toggleFavorite = gameId => {
    setFavorites(prev => {
      const folderKey = decodeURIComponent(folderName);
      const favoritesObj = JSON.parse(localStorage.getItem("folder-favorites") || "{}");
      const prevFavs = favoritesObj[folderKey] || [];
      let newFavorites;

      if (prevFavs.includes(gameId)) {
        // Unfavorite - remove from favorites
        newFavorites = prevFavs.filter(id => id !== gameId);
      } else {
        // Favorite - add to favorites
        newFavorites = [...prevFavs, gameId];
      }

      favoritesObj[folderKey] = newFavorites;
      localStorage.setItem("folder-favorites", JSON.stringify(favoritesObj));

      // Get the original folder data to maintain original order
      const folder = getFolderByName(decodeURIComponent(folderName));
      const originalItems = folder?.items || [];

      // Create a map of original positions
      const originalPositions = {};
      originalItems.forEach((game, index) => {
        const gameId = game.game || game.name;
        originalPositions[gameId] = index;
      });

      // Reorder folderGames so favorites are first, but maintain original order otherwise
      setFolderGames(currGames => {
        return [...currGames].sort((a, b) => {
          const aId = a.game || a.name;
          const bId = b.game || b.name;
          const aIsFav = newFavorites.includes(aId);
          const bIsFav = newFavorites.includes(bId);

          // If both are favorites or both are not favorites, use original order
          if (aIsFav === bIsFav) {
            return originalPositions[aId] - originalPositions[bId];
          }

          // Otherwise, favorites go first
          return aIsFav ? -1 : 1;
        });
      });

      return newFavorites;
    });
  };

  // Handle folder deletion with cleanup of favorites
  const handleDeleteFolder = () => {
    const folderKey = decodeURIComponent(folderName);

    // First clean up favorites for this folder
    const favoritesObj = JSON.parse(localStorage.getItem("folder-favorites") || "{}");
    if (favoritesObj[folderKey]) {
      delete favoritesObj[folderKey];
      localStorage.setItem("folder-favorites", JSON.stringify(favoritesObj));
    }

    // Move games back to main library if needed
    const folders = loadFolders();
    const folder = folders.find(f => f.game === folderKey);
    if (folder && folder.items && folder.items.length > 0) {
      // Add all games back to main list
      const mainGames = JSON.parse(localStorage.getItem("games") || "[]");
      const updatedGames = [...mainGames, ...folder.items];
      localStorage.setItem("games", JSON.stringify(updatedGames));
    }

    // Then delete the folder
    deleteFolder(folderKey);
    navigate("/library");
  };

  const handleOpenUninstalled = async game => {
    if (game._isStoreOwned) {
      navigate("/gamescreen", {
        state: { returnToFolder: location.pathname + location.search, gameData: game },
      });
      return;
    }
    if (game._collection === "history" && !game.gameID) {
      toast.info(t("library.history.customGameInfo"));
      return;
    }
    if (blockGamePageNavigation(settings, t)) return;
    if (game._collection === "playLater") {
      markPlayLaterDownload(game.game);
      navigate("/download", { state: { gameData: collectionSource(game) } });
      return;
    }
    const found = await findRemovedGame(game);
    if (!isMounted.current) return;
    if (found) navigate("/download", { state: { gameData: found } });
    else toast.error(t("library.cloudRestore.gameNotFound"));
  };

  const handlePlayGame = async game => {
    if (isUninstalledEntry(game)) return handleOpenUninstalled(game);
    const gameId = game.game || game.name;
    const matchesInstall = g =>
      (g.game || g.name) === gameId &&
      (!game._sourceDir ||
        (g._sourceDir === game._sourceDir && g.executable === game.executable));

    // Already have fresh records from the playtime refresh: navigate instantly
    const known = libraryRecordsRef.current?.find(
      g => Boolean(g.isCustom) === Boolean(game.isCustom) && matchesInstall(g)
    );
    if (known) {
      navigate("/gamescreen", {
        state: {
          returnToFolder: location.pathname + location.search,
          gameData: {
            ...known,
            ...(game.folderSpecificProps
              ? { folderSpecificProps: game.folderSpecificProps }
              : {}),
          },
        },
      });
      return;
    }

    // Get the complete game data from the main library to ensure we have all properties
    try {
      // First try to get from installed games
      const installedGames = await window.electron.getGames();
      const installedGame = installedGames.find(
        g =>
          !game.isCustom &&
          (g.game || g.name) === gameId &&
          (!game._sourceDir ||
            (g._sourceDir === game._sourceDir && g.executable === game.executable))
      );

      if (installedGame) {
        // Use the installed game data but preserve any folder-specific properties
        navigate("/gamescreen", {
          state: {
            returnToFolder: location.pathname + location.search,
            gameData: {
              ...installedGame,
              isCustom: false,
              // Preserve folder-specific properties if they exist
              ...(game.folderSpecificProps
                ? { folderSpecificProps: game.folderSpecificProps }
                : {}),
            },
          },
        });
        return;
      }

      // If not found in installed games, try custom games
      const customGames = await window.electron.getCustomGames();
      const customGame = customGames.find(
        g =>
          (g.game || g.name) === gameId &&
          (!game._sourceDir ||
            (g._sourceDir === game._sourceDir && g.executable === game.executable))
      );

      if (customGame) {
        // Use the custom game data but preserve any folder-specific properties
        navigate("/gamescreen", {
          state: {
            returnToFolder: location.pathname + location.search,
            gameData: {
              ...customGame,
              isCustom: true,
              // Preserve folder-specific properties if they exist
              ...(game.folderSpecificProps
                ? { folderSpecificProps: game.folderSpecificProps }
                : {}),
            },
          },
        });
        return;
      }
    } catch (error) {
      console.error("Error loading complete game data:", error);
    }

    // Fallback to using the folder game data if we couldn't get the complete data
    navigate("/gamescreen", {
      state: {
        returnToFolder: location.pathname + location.search,
        gameData: game,
      },
    });
  };

  // Handle removing a game from the folder
  const handleRemoveFromFolder = gameId => {
    const folderKey = decodeURIComponent(folderName);

    // Remove from favorites if it was favorited
    if (favorites.includes(gameId)) {
      const favoritesObj = JSON.parse(localStorage.getItem("folder-favorites") || "{}");
      if (favoritesObj[folderKey]) {
        favoritesObj[folderKey] = favoritesObj[folderKey].filter(id => id !== gameId);
        localStorage.setItem("folder-favorites", JSON.stringify(favoritesObj));
        setFavorites(prev => prev.filter(id => id !== gameId));
      }
    }

    // Remove from folder
    removeGameFromFolder(gameId, folderKey);

    // Update UI
    const updatedGames = folderGames.filter(game => (game.game || game.name) !== gameId);
    setFolderGames(updatedGames);
    setMissingItems(prev =>
      prev.filter(
        game => normalizeGameName(getGameDisplayName(game)) !== normalizeGameName(gameId)
      )
    );
    const uninstalledLeft = uninstalledGames.filter(
      game => (game.game || game.name) !== gameId
    );

    // If this was the last game in the folder, navigate back to library
    if (updatedGames.length === 0 && uninstalledLeft.length === 0) {
      // Small delay to allow the UI to update before navigating
      setTimeout(() => {
        navigate("/library");
      }, 300);
    }
  };

  const decodedName = decodeURIComponent(lastFolderNameRef.current || "");

  return (
    <div
      className="fixed inset-0 flex overflow-hidden bg-background"
      style={{ top: MENU_BAR_HEIGHT_PX }}
    >
      {/* ── Sidebar ── */}
      <aside className="flex w-60 shrink-0 flex-col border-r border-border/60">
        <button
          className="flex items-center gap-3 border-b border-border/60 px-4 pb-3 pt-3 transition-colors hover:bg-accent/50"
          onClick={() => navigate("/library")}
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/15 ring-1 ring-primary/30">
            <ChevronLeft className="h-4 w-4 text-primary" />
          </span>
          <div className="min-w-0 flex-1 text-left">
            <p className="truncate text-sm font-semibold leading-none text-foreground">
              {t("common.back")}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t("library.backToLibrary")}
            </p>
          </div>
        </button>

        <div className="px-4 pt-4">
          <p className="mb-1 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/60">
            Folder
          </p>
          <div className="flex items-center gap-2">
            <Folder className="h-4 w-4 shrink-0 text-primary" />
            <p className="flex-1 truncate text-sm font-semibold text-foreground">
              {decodedName}
            </p>
            <button
              className="shrink-0 rounded p-1 hover:bg-accent"
              onClick={() => {
                setNewFolderName(decodedName);
                setRenameError("");
                setShowRenameDialog(true);
              }}
            >
              <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
            </button>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {folderGames.length + uninstalledGames.length} {t("library.gamesInFolder")}
          </p>
        </div>

        <div className="flex-1" />

        <div className="px-4 pb-4">
          <button
            className="text-destructive/80 hover:bg-destructive/10 hover:text-destructive flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors"
            onClick={() => setShowDeleteDialog(true)}
          >
            <Folder className="h-4 w-4" />
            {t("library.deleteFolder")}
          </button>
        </div>
      </aside>

      {/* ── Main content ── */}
      <div className="flex flex-1 flex-col overflow-hidden">
        {/* Rename Folder Dialog — renders as portal, position in tree doesn't matter */}
        <AlertDialog open={showRenameDialog} onOpenChange={setShowRenameDialog}>
          <AlertDialogContent className="border-border bg-background">
            <AlertDialogHeader>
              <AlertDialogTitle>{t("library.renameFolderTitle")}</AlertDialogTitle>
              <AlertDialogDescription className="text-muted-foreground">
                {t("library.renameFolderDesc")}
              </AlertDialogDescription>
            </AlertDialogHeader>

            <div className="py-4">
              <Input
                value={newFolderName}
                onChange={e => {
                  setNewFolderName(e.target.value);
                  setRenameError("");
                }}
                placeholder={t("library.folderNamePlaceholder")}
                className="text-foreground"
                autoFocus
              />
              {renameError && (
                <p className="text-secondary-foreground mt-2 text-sm">{renameError}</p>
              )}
            </div>

            <AlertDialogFooter>
              <AlertDialogCancel className="text-foreground">
                {t("common.cancel")}
              </AlertDialogCancel>
              <AlertDialogAction
                className="bg-primary text-secondary"
                onClick={e => {
                  e.preventDefault();

                  // Validate input
                  if (!newFolderName.trim()) {
                    setRenameError(t("library.folderNameRequired"));
                    return;
                  }

                  const oldFolderName = decodeURIComponent(folderName);

                  // Check if a folder with this name already exists
                  const folders = loadFolders();
                  const folderExists = folders.some(
                    folder =>
                      folder.game === newFolderName && folder.game !== oldFolderName
                  );

                  if (folderExists) {
                    setRenameError(t("library.thisIsNamedThat"));
                    return;
                  }

                  try {
                    // Update folder name
                    updateFolderName(oldFolderName, newFolderName);

                    // Navigate to the new folder URL
                    navigate(
                      `/folderview/${encodeURIComponent(newFolderName)}${location.search}`
                    );

                    // Close dialog
                    setShowRenameDialog(false);
                  } catch (error) {
                    setRenameError(error.message || t("library.folderRenameError"));
                  }
                }}
              >
                {t("common.save")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* Delete Folder Confirmation Dialog */}
        <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
          <AlertDialogContent
            className="border-border bg-background"
            onClick={e => e.stopPropagation()}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>{t("library.confirmRemoveFolderTitle")}</AlertDialogTitle>
              <AlertDialogDescription className="text-muted-foreground">
                {t("library.confirmRemoveFolderDesc")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel
                className="text-foreground"
                onClick={e => {
                  e.stopPropagation();
                  setShowDeleteDialog(false);
                }}
              >
                {t("common.cancel")}
              </AlertDialogCancel>
              <AlertDialogAction
                className="bg-primary text-secondary"
                onClick={e => {
                  e.stopPropagation();
                  handleDeleteFolder();
                  setShowDeleteDialog(false);
                }}
              >
                {t("common.remove")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <div className="flex-1 overflow-y-auto px-6 py-5">
          {(() => {
            const isFavorite = game => favorites.includes(game.game || game.name);
            const gamesToShow =
              folderGames.length + uninstalledGames.length > 0
                ? [...folderGames, ...uninstalledGames].sort(
                    (a, b) => isFavorite(b) - isFavorite(a)
                  )
                : lastFolderGamesRef.current;

            if (gamesToShow.length === 0 && !isLoading) {
              return (
                <div className="mt-16 flex flex-col items-center justify-center text-center">
                  <Folder className="mb-4 h-16 w-16 text-primary" />
                  <h2 className="mb-2 text-2xl font-bold">
                    {t("library.emptyFolderTitle")}
                  </h2>
                  <p className="mb-4 text-muted-foreground">
                    {t("library.emptyFolderDescription")}
                  </p>
                </div>
              );
            }

            return (
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                {gamesToShow.map(game => (
                  <GameCard
                    key={game._storeKey || libraryInstallKey(game)}
                    game={game}
                    favorites={favorites}
                    hasUpdate={
                      !!(
                        !isUninstalledEntry(game) &&
                        game.gameID &&
                        gameUpdates[game.gameID]
                      )
                    }
                    onPlay={handlePlayGame}
                    onRemove={handleRemoveFromFolder}
                    onToggleFavorite={toggleFavorite}
                    t={t}
                  />
                ))}
              </div>
            );
          })()}
        </div>
      </div>
    </div>
  );
};

export default FolderView;
