import { useState, useEffect, memo, useCallback, useRef, useMemo } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { AspectRatio } from "@/components/ui/aspect-ratio";
import RecentGameCard from "@/components/RecentGameCard";
import GameContextMenu from "@/components/GameContextMenu";
import SteamNotRunningDialog from "@/components/SteamNotRunningDialog";
import { useLanguage } from "@/context/LanguageContext";
import { useSettings } from "@/context/SettingsContext";
import { filterMatureGames } from "@/lib/matureContent";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import {
  Flame,
  Globe,
  ChevronLeft,
  ChevronRight,
  Zap,
  Play,
  Sparkles,
  TrendingUp,
  Gamepad2,
  RefreshCw,
  ArrowRight,
  Gift,
  ExternalLink,
  HandCoins,
  BanknoteIcon,
  Search,
  Library,
  Download,
  MessageSquare,
  HelpCircle,
  Share2,
} from "lucide-react";
import { useImageLoader } from "@/hooks/useImageLoader";
import gameService from "@/services/games/gameService";
import imageCacheService from "@/services/images/imageCacheService";
import { holdLoad, releaseWhenDecoded } from "@/lib/loadGate";
import { orderedSources } from "@/lib/combinedSources";
import steamGridImageService from "@/services/images/steamGridImageService";
import recentGamesService from "@/services/library/recentGamesService";
import { pullCloudGameDataBeforeLaunch } from "@/services/cloud/gameLaunchCloudSync";
import { toast } from "sonner";
import { cn, imageDataUrlFromBase64, sanitizeText } from "@/lib/utils";
import { blockGamePageNavigation } from "@/lib/gamePageAccess";

// Module-level caches that persist during runtime
let gamesCache = null;
let carouselGamesCache = null;
// Identifier for the active source the cache was built against. Used to
// invalidate the cache on mount when the user toggled custom/official mode
// (or switched custom source) while Home was unmounted.
let gamesCacheSourceKey = null;
let gamesCacheRevision = -1;
// Everything else Home derives, so returning to Home paints the finished page
// on the first frame instead of a skeleton that fills in mid-transition.
let installedGamesCache = null;
let recentGamesCache = null;
let sectionsCache = null; // { source: apiGames array, sections }
const recentCardImageCache = new Map(); // game name -> image data URL

const hasWarmCache = () => !!(gamesCache && carouselGamesCache);
// Rebuilt from the live image caches rather than remembered: the cached blob
// URLs get revoked when imageCacheService evicts them.
const cachedCarouselImages = () => {
  const images = {};
  for (const game of carouselGamesCache || []) {
    const key = carouselCoverKey(game);
    if (!key) continue;
    const url = game?.imgID
      ? imageCacheService.memoryCache.get(game.imgID)?.url
      : game?.game &&
        steamGridImageService.pickUrl(steamGridImageService.peek(game.game), "hero");
    if (url) images[key] = url;
  }
  return images;
};
const cachedSections = () =>
  sectionsCache && sectionsCache.source === gamesCache ? sectionsCache.sections : null;

const computeSourceKey = settings => {
  if (!settings) return "none";
  const customMode = !!settings.customSourcesMode;
  if (customMode && settings.combineSources) {
    const keys = orderedSources(settings).map(entry => entry.key);
    return `combined:${settings.localIndex || "default"}:${keys.join("|")}`;
  }
  if (customMode) {
    const list = settings.activeCustomList;
    if (list?.id) return `list:${list.id}`;
    const src = settings.customSource;
    if (src?.url) return `custom:${src.url}`;
    return "custom:none";
  }
  return `official:${settings.localIndex || "default"}`;
};

// Unified key for the carousel image map: prefer imgID (official index),
// fall back to a title-based key for custom sources that have no imgID.
const carouselCoverKey = g => (g?.imgID ? g.imgID : g?.game ? `sgdb:${g.game}` : null);

// Stable gradient fallback for games without a cover image (custom sources).
// Deterministic per-title so the same game always gets the same tint.
const FALLBACK_GRADIENTS = [
  "from-purple-600 via-pink-600 to-rose-600",
  "from-blue-600 via-indigo-600 to-purple-600",
  "from-emerald-600 via-teal-600 to-cyan-600",
  "from-amber-600 via-orange-600 to-red-600",
  "from-fuchsia-600 via-purple-600 to-indigo-600",
  "from-sky-600 via-blue-600 to-indigo-600",
  "from-rose-600 via-pink-600 to-fuchsia-600",
  "from-lime-600 via-emerald-600 to-teal-600",
];
const hashGradient = (key = "") => {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
  return FALLBACK_GRADIENTS[Math.abs(h) % FALLBACK_GRADIENTS.length];
};
const GameCoverFallback = memo(({ game, size = "md" }) => {
  const title = sanitizeText(game?.game || game?.name || "");
  const gradient = hashGradient(title);
  const iconSize = size === "xs" ? "h-5 w-5" : size === "sm" ? "h-7 w-7" : "h-10 w-10";
  return (
    <div
      className={`flex h-full w-full items-center justify-center bg-gradient-to-br ${gradient} relative overflow-hidden`}
    >
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_right,rgba(255,255,255,0.2),transparent_60%)]" />
      <Gamepad2 className={`${iconSize} text-white/70 drop-shadow-lg`} />
    </div>
  );
});
GameCoverFallback.displayName = "GameCoverFallback";

// Compact Game Card for horizontal scrolling sections
const CompactGameCard = memo(({ game, onClick, onContextMenu }) => {
  const cardRef = useRef(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setIsVisible(true);
      },
      { rootMargin: "200px", threshold: 0.1 }
    );
    if (cardRef.current) observer.observe(cardRef.current);
    return () => observer.disconnect();
  }, []);

  const { cachedImage: imageUrl, loading } = useImageLoader(game?.imgID, {
    quality: isVisible ? "high" : "low",
    priority: isVisible ? "high" : "low",
    enabled: !!game?.imgID || (!game?.imgID && !!game?.game),
    fallbackGameName: !game?.imgID ? game?.game : null,
    fallbackSlot: "card",
  });

  const resolved = !loading;

  return (
    <div
      ref={cardRef}
      className="group relative flex-shrink-0 cursor-pointer"
      style={{ width: "280px" }}
      onClick={onClick}
      onContextMenu={e => {
        e.preventDefault();
        e.stopPropagation();
        onContextMenu?.(e, game);
      }}
    >
      <div className="relative overflow-hidden rounded-xl bg-card shadow transition-all duration-300 hover:shadow-xl hover:shadow-primary/5">
        <AspectRatio ratio={16 / 9}>
          {imageUrl ? (
            <img
              src={imageUrl}
              alt={game.game}
              className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-110"
            />
          ) : !resolved ? (
            <Skeleton className="h-full w-full" />
          ) : (
            <GameCoverFallback game={game} />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent opacity-70 transition-opacity duration-300 group-hover:opacity-100" />
        </AspectRatio>

        <div className="absolute bottom-0 left-0 right-0 p-3">
          <div className="mb-1 flex items-center gap-1.5">
            {game.online && (
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary/80">
                <Globe className="h-3 w-3 text-white" />
              </span>
            )}
            {game.dlc && (
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-amber-500/80">
                <Gift className="h-3 w-3 text-white" />
              </span>
            )}
          </div>
          <h3 className="line-clamp-1 text-sm font-semibold text-white">
            {sanitizeText(game.game)}
          </h3>
        </div>

        <div className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity duration-300 group-hover:opacity-100"></div>
      </div>
    </div>
  );
});

// Mini Game Card for category grids
const MiniGameCard = memo(({ game, onClick, onContextMenu }) => {
  const cardRef = useRef(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setIsVisible(true);
      },
      { rootMargin: "200px", threshold: 0.1 }
    );
    if (cardRef.current) observer.observe(cardRef.current);
    return () => observer.disconnect();
  }, []);

  const { cachedImage: imageUrl, loading } = useImageLoader(game?.imgID, {
    quality: isVisible ? "high" : "low",
    priority: isVisible ? "high" : "low",
    enabled: !!game?.imgID || (!game?.imgID && !!game?.game),
    fallbackGameName: !game?.imgID ? game?.game : null,
    fallbackSlot: "card",
  });

  const resolved = !loading;

  return (
    <div
      ref={cardRef}
      className="group/mini relative cursor-pointer overflow-hidden rounded-lg"
      onClick={onClick}
      onContextMenu={e => {
        e.preventDefault();
        e.stopPropagation();
        onContextMenu?.(e, game);
      }}
    >
      <AspectRatio ratio={16 / 9}>
        {imageUrl ? (
          <img
            src={imageUrl}
            alt={game.game}
            className="h-full w-full object-cover transition-transform duration-300 group-hover/mini:scale-110"
          />
        ) : !resolved ? (
          <Skeleton className="h-full w-full" />
        ) : (
          <GameCoverFallback game={game} size="sm" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black/70 to-transparent opacity-60 transition-opacity group-hover/mini:opacity-100" />
      </AspectRatio>
      <div className="absolute bottom-0 left-0 right-0 p-2">
        <p className="line-clamp-1 text-xs font-medium text-white">
          {sanitizeText(game.game)}
        </p>
      </div>
      <div className="absolute inset-0 flex items-center justify-center bg-primary/20 opacity-0 transition-opacity group-hover/mini:opacity-100">
        <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-white">
          <ArrowRight className="h-3 w-3" />
        </div>
      </div>
    </div>
  );
});

// Mini Recent Card for hero sidebar - compact version
const MiniRecentCard = memo(({ game, onPlay }) => {
  const [imageData, setImageData] = useState(
    () => recentCardImageCache.get(game.game || game.name) || null
  );
  const [, setTick] = useState(0);
  const sanitizedGameName = sanitizeText(game.game || game.name);
  const imageLoadedRef = useRef(recentCardImageCache.has(game.game || game.name));
  const { cachedImage: fallbackImage, loading: fallbackLoading } = useImageLoader(
    game.imgID,
    {
      quality: "high",
      priority: "high",
      enabled:
        (!game.isCustom && !!game.imgID) || (!game.imgID && !!(game.game || game.name)),
      fallbackGameName: game.imgID ? null : game.game || game.name,
      fallbackSlot: "card",
    }
  );
  const displayImage = imageData || fallbackImage;

  useEffect(() => {
    let isMounted = true;
    const gameId = game.game || game.name;

    const loadImage = async () => {
      const releaseLoad = holdLoad();
      // No localStorage caching - data URLs blow out the per-origin localStorage
      // quota; IPC reads from disk are fast and React state holds the result.
      try {
        const imageBase64 = await window.electron.getGameImage(gameId, "grid");
        if (imageBase64 && isMounted) {
          const dataUrl = imageDataUrlFromBase64(imageBase64);
          recentCardImageCache.set(gameId, dataUrl);
          imageLoadedRef.current = true;
          setImageData(dataUrl);
          releaseWhenDecoded(releaseLoad, dataUrl);
          return;
        }
      } catch (error) {}
      releaseLoad();
    };

    if (!imageLoadedRef.current) {
      loadImage();
    }

    // The cover/assets may not be downloaded to disk yet when this card first
    // mounts (e.g. right after launching the game from Big Picture mode, where
    // asset downloads happen in the background). Reload once they finish.
    const handleCoverUpdate = event => {
      const { gameName, dataUrl } = event.detail || {};
      if (gameName === gameId && dataUrl && isMounted) {
        recentCardImageCache.set(gameId, dataUrl);
        imageLoadedRef.current = true;
        setImageData(dataUrl);
      }
    };
    window.addEventListener("game-cover-updated", handleCoverUpdate);

    const unsubscribeAssetsUpdated = window.electron.onGameAssetsUpdated(
      ({ game: updatedGame, success }) => {
        if (updatedGame === gameId && success && isMounted) {
          loadImage();
        }
      }
    );

    return () => {
      isMounted = false;
      window.removeEventListener("game-cover-updated", handleCoverUpdate);
      unsubscribeAssetsUpdated();
    };
  }, [game.game, game.name]);

  // Update time display every minute
  useEffect(() => {
    const interval = setInterval(() => {
      setTick(t => t + 1);
    }, 60000); // Update every minute
    return () => clearInterval(interval);
  }, []);

  const getTimeSinceLastPlayed = () => {
    const lastPlayed = new Date(game.lastPlayed);
    const now = new Date();
    const diffInMinutes = Math.floor((now - lastPlayed) / (1000 * 60));
    if (diffInMinutes < 1) return "Just now";
    if (diffInMinutes < 60) return `${diffInMinutes}m ago`;
    const diffInHours = Math.floor(diffInMinutes / 60);
    if (diffInHours < 24) return `${diffInHours}h ago`;
    const diffInDays = Math.floor(diffInHours / 24);
    return diffInDays === 1 ? "Yesterday" : `${diffInDays}d ago`;
  };

  return (
    <div
      className="group relative min-h-0 flex-1 cursor-pointer overflow-hidden rounded-lg"
      onClick={() => onPlay(game)}
    >
      {displayImage ? (
        <img
          src={displayImage}
          alt={sanitizedGameName}
          className="absolute inset-0 h-full w-full object-cover transition-transform duration-300 group-hover:scale-110"
        />
      ) : fallbackLoading ? (
        <Skeleton className="absolute inset-0 h-full w-full" />
      ) : (
        <div className="absolute inset-0">
          <GameCoverFallback game={game} size="xs" />
        </div>
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent opacity-70 transition-opacity group-hover:opacity-100" />
      <div className="absolute bottom-0 left-0 right-0 p-2">
        <div className="flex items-center justify-between">
          <div className="min-w-0 flex-1">
            <h3 className="text-md line-clamp-1 font-semibold text-white">
              {sanitizedGameName}
            </h3>
            <p className="text-[12px] text-white/70">{getTimeSinceLastPlayed()}</p>
          </div>
          <div className="ml-2 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/20 text-white opacity-0 transition-all group-hover:scale-110 group-hover:bg-primary group-hover:opacity-100">
            <Play className="h-2.5 w-2.5" />
          </div>
        </div>
      </div>
    </div>
  );
});

// Horizontal Scroll Section Component with lazy loading
const INITIAL_LOAD_COUNT = 12;
const LOAD_MORE_COUNT = 12;

const HorizontalSection = ({
  title,
  icon: Icon,
  games,
  onGameClick,
  onContextMenu,
  accentColor = "primary",
}) => {
  const scrollRef = useRef(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(true);
  const [loadedCount, setLoadedCount] = useState(INITIAL_LOAD_COUNT);

  // Reset loaded count when games change
  useEffect(() => {
    setLoadedCount(INITIAL_LOAD_COUNT);
  }, [games]);

  const visibleGames = games?.slice(0, loadedCount) || [];
  const hasMoreGames = games?.length > loadedCount;

  const checkScroll = useCallback(() => {
    if (scrollRef.current) {
      const { scrollLeft, scrollWidth, clientWidth } = scrollRef.current;
      setCanScrollLeft(scrollLeft > 0);
      // Can scroll right if there's more content OR more games to load
      setCanScrollRight(scrollLeft < scrollWidth - clientWidth - 10 || hasMoreGames);
    }
  }, [hasMoreGames]);

  const loadMore = useCallback(() => {
    if (hasMoreGames) {
      setLoadedCount(prev => Math.min(prev + LOAD_MORE_COUNT, games.length));
    }
  }, [hasMoreGames, games?.length]);

  const scroll = useCallback(
    direction => {
      if (scrollRef.current) {
        const { scrollLeft, scrollWidth, clientWidth } = scrollRef.current;
        const scrollAmount = 600;

        if (direction === "right") {
          // Check if we're near the end and need to load more
          const isNearEnd = scrollLeft + clientWidth >= scrollWidth - 100;
          if (isNearEnd && hasMoreGames) {
            loadMore();
          }
          scrollRef.current.scrollBy({
            left: scrollAmount,
            behavior: "smooth",
          });
        } else {
          scrollRef.current.scrollBy({
            left: -scrollAmount,
            behavior: "smooth",
          });
        }
      }
    },
    [hasMoreGames, loadMore]
  );

  useEffect(() => {
    checkScroll();
    const ref = scrollRef.current;
    if (ref) {
      ref.addEventListener("scroll", checkScroll);
      return () => ref.removeEventListener("scroll", checkScroll);
    }
  }, [visibleGames, checkScroll]);

  if (!games?.length) return null;

  return (
    <div className="relative">
      {/* Header */}
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div
            className={cn(
              "mb-2 flex h-9 w-9 items-center justify-center rounded-lg",
              `bg-${accentColor}/10`
            )}
            style={{ backgroundColor: `rgb(var(--color-${accentColor}) / 0.1)` }}
          >
            <Icon className="h-4 w-4 text-primary" />
          </div>
          <h2 className="text-lg font-bold text-foreground">{title}</h2>
          <span className="mb-2 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
            {visibleGames.length}
            {hasMoreGames ? "+" : ""}
          </span>
        </div>

        <div className="flex gap-1">
          <Button
            variant="ghost"
            size="icon"
            className={cn(
              "h-8 w-8 rounded-full",
              !canScrollLeft && "cursor-not-allowed opacity-30"
            )}
            onClick={() => scroll("left")}
            disabled={!canScrollLeft}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className={cn(
              "h-8 w-8 rounded-full",
              !canScrollRight && "cursor-not-allowed opacity-30"
            )}
            onClick={() => scroll("right")}
            disabled={!canScrollRight}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Scrollable Content */}
      <div
        ref={scrollRef}
        className="scrollbar-hide flex gap-4 overflow-x-auto pb-2"
        style={{ scrollbarWidth: "none", msOverflowStyle: "none" }}
      >
        {visibleGames.map(game => (
          <CompactGameCard
            key={game.game}
            game={game}
            onClick={() => onGameClick(game)}
            onContextMenu={onContextMenu}
          />
        ))}
      </div>
    </div>
  );
};

const Home = memo(() => {
  const navigate = useNavigate();
  const [allApiGames, setApiGames] = useState(() => gamesCache || []);
  const [installedGames, setInstalledGames] = useState(() => installedGamesCache || []);
  const [loading, setLoading] = useState(() => !hasWarmCache());
  const [allCarouselGames, setCarouselGames] = useState(() => carouselGamesCache || []);
  const [topGames, setTopGames] = useState(() => cachedSections()?.topGames || []);
  const [recentlyUpdatedGames, setRecentlyUpdatedGames] = useState(
    () => cachedSections()?.recentlyUpdatedGames || []
  );
  const [onlineGames, setOnlineGames] = useState(
    () => cachedSections()?.onlineGames || []
  );
  const [actionGames, setActionGames] = useState(
    () => cachedSections()?.actionGames || []
  );
  const [popularCategories, setPopularCategories] = useState(
    () => cachedSections()?.popularCategories || {}
  );
  const { t } = useLanguage();
  const { settings } = useSettings();
  // Mature games stay out of Home unless the setting allows them
  const showMature = Boolean(settings?.seeInappropriateContent);
  const apiGames = useMemo(
    () => filterMatureGames(allApiGames, showMature),
    [allApiGames, showMature]
  );
  const carouselGames = useMemo(
    () => filterMatureGames(allCarouselGames, showMature),
    [allCarouselGames, showMature]
  );
  const [currentSlide, setCurrentSlide] = useState(0);
  const [autoPlay, setAutoPlay] = useState(true);
  const [searchParams, setSearchParams] = useSearchParams();
  const [carouselImages, setCarouselImages] = useState(cachedCarouselImages);
  const [imageRefreshKey, setImageRefreshKey] = useState(0);
  const [recentGames, setRecentGames] = useState(() => recentGamesCache || []);

  const [touchStart, setTouchStart] = useState(0);
  const [touchEnd, setTouchEnd] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [dragStart, setDragStart] = useState(0);
  const [dragOffset, setDragOffset] = useState(0);
  const [featuredGame, setFeaturedGame] = useState(null);
  const [showQuickAccessDialog, setShowQuickAccessDialog] = useState(false);
  const [quickAccessPage, setQuickAccessPage] = useState(() => {
    return localStorage.getItem("homeQuickAccessPage") || "library";
  });
  const longPressTimer = useRef(null);
  const [isLongPressing, setIsLongPressing] = useState(false);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [contextMenuPosition, setContextMenuPosition] = useState({ x: 0, y: 0 });
  const [contextMenuGame, setContextMenuGame] = useState(null);
  const [playLaterGames, setPlayLaterGames] = useState([]);
  const [showSteamNotRunningWarning, setShowSteamNotRunningWarning] = useState(false);

  // Load Play Later games
  useEffect(() => {
    const loadPlayLaterGames = () => {
      const savedGames = JSON.parse(localStorage.getItem("play-later-games") || "[]");
      setPlayLaterGames(savedGames);
    };
    loadPlayLaterGames();
    window.addEventListener("play-later-updated", loadPlayLaterGames);
    return () => window.removeEventListener("play-later-updated", loadPlayLaterGames);
  }, []);

  const handleContextMenu = useCallback((e, game) => {
    e.preventDefault();
    e.stopPropagation();
    const x = e.clientX;
    const y = e.clientY;
    const menuWidth = 260;
    const menuHeight = 250;
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    let adjustedX = Math.min(x, viewportWidth - menuWidth);
    let adjustedY = y;
    if (y + menuHeight > viewportHeight) {
      adjustedY = Math.max(0, y - menuHeight);
    }
    adjustedY = Math.max(0, Math.min(adjustedY, viewportHeight - menuHeight));
    setContextMenuPosition({ x: adjustedX, y: adjustedY });
    setContextMenuGame(game);
    setContextMenuOpen(true);
  }, []);

  const handleDownloadFromContext = useCallback(
    game => {
      if (blockGamePageNavigation(settings, t)) return;
      navigate("/download", {
        state: { gameData: game },
      });
    },
    [navigate, settings, t]
  );

  const handleStartDownload = useCallback(
    game => {
      if (blockGamePageNavigation(settings, t)) return;
      navigate("/download", {
        state: {
          gameData: game,
          autoStart: true,
        },
      });
    },
    [navigate, settings, t]
  );

  const handleReadMore = useCallback(
    game => {
      if (blockGamePageNavigation(settings, t)) return;
      navigate("/download", {
        state: { gameData: game },
      });
    },
    [navigate, settings, t]
  );

  const handlePlayLaterFromContext = useCallback(game => {
    const playLaterList = JSON.parse(localStorage.getItem("play-later-games") || "[]");
    const isInList = playLaterList.some(g => g.game === game.game);

    if (isInList) {
      const updatedList = playLaterList.filter(g => g.game !== game.game);
      localStorage.setItem("play-later-games", JSON.stringify(updatedList));
      localStorage.removeItem(`play-later-image-${game.game}`);
    } else {
      const gameToSave = {
        game: game.game,
        gameID: game.gameID,
        imgID: game.imgID,
        version: game.version,
        size: game.size,
        category: game.category,
        dlc: game.dlc,
        online: game.online,
        download_links: game.download_links,
        desc: game.desc,
        addedAt: Date.now(),
      };
      playLaterList.push(gameToSave);
      localStorage.setItem("play-later-games", JSON.stringify(playLaterList));
    }
    window.dispatchEvent(new CustomEvent("play-later-updated"));
  }, []);

  useEffect(() => {
    const loadGames = async (forceRefresh = false) => {
      // Hold the startup splash until the games are in (no-op after boot)
      const releaseLoad = holdLoad();
      try {
        // With a warm cache the page is already painted; only show the
        // skeleton when there's genuinely nothing to show yet.
        if (forceRefresh || !hasWarmCache()) setLoading(true);

        // Invalidate the module-level cache if the active source changed
        // while Home was unmounted (e.g. user toggled custom mode on
        // LocalRefresh then came back).
        try {
          const currentSettings = await window.electron.getSettings();
          const currentKey = computeSourceKey(currentSettings);
          if (
            gamesCacheRevision !== imageCacheService.getRevision() ||
            (gamesCacheSourceKey && gamesCacheSourceKey !== currentKey)
          ) {
            console.log(
              "[Home] Active source changed, invalidating cache",
              gamesCacheSourceKey,
              "->",
              currentKey
            );
            gamesCache = null;
            carouselGamesCache = null;
            gameService.clearMemoryCache();
            forceRefresh = true;
            setLoading(true);
          }
          gamesCacheSourceKey = currentKey;
          gamesCacheRevision = imageCacheService.getRevision();
        } catch (e) {
          console.warn("[Home] Failed to check source key:", e);
        }

        // Use cache if available and not forcing refresh
        if (!forceRefresh && gamesCache && carouselGamesCache) {
          setApiGames(gamesCache);
          setCarouselGames(carouselGamesCache);

          // Still need to get installed games as they might have changed
          const installedGames = await window.electron.getGames();
          const customGames = await window.electron.getCustomGames();

          const actuallyInstalledGames = [
            ...(installedGames || []).map(game => ({
              ...game,
              isCustom: false,
            })),
            ...(customGames || []).map(game => ({
              ...game,
              isCustom: true,
            })),
          ];

          installedGamesCache = actuallyInstalledGames;
          setInstalledGames(actuallyInstalledGames);
          setLoading(false);
          return;
        }

        // Fetch fresh data if no cache or forcing refresh
        console.log(
          "[Home] Loading fresh game data",
          forceRefresh ? "(forced refresh)" : ""
        );
        const [gamesData, carouselGames] = await Promise.all([
          gameService.getAllGames(),
          gameService.getRandomTopGames(),
        ]);
        const games = gamesData.games || [];

        // Update caches
        gamesCache = games;
        carouselGamesCache = carouselGames;

        // Get actually installed games from electron
        const installedGames = await window.electron.getGames();
        const customGames = await window.electron.getCustomGames();

        // Combine installed and custom games
        const actuallyInstalledGames = [
          ...(installedGames || []).map(game => ({
            ...game,
            isCustom: false,
          })),
          ...(customGames || []).map(game => ({
            ...game,
            isCustom: true,
          })),
        ];

        installedGamesCache = actuallyInstalledGames;
        setApiGames(games);
        setInstalledGames(actuallyInstalledGames);
        setCarouselGames(carouselGames);
      } catch (error) {
        console.error("Error loading games:", error);
      } finally {
        setLoading(false);
        releaseLoad();
      }
    };

    loadGames();

    // Listen for index refresh events
    const handleIndexRefresh = event => {
      console.log("[Home] Index refreshed, reloading games", event.detail);
      // Clear module-level caches to force fresh data
      gamesCache = null;
      carouselGamesCache = null;
      // Clear gameService memory cache
      gameService.clearMemoryCache();
      // Clear cached carousel images so they re-fetch from the new index
      setCarouselImages({});
      setImageRefreshKey(k => k + 1);
      loadGames(true);
    };

    window.addEventListener("index-refreshed", handleIndexRefresh);
    return () => window.removeEventListener("index-refreshed", handleIndexRefresh);
  }, []);

  useEffect(() => {
    if (!autoPlay || settings?.reduceEffects || !carouselGames.length) return;
    const timer = setInterval(() => {
      setCurrentSlide(prev => (prev === carouselGames.length - 1 ? 0 : prev + 1));
    }, 5000);
    return () => clearInterval(timer);
  }, [autoPlay, settings?.reduceEffects, carouselGames.length]);

  // Load carousel images - current, next two (for side cards), and one ahead
  useEffect(() => {
    if (!carouselGames.length) return;

    let active = true;
    // The hero image is the first thing on screen, so loading waits for it
    const releaseLoad = holdLoad();
    const loadCarouselImages = async () => {
      const totalSlides = carouselGames.length;
      // Load current slide + next 3 slides (for the "Up Next" sidebar and preloading)
      const slidesToLoad = [
        currentSlide,
        (currentSlide + 1) % totalSlides,
        (currentSlide + 2) % totalSlides,
        (currentSlide + 3) % totalSlides,
      ];

      for (const slideIndex of slidesToLoad) {
        if (!active) return;
        const game = carouselGames[slideIndex];
        const key = carouselCoverKey(game);
        const isCurrent = slideIndex === currentSlide;
        if (!key || carouselImages[key]) {
          if (isCurrent) releaseLoad();
          continue;
        }

        try {
          let imageUrl = null;
          if (game?.imgID) {
            imageUrl = await imageCacheService.getImage(game.imgID);
          } else if (game?.game) {
            const assets = await steamGridImageService.getAssets(game.game);
            imageUrl = steamGridImageService.pickUrl(assets, "hero");
          }
          if (active && imageUrl) {
            setCarouselImages(prev => ({ ...prev, [key]: imageUrl }));
          }
          if (isCurrent) releaseWhenDecoded(releaseLoad, imageUrl);
        } catch (error) {
          console.error(`Error loading carousel image for ${game.game}:`, error);
          if (isCurrent) releaseLoad();
        }
      }
    };

    loadCarouselImages();
    return () => {
      active = false;
      releaseLoad();
    };
  }, [carouselGames, currentSlide, imageRefreshKey]);

  // Initial load - preload all carousel images for smooth transitions
  useEffect(() => {
    if (!carouselGames.length) return;

    let active = true;
    const preloadAllCarouselImages = async () => {
      for (const game of carouselGames) {
        if (!active) return;
        const key = carouselCoverKey(game);
        if (!key || carouselImages[key]) continue;

        try {
          let imageUrl = null;
          if (game?.imgID) {
            imageUrl = await imageCacheService.getImage(game.imgID);
          } else if (game?.game) {
            const assets = await steamGridImageService.getAssets(game.game);
            imageUrl = steamGridImageService.pickUrl(assets, "hero");
          }
          if (active && imageUrl) {
            setCarouselImages(prev => ({ ...prev, [key]: imageUrl }));
          }
        } catch (error) {
          console.error(`Error preloading carousel image for ${game.game}:`, error);
        }
      }
    };

    // Delay preloading to not block initial render
    const timer = setTimeout(preloadAllCarouselImages, 1000);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [carouselGames, imageRefreshKey]);

  useEffect(() => {
    const updateRecentGames = async () => {
      const releaseLoad = holdLoad();
      try {
        const recent = await getRecentGames([...installedGames, ...apiGames]);
        recentGamesCache = recent;
        setRecentGames(recent);
      } finally {
        releaseLoad();
      }
    };
    // Only update when games actually change, not on every render
    if (installedGames.length > 0 || apiGames.length > 0) {
      updateRecentGames();
    }
  }, [installedGames.length, apiGames]);

  useEffect(() => {
    // Only recalculate sections when apiGames actually changes
    if (apiGames.length === 0) return;
    // Already restored from the cache for this exact list: recomputing would
    // hand every section new arrays and re-render the whole page on mount.
    if (sectionsCache?.source === apiGames) return;

    // Get game sections
    const {
      topGames: topSection,
      recentlyUpdatedGames: recentlyUpdatedSection,
      onlineGames: onlineSection,
      actionGames: actionSection,
      usedGames,
    } = getGameSections(apiGames);

    // Then get popular categories, passing the used games set
    const popularCats = getPopularCategories(apiGames, usedGames);

    sectionsCache = {
      source: apiGames,
      sections: {
        topGames: topSection,
        recentlyUpdatedGames: recentlyUpdatedSection,
        onlineGames: onlineSection,
        actionGames: actionSection,
        popularCategories: popularCats,
      },
    };

    setTopGames(topSection);
    setRecentlyUpdatedGames(recentlyUpdatedSection);
    setOnlineGames(onlineSection);
    setActionGames(actionSection);
    setPopularCategories(popularCats);
  }, [apiGames]);

  const getGameSections = games => {
    if (!Array.isArray(games))
      return {
        topGames: [],
        recentlyUpdatedGames: [],
        onlineGames: [],
        actionGames: [],
        usedGames: new Set(),
      };

    // Custom sources (Hydra Library) don't provide weight, category, or online
    // flags. Degrade the section layout so Home stays useful instead of empty.
    // Combined catalogs still have official games to build the full layout from
    const isCustomSource = games.length > 0 && games.every(g => g?.customSource);
    if (isCustomSource) {
      const usedGames = new Set();

      const recentlyUpdatedSection = games
        .filter(g => !!g?.latest_update)
        .sort((a, b) => new Date(b.latest_update) - new Date(a.latest_update))
        .slice(0, 100);
      recentlyUpdatedSection.forEach(g => usedGames.add(g.game));

      // "Top" for custom sources = newest entries we haven't shown yet
      const topSection = games.filter(g => !usedGames.has(g.game)).slice(0, 100);
      topSection.forEach(g => usedGames.add(g.game));

      return {
        topGames: topSection,
        recentlyUpdatedGames: recentlyUpdatedSection,
        onlineGames: [],
        actionGames: [],
        usedGames,
      };
    }

    // Create a shared Set to track used games across all sections
    const usedGames = new Set();

    // Get top games first (they get priority) - only top 100 by weight
    const topGamesSection = games
      .filter(game => parseInt(game.weight || 0) > 30)
      .sort((a, b) => parseInt(b.weight || 0) - parseInt(a.weight || 0))
      .slice(0, 100);

    // Mark top games as used
    topGamesSection.forEach(game => usedGames.add(game.game));

    // Get recently updated games, excluding already used games - limit to 100
    const recentlyUpdatedSection = games
      .filter(game => !!game.latest_update && !usedGames.has(game.game))
      .sort((a, b) => new Date(b.latest_update) - new Date(a.latest_update))
      .slice(0, 100);

    // Mark recently updated games as used
    recentlyUpdatedSection.forEach(game => usedGames.add(game.game));

    // Get online games, excluding already used games - limit to 100
    const onlineGamesSection = games
      .filter(game => game.online && !usedGames.has(game.game))
      .sort((a, b) => parseInt(b.weight || 0) - parseInt(a.weight || 0))
      .slice(0, 100);

    // Mark online games as used
    onlineGamesSection.forEach(game => usedGames.add(game.game));

    // Get action games, excluding already used games - limit to 100
    const actionGamesSection = games
      .filter(
        game =>
          Array.isArray(game.category) &&
          game.category.some(cat =>
            ["Action", "Adventure", "Fighting", "Shooter"].includes(cat)
          ) &&
          !usedGames.has(game.game)
      )
      .sort((a, b) => parseInt(b.weight || 0) - parseInt(a.weight || 0))
      .slice(0, 100);

    // Mark action games as used
    actionGamesSection.forEach(game => usedGames.add(game.game));

    return {
      topGames: topGamesSection,
      recentlyUpdatedGames: recentlyUpdatedSection,
      onlineGames: onlineGamesSection,
      actionGames: actionGamesSection,
      usedGames, // Return the set of used games for use in getPopularCategories
    };
  };

  const getPopularCategories = (games, usedGames = new Set()) => {
    if (!Array.isArray(games)) return {};

    const categories = {};

    // Helper function to get unique games for a category
    const getUniqueGamesForCategory = (category, count = 4) => {
      return games
        .filter(
          game =>
            game.category?.includes(category) &&
            !usedGames.has(game.game) &&
            parseInt(game.weight || 0) > 20
        )
        .sort((a, b) => parseInt(b.weight || 0) - parseInt(a.weight || 0))
        .slice(0, count)
        .map(game => {
          usedGames.add(game.game);
          return game;
        });
    };

    // Get games for each category
    const popularCategories = [
      "Action",
      "Adventure",
      "Survival",
      "Simulation",
      "Strategy",
      "Sports",
    ];

    popularCategories.forEach(category => {
      const categoryGames = getUniqueGamesForCategory(category);
      if (categoryGames.length >= 2) {
        categories[category] = categoryGames;
      }
    });

    return categories;
  };

  const getRecentGames = async games => {
    const recentlyPlayed = recentGamesService.getRecentGames();

    try {
      // Get actually installed games from electron
      const installedGames = await window.electron.getGames();
      const customGames = await window.electron.getCustomGames();

      // Combine installed and custom games
      const actuallyInstalledGames = [
        ...(installedGames || []).map(game => ({
          ...game,
          isCustom: false,
        })),
        ...(customGames || []).map(game => ({
          name: game.game,
          game: game.game,
          version: game.version,
          online: game.online,
          dlc: game.dlc,
          executable: game.executable,
          isCustom: true,
        })),
      ];

      // Filter out games that are no longer installed and merge with full game details
      return recentlyPlayed
        .filter(recentGame =>
          actuallyInstalledGames.some(g => g.game === recentGame.game)
        )
        .map(recentGame => {
          const gameDetails =
            games.find(g => g.game === recentGame.game) ||
            actuallyInstalledGames.find(g => g.game === recentGame.game);
          return {
            ...gameDetails,
            lastPlayed: recentGame.lastPlayed,
          };
        });
    } catch (error) {
      console.error("Error getting installed games:", error);
      return [];
    }
  };

  const handlePlayGame = async game => {
    try {
      const gameName = game.game || game.name;

      // Check if game is already running
      if (await window.electron.isGameRunning(gameName)) {
        toast.error(t("library.alreadyRunning", { game: gameName }));
        return;
      }

      // Check if Steam is running for onlinefix games
      if (game.online && (await window.electron.isOnWindows())) {
        const hideSteamWarning = localStorage.getItem("hideSteamWarning");
        if (!hideSteamWarning) {
          if (!(await window.electron.isSteamRunning())) {
            toast.error(t("library.steamNotRunning"));
            setShowSteamNotRunningWarning(true);
            return;
          }
        }
      }

      // Cloud-first pre-launch merge (silent / best-effort).
      await pullCloudGameDataBeforeLaunch(gameName);
      await window.electron.playGame(gameName, game.isCustom);

      // Get and cache the game image
      const imageBase64 = await window.electron.getGameImage(game.game || game.name);
      if (imageBase64) {
        await imageCacheService.getImage(game.imgID);
      }

      // Update recently played
      recentGamesService.addRecentGame({
        game: game.game || game.name,
        name: game.name,
        imgID: game.imgID,
        version: game.version,
        isCustom: game.isCustom,
        online: game.online,
        dlc: game.dlc,
      });
    } catch (error) {
      console.error("Error playing game:", error);
    }
  };

  const handlePrevSlide = useCallback(() => {
    setCurrentSlide(prev => (prev === 0 ? carouselGames.length - 1 : prev - 1));
    setAutoPlay(false);
  }, [carouselGames.length]);

  const handleNextSlide = useCallback(() => {
    setCurrentSlide(prev => (prev === carouselGames.length - 1 ? 0 : prev + 1));
    setAutoPlay(false);
  }, [carouselGames.length]);

  const handleCarouselGameClick = useCallback(
    game => {
      if (blockGamePageNavigation(settings, t)) return;
      const container = document.querySelector(".page-container");
      if (container) {
        container.classList.add("fade-out");
      }

      setTimeout(() => {
        navigate("/download", {
          state: {
            gameData: game,
          },
        });
      }, 300);
    },
    [navigate, settings, t]
  );

  const handleTouchStart = useCallback(e => {
    setTouchStart(e.touches[0].clientX);
    setTouchEnd(e.touches[0].clientX);
    setIsDragging(true);
    setDragStart(e.touches[0].clientX);
    setAutoPlay(false);
  }, []);

  const handleTouchMove = useCallback(
    e => {
      if (!isDragging) return;
      setTouchEnd(e.touches[0].clientX);
      const offset = e.touches[0].clientX - dragStart;
      setDragOffset(offset);
    },
    [isDragging, dragStart]
  );

  const handleTouchEnd = useCallback(() => {
    setIsDragging(false);
    const diff = touchStart - touchEnd;
    const threshold = window.innerWidth * 0.2; // 20% of screen width

    if (Math.abs(diff) > threshold) {
      if (diff > 0) {
        handleNextSlide();
      } else {
        handlePrevSlide();
      }
    }
    setDragOffset(0);
  }, [touchStart, touchEnd, handleNextSlide, handlePrevSlide]);

  const handleMouseDown = useCallback(e => {
    setIsDragging(true);
    setDragStart(e.clientX);
    setAutoPlay(false);
    e.preventDefault();
  }, []);

  const handleMouseMove = useCallback(
    e => {
      if (!isDragging) return;
      const offset = e.clientX - dragStart;
      setDragOffset(offset);
      e.preventDefault();
    },
    [isDragging, dragStart]
  );

  const handleMouseUp = useCallback(
    e => {
      if (!isDragging) return;
      setIsDragging(false);
      const diff = dragStart - e.clientX;
      const threshold = window.innerWidth * 0.2;

      if (Math.abs(diff) > threshold) {
        if (diff > 0) {
          handleNextSlide();
        } else {
          handlePrevSlide();
        }
      }
      setDragOffset(0);
      e.preventDefault();
    },
    [isDragging, dragStart, handleNextSlide, handlePrevSlide]
  );

  const handleMouseLeave = useCallback(
    e => {
      if (isDragging) {
        handleMouseUp(e);
      }
    },
    [isDragging, handleMouseUp]
  );

  // Loading State
  if (loading) {
    return (
      <div className="min-h-screen bg-background">
        <div className="px-6 py-6">
          {/* Hero Skeleton */}
          <div className="mb-8 grid gap-4 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <Skeleton className="aspect-[16/9] w-full rounded-2xl" />
            </div>
            <div className="hidden space-y-4 lg:block">
              <Skeleton className="aspect-video w-full rounded-xl" />
              <Skeleton className="aspect-video w-full rounded-xl" />
            </div>
          </div>

          {/* Horizontal Section Skeletons */}
          {[1, 2, 3].map(i => (
            <div key={i} className="mb-8">
              <div className="mb-4 flex items-center gap-3">
                <Skeleton className="h-9 w-9 rounded-lg" />
                <Skeleton className="h-5 w-32" />
              </div>
              <div className="flex gap-4">
                {Array(5)
                  .fill(0)
                  .map((_, j) => (
                    <Skeleton key={j} className="h-40 w-72 flex-shrink-0 rounded-xl" />
                  ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // Safely get current game
  const currentGame = carouselGames.length > 0 ? carouselGames[currentSlide] : null;

  // If no carousel games, show a simpler layout
  const hasCarousel = carouselGames.length > 0 && currentGame;

  return (
    <div className="min-h-screen bg-background">
      <GameContextMenu
        isOpen={contextMenuOpen}
        onClose={() => setContextMenuOpen(false)}
        position={contextMenuPosition}
        game={contextMenuGame}
        onDownload={handleDownloadFromContext}
        onStartDownload={handleStartDownload}
        onReadMore={handleReadMore}
        onPlayLater={handlePlayLaterFromContext}
        isPlayLater={
          contextMenuGame && playLaterGames.some(g => g.game === contextMenuGame.game)
        }
      />

      <SteamNotRunningDialog
        open={showSteamNotRunningWarning}
        onClose={() => setShowSteamNotRunningWarning(false)}
        t={t}
      />

      <div className="px-6 py-6">
        {/* Hero Section - Split Layout */}
        {hasCarousel && (
          <section className="mb-10">
            <div className="grid gap-4 lg:grid-cols-3">
              {/* Main Featured Game */}
              <div
                data-tour="home-featured"
                className="group relative lg:col-span-2"
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                onMouseUp={handleMouseUp}
                onMouseLeave={handleMouseLeave}
                onTouchStart={handleTouchStart}
                onTouchMove={handleTouchMove}
                onTouchEnd={handleTouchEnd}
              >
                <div
                  className="relative cursor-pointer overflow-hidden rounded-2xl"
                  onClick={() =>
                    !isDragging && currentGame && handleCarouselGameClick(currentGame)
                  }
                >
                  <AspectRatio ratio={16 / 9}>
                    {(() => {
                      const heroKey = carouselCoverKey(currentGame);
                      const heroUrl = heroKey ? carouselImages[heroKey] : null;
                      if (heroUrl) {
                        return (
                          <img
                            src={heroUrl}
                            alt={currentGame?.game}
                            className="h-full w-full object-cover transition-transform duration-700 group-hover:scale-105"
                            draggable="false"
                          />
                        );
                      }
                      // Still resolving (either imgID fetch or SteamGrid lookup)
                      if (
                        currentGame?.imgID ||
                        (currentGame?.game &&
                          !steamGridImageService.peek(currentGame.game))
                      ) {
                        return <Skeleton className="h-full w-full" />;
                      }
                      return <GameCoverFallback game={currentGame} />;
                    })()}
                  </AspectRatio>

                  {/* Overlays */}
                  <div className="absolute inset-0 bg-gradient-to-t from-black via-black/40 to-transparent" />
                  <div className="absolute inset-0 bg-gradient-to-r from-black/60 via-transparent to-transparent" />

                  {/* Content */}
                  <div className="absolute inset-0 flex flex-col justify-end p-6 lg:p-8">
                    <div className="max-w-xl space-y-4">
                      {/* Tags */}
                      <div className="flex flex-wrap gap-2">
                        {currentGame?.online && (
                          <Badge
                            variant="outline"
                            className="border-white/30 bg-white/10 text-white backdrop-blur-sm"
                          >
                            <Globe className="mr-1 h-3 w-3" />
                            Online
                          </Badge>
                        )}
                        {currentGame?.dlc && (
                          <Badge
                            variant="outline"
                            className="border-white/30 bg-white/10 text-white backdrop-blur-sm"
                          >
                            <Gift className="mr-1 h-3 w-3" />
                            All DLC
                          </Badge>
                        )}
                      </div>

                      {/* Title */}
                      <h1 className="text-3xl font-bold text-white lg:text-4xl xl:text-5xl">
                        {sanitizeText(currentGame?.game || "")}
                      </h1>

                      {/* Categories */}
                      <div className="flex flex-wrap gap-2">
                        {currentGame?.category?.slice(0, 4).map((cat, idx) => (
                          <span
                            key={cat + idx}
                            className="rounded-full bg-white/10 px-3 py-1 text-sm text-white/80 backdrop-blur-sm"
                          >
                            {cat}
                          </span>
                        ))}
                      </div>

                      {/* CTA */}
                      <Button
                        size="lg"
                        className="mt-2 gap-2 bg-primary text-white shadow-xl hover:bg-primary/60"
                        onClick={e => {
                          e.stopPropagation();
                          handleCarouselGameClick(currentGame);
                        }}
                      >
                        {t("home.viewGame") || "View Game"}
                      </Button>
                    </div>
                  </div>

                  {/* Slide Navigation */}
                  <div className="absolute bottom-6 right-6 flex items-center gap-2">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-10 w-10 rounded-full bg-white/10 text-white backdrop-blur-sm hover:bg-white/20"
                      onClick={e => {
                        e.stopPropagation();
                        handlePrevSlide();
                      }}
                    >
                      <ChevronLeft className="h-5 w-5" />
                    </Button>
                    <div className="flex gap-1.5 px-2">
                      {carouselGames.map((_, index) => (
                        <button
                          key={index}
                          className={cn(
                            "h-1.5 rounded-full transition-all",
                            index === currentSlide
                              ? "w-6 bg-primary"
                              : "w-1.5 bg-white/40 hover:bg-white/60"
                          )}
                          onClick={e => {
                            e.stopPropagation();
                            setCurrentSlide(index);
                            setAutoPlay(false);
                          }}
                        />
                      ))}
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-10 w-10 rounded-full bg-white/10 text-white backdrop-blur-sm hover:bg-white/20"
                      onClick={e => {
                        e.stopPropagation();
                        handleNextSlide();
                      }}
                    >
                      <ChevronRight className="h-5 w-5" />
                    </Button>
                  </div>
                </div>
              </div>

              {/* Side Cards - Recently Played */}
              <div
                data-tour="home-recent"
                className="hidden flex-col lg:flex"
                style={{ height: "calc(100% - 0px)" }}
              >
                <div className="mb-1 flex items-center gap-2 text-lg font-medium text-muted-foreground">
                  <Play className="h-3 w-3 text-primary" />
                  {t("home.recentGames")}
                </div>
                {recentGames.length > 0 ? (
                  <div className="flex flex-1 flex-col gap-1.5">
                    {recentGames.slice(0, 3).map((game, index) => (
                      <MiniRecentCard
                        key={`recent-hero-${game.game}-${index}`}
                        game={game}
                        onPlay={handlePlayGame}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-border/50 bg-card/50 p-3 text-center">
                    <Play className="mb-2 h-6 w-6 text-muted-foreground/40" />
                    <p className="text-xs font-medium text-muted-foreground">
                      {t("home.noRecentGames")}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground/70">
                      {t("home.noRecentGamesHint")}
                    </p>
                  </div>
                )}
              </div>
            </div>
          </section>
        )}

        {/* Search Bar with Quick Access Buttons */}
        {settings.homeSearch && (
          <section className="mt-10">
            <div className="flex items-center gap-4">
              {/* Left Divider */}
              <div className="hidden flex-1 lg:block">
                <div className="h-px bg-gradient-to-r from-transparent via-border to-border"></div>
              </div>

              {/* Search Bar Container */}
              <div className="mx-auto flex w-full items-center gap-3 lg:w-auto lg:flex-none">
                {/* Main Search Bar */}
                <div
                  onClick={() => {
                    navigate("/search");
                    setTimeout(() => {
                      const searchInput = document.querySelector(
                        'input[placeholder*="Search"]'
                      );
                      if (searchInput) {
                        searchInput.focus();
                        searchInput.click();
                      }
                    }, 150);
                  }}
                  data-tour="home-search"
                  className="group flex-1 cursor-text lg:w-[600px] lg:flex-none"
                >
                  <div className="relative flex items-center gap-3 rounded-2xl border-2 border-border/40 bg-gradient-to-br from-card/80 to-card/40 px-5 py-4 shadow-sm backdrop-blur-sm transition-all duration-300 hover:border-primary/40 hover:shadow-xl hover:shadow-primary/10">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 transition-all duration-300 group-hover:scale-110 group-hover:bg-primary/20">
                      <Search className="h-5 w-5 text-primary transition-all duration-300 group-hover:scale-110" />
                    </div>
                    <div className="flex-1">
                      <span className="text-base font-medium text-muted-foreground/80 transition-colors group-hover:text-foreground">
                        {t("home.searchPlaceholder")}
                      </span>
                      <p className="mt-0.5 text-xs text-muted-foreground/60">
                        {t("home.searchSubtitle")}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Quick Access Buttons */}
                <div data-tour="home-links" className="flex gap-2">
                  {/* Customizable Quick Access Button */}
                  <div
                    data-tour="home-quick-access"
                    className="group cursor-pointer"
                    onMouseDown={() => {
                      setIsLongPressing(false);
                      longPressTimer.current = setTimeout(() => {
                        setIsLongPressing(true);
                        setShowQuickAccessDialog(true);
                      }, 500);
                    }}
                    onMouseUp={() => {
                      if (longPressTimer.current) {
                        clearTimeout(longPressTimer.current);
                      }
                      if (!isLongPressing) {
                        navigate(`/${quickAccessPage}`);
                      }
                      setIsLongPressing(false);
                    }}
                    onMouseLeave={() => {
                      if (longPressTimer.current) {
                        clearTimeout(longPressTimer.current);
                      }
                      setIsLongPressing(false);
                    }}
                    onTouchStart={() => {
                      setIsLongPressing(false);
                      longPressTimer.current = setTimeout(() => {
                        setIsLongPressing(true);
                        setShowQuickAccessDialog(true);
                      }, 500);
                    }}
                    onTouchEnd={() => {
                      if (longPressTimer.current) {
                        clearTimeout(longPressTimer.current);
                      }
                      if (!isLongPressing) {
                        navigate(`/${quickAccessPage}`);
                      }
                      setIsLongPressing(false);
                    }}
                  >
                    <div className="flex h-20 w-20 flex-col items-center justify-center gap-1 rounded-xl border-2 border-border/40 bg-gradient-to-br from-card/80 to-card/40 shadow-sm backdrop-blur-sm transition-all duration-300 hover:border-primary/40 hover:shadow-xl hover:shadow-primary/10">
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 transition-all duration-300 group-hover:scale-110 group-hover:bg-primary/20">
                        {quickAccessPage === "library" && (
                          <Library className="h-4 w-4 text-primary" />
                        )}
                        {quickAccessPage === "downloads" && (
                          <Download className="h-4 w-4 text-primary" />
                        )}
                        {quickAccessPage === "bigpicture" && (
                          <Gamepad2 className="h-4 w-4 text-primary" />
                        )}
                        {quickAccessPage === "ascend" && (
                          <Sparkles className="h-4 w-4 text-primary" />
                        )}
                      </div>
                      <span className="text-[10px] font-medium text-muted-foreground">
                        {quickAccessPage === "library" && t("common.library")}
                        {quickAccessPage === "downloads" && t("common.downloads")}
                        {quickAccessPage === "bigpicture" && t("common.bigpicture")}
                        {quickAccessPage === "ascend" && t("common.ascend")}
                      </span>
                    </div>
                  </div>

                  {/* Discord Button */}
                  <div
                    className="group cursor-pointer"
                    onClick={() =>
                      window.electron.openURL("https://ascendara.app/discord")
                    }
                  >
                    <div className="flex h-20 w-20 flex-col items-center justify-center gap-1 rounded-xl border-2 border-border/40 bg-gradient-to-br from-card/80 to-card/40 shadow-sm backdrop-blur-sm transition-all duration-300 hover:border-primary/40 hover:shadow-xl hover:shadow-primary/10">
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 transition-all duration-300 group-hover:scale-110 group-hover:bg-primary/20">
                        <MessageSquare className="h-4 w-4 text-primary" />
                      </div>
                      <span className="text-[10px] font-medium text-muted-foreground">
                        {t("common.discord")}
                      </span>
                    </div>
                  </div>

                  <div
                    className="group cursor-pointer"
                    onClick={() => window.electron.openURL("https://ascendara.app/docs")}
                  >
                    <div className="flex h-20 w-20 flex-col items-center justify-center gap-1 rounded-xl border-2 border-border/40 bg-gradient-to-br from-card/80 to-card/40 shadow-sm backdrop-blur-sm transition-all duration-300 hover:border-primary/40 hover:shadow-xl hover:shadow-primary/10">
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 transition-all duration-300 group-hover:scale-110 group-hover:bg-primary/20">
                        <HelpCircle className="h-4 w-4 text-primary" />
                      </div>
                      <span className="text-[10px] font-medium text-muted-foreground">
                        {t("common.help")}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Right Divider */}
              <div className="hidden flex-1 lg:block">
                <div className="h-px bg-gradient-to-l from-transparent via-border to-border"></div>
              </div>
            </div>
          </section>
        )}

        {/* Quick Access Configuration Dialog */}
        {settings.homeSearch && (
          <AlertDialog
            open={showQuickAccessDialog}
            onOpenChange={setShowQuickAccessDialog}
          >
            <AlertDialogContent className="border-border">
              <AlertDialogHeader>
                <AlertDialogTitle className="text-2xl font-bold text-foreground">
                  {t("home.quickAccess.title") || "Quick Access Button"}
                </AlertDialogTitle>
                <AlertDialogDescription className="text-muted-foreground">
                  {t("home.quickAccess.description") ||
                    "Choose which page you want to quickly access from the home screen."}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <div className="mt-4">
                <RadioGroup
                  value={quickAccessPage}
                  onValueChange={value => {
                    setQuickAccessPage(value);
                    localStorage.setItem("homeQuickAccessPage", value);
                  }}
                  className="space-y-3"
                >
                  <div className="flex items-center space-x-3 rounded-lg border border-border p-3 transition-colors hover:bg-accent">
                    <RadioGroupItem value="library" id="library" />
                    <Label
                      htmlFor="library"
                      className="flex flex-1 cursor-pointer items-center gap-2"
                    >
                      <Library className="h-4 w-4 text-primary" />
                      <span>{t("common.library")}</span>
                    </Label>
                  </div>
                  <div className="flex items-center space-x-3 rounded-lg border border-border p-3 transition-colors hover:bg-accent">
                    <RadioGroupItem value="downloads" id="downloads" />
                    <Label
                      htmlFor="downloads"
                      className="flex flex-1 cursor-pointer items-center gap-2"
                    >
                      <Download className="h-4 w-4 text-primary" />
                      <span>{t("common.downloads")}</span>
                    </Label>
                  </div>
                  <div className="flex items-center space-x-3 rounded-lg border border-border p-3 transition-colors hover:bg-accent">
                    <RadioGroupItem value="bigpicture" id="bigpicture" />
                    <Label
                      htmlFor="bigpicture"
                      className="flex flex-1 cursor-pointer items-center gap-2"
                    >
                      <Gamepad2 className="h-4 w-4 text-primary" />
                      <span>{t("common.bigpicture")}</span>
                    </Label>
                  </div>
                  <div className="flex items-center space-x-3 rounded-lg border border-border p-3 transition-colors hover:bg-accent">
                    <RadioGroupItem value="ascend" id="ascend" />
                    <Label
                      htmlFor="ascend"
                      className="flex flex-1 cursor-pointer items-center gap-2"
                    >
                      <Sparkles className="h-4 w-4 text-primary" />
                      <span>{t("common.ascend")}</span>
                    </Label>
                  </div>
                </RadioGroup>
              </div>
              <div className="mt-6 flex justify-end">
                <AlertDialogCancel>{t("common.close")}</AlertDialogCancel>
              </div>
            </AlertDialogContent>
          </AlertDialog>
        )}

        {/* Recently Played - Mobile/Tablet (shows when sidebar is hidden) */}
        {recentGames.length > 0 && (
          <section className="mb-10 lg:hidden">
            <div className="mb-4 flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10">
                <Play className="h-4 w-4 text-primary" />
              </div>
              <h2 className="text-lg font-bold text-foreground">
                {t("home.recentGames")}
              </h2>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {recentGames.slice(0, 4).map((game, index) => (
                <RecentGameCard
                  key={`recent-mobile-${game.game}-${index}`}
                  game={game}
                  onPlay={handlePlayGame}
                />
              ))}
            </div>
          </section>
        )}

        {/* Top Games - Horizontal Scroll */}
        {topGames.length > 0 && (
          <div data-tour="home-rows">
            <HorizontalSection
              title={t("home.topGames")}
              icon={TrendingUp}
              games={topGames}
              onGameClick={handleCarouselGameClick}
              onContextMenu={handleContextMenu}
            />
          </div>
        )}

        {/* Recently Updated - Horizontal Scroll */}
        {recentlyUpdatedGames.length > 0 && (
          <div className="mt-8">
            <HorizontalSection
              title={t("home.mostRecentlyUpdated")}
              icon={RefreshCw}
              games={recentlyUpdatedGames}
              onGameClick={handleCarouselGameClick}
              onContextMenu={handleContextMenu}
            />
          </div>
        )}

        {/* Online Games - Horizontal Scroll */}
        {onlineGames.length > 0 && (
          <div className="mt-8">
            <HorizontalSection
              title={t("home.onlineGames")}
              icon={Globe}
              games={onlineGames}
              onGameClick={handleCarouselGameClick}
              onContextMenu={handleContextMenu}
            />
          </div>
        )}

        {/* Action Games - Horizontal Scroll */}
        {actionGames.length > 0 && (
          <div className="mt-8">
            <HorizontalSection
              title={t("home.actionGames")}
              icon={Zap}
              games={actionGames}
              onGameClick={handleCarouselGameClick}
              onContextMenu={handleContextMenu}
            />
          </div>
        )}

        {/* Popular Categories - Grid of Cards */}
        {Object.keys(popularCategories).length > 0 && (
          <section className="mt-10">
            <div className="mb-6 flex items-center gap-3">
              <div className="mb-2 flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10">
                <Flame className="h-4 w-4 text-primary" />
              </div>
              <h2 className="text-lg font-bold text-foreground">
                {t("home.popularCategories")}
              </h2>
            </div>

            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {Object.entries(popularCategories).map(([category, games]) => (
                <Card
                  key={category}
                  className="group overflow-hidden border-border/50 bg-gradient-to-br from-card to-card/50 transition-all hover:border-primary/30 hover:shadow-xl"
                >
                  <CardContent className="p-5">
                    <div className="mb-4 flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10">
                          <Gamepad2 className="h-5 w-5 text-primary" />
                        </div>
                        <div>
                          <h3 className="font-bold text-foreground">{category}</h3>
                          <p className="text-xs text-muted-foreground">
                            {games.length} games
                          </p>
                        </div>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      {games.slice(0, 4).map(game => (
                        <MiniGameCard
                          key={game.game}
                          game={game}
                          onClick={() => handleCarouselGameClick(game)}
                          onContextMenu={handleContextMenu}
                        />
                      ))}
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          </section>
        )}

        {/* Footer - Support Section */}
        <footer className="mt-16 border-t border-border/30 pb-8 pt-10">
          <div className="mx-auto max-w-3xl text-center">
            <div className="mb-6 flex justify-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-primary/20 to-primary/5">
                <Share2 className="h-7 w-7 text-primary" />
              </div>
            </div>

            <h3 className="mb-3 text-xl font-bold text-foreground">
              {t("home.footer.title")}
            </h3>

            <p className="mb-6 text-sm leading-relaxed text-muted-foreground">
              {t("home.footer.description")}
            </p>

            <div className="flex flex-wrap items-center justify-center gap-3">
              <Button
                variant="outline"
                className="gap-2"
                onClick={() => window.electron.openURL("https://ascendara.app/support")}
              >
                <HandCoins className="h-4 w-4" />
                {t("home.footer.donate")}
              </Button>
              <Button
                variant="ghost"
                className="gap-2 text-muted-foreground hover:text-foreground"
                onClick={() =>
                  window.electron.openURL("https://github.com/ascendara/ascendara")
                }
              >
                <ExternalLink className="h-4 w-4" />
                {t("home.footer.github")}
              </Button>
            </div>

            <p className="mt-8 text-xs text-muted-foreground/60">
              {t("home.footer.madeWith")}
            </p>
          </div>
        </footer>
      </div>
    </div>
  );
});

export default Home;
