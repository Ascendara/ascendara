import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpFromLine,
  Calendar,
  Check,
  Eye,
  Gamepad2,
  Gift,
  HardDrive,
  Info,
  ShieldCheck,
  Sparkles,
  Star,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/context/LanguageContext";
import { useGameViews } from "@/hooks/useGameViews";
import { useImageLoader } from "@/hooks/useImageLoader";
import { catalogSizeText } from "@/lib/installSpace";
import { formatCompactNumber, formatLatestUpdate, sanitizeText } from "@/lib/utils";
import ratingQueueService from "@/services/games/ratingQueueService";
import verifiedGamesService from "@/services/games/verifiedGamesService";
import installedGamesService from "@/services/library/installedGamesService";

// Featured game card — spans 2 columns with larger image and description
const FeaturedGameCard = memo(({ game, onDownload, onContextMenu, trackViews }) => {
  const [viewRef, viewCount] = useGameViews(
    game?.gameID,
    trackViews && !game?.privateSource
  );
  const { cachedImage, loading } = useImageLoader(game?.imgID, {
    quality: "high",
    priority: "high",
    enabled: !!game?.imgID,
  });
  const [isInstalled, setIsInstalled] = useState(false);
  const [needsUpdate, setNeedsUpdate] = useState(false);
  const [isVerified, setIsVerified] = useState(false);
  const [gameRating, setGameRating] = useState(game?.rating || 0);
  const isMounted = useRef(true);
  const { t } = useLanguage();

  useEffect(() => {
    if (!game?.gameID || game.privateSource) return;
    if (game.rating > 0) {
      setGameRating(game.rating);
      return;
    }
    const cachedRating = ratingQueueService.getCachedRating(game.gameID);
    if (cachedRating > 0) setGameRating(cachedRating);
    return ratingQueueService.subscribe(game.gameID, rating => {
      if (isMounted.current && rating > 0) setGameRating(rating);
    });
  }, [game?.gameID, game?.rating, game?.privateSource]);

  useEffect(() => {
    installedGamesService
      .checkGameStatus(game.game, game.version, game)
      .then(({ isInstalled: inst, needsUpdate: upd }) => {
        if (isMounted.current) {
          setIsInstalled(inst);
          setNeedsUpdate(upd);
        }
      })
      .catch(() => {});
    return () => {
      isMounted.current = false;
    };
  }, [game.game, game.version]);

  useEffect(() => {
    if (!game?.gameID) return;
    verifiedGamesService.loadVerifiedGames().then(() => {
      if (isMounted.current) setIsVerified(verifiedGamesService.isVerified(game.gameID));
    });
  }, [game?.gameID]);

  const handleClick = useCallback(() => {
    onDownload?.({
      ...game,
      download_links: game.download_links || {},
      isUpdating: needsUpdate,
    });
  }, [onDownload, game, needsUpdate]);

  const handleDownloadClick = useCallback(
    e => {
      e?.stopPropagation();
      onDownload?.();
    },
    [onDownload]
  );

  return (
    <div
      ref={viewRef}
      className="group relative col-span-1 cursor-pointer overflow-hidden rounded-xl border-none bg-card transition-all duration-300 animate-in fade-in-50 hover:-translate-y-1 hover:shadow-2xl hover:shadow-primary/15 md:col-span-2"
      style={{ minHeight: "320px" }}
      onClick={handleClick}
      onContextMenu={e => onContextMenu?.(e, game)}
      data-game-name={game.game}
    >
      {/* Full-bleed background image */}
      {loading && !cachedImage && (
        <div className="absolute inset-0 animate-pulse rounded-xl bg-muted" />
      )}
      {cachedImage && (
        <>
          {/* Blurred fill behind the uncropped image */}
          <img
            src={cachedImage}
            alt=""
            aria-hidden="true"
            className="absolute inset-0 h-full w-full scale-110 rounded-xl object-cover blur-2xl"
          />
          <img
            src={cachedImage}
            alt={game.game}
            className="absolute inset-0 h-full w-full rounded-xl object-contain"
          />
        </>
      )}

      {/* Bottom fade so the info bar sits on the art */}
      <div className="absolute inset-x-0 bottom-0 h-1/3 rounded-b-xl bg-gradient-to-t from-black/70 to-transparent" />

      {/* Top: Featured badge + status */}
      <div className="absolute left-0 right-0 top-0 flex items-start justify-between p-4">
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5 rounded-full bg-primary/90 px-3 py-1 backdrop-blur-sm animate-in fade-in-50 slide-in-from-left-3">
            <Sparkles className="h-3.5 w-3.5 text-white" />
            <span className="text-xs font-bold uppercase tracking-wider text-white">
              {t("gameCard.highlighted")}
            </span>
          </div>
          {isVerified && (
            <div
              className="flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br from-primary via-primary/90 to-primary/80"
              style={{ boxShadow: "0 0 15px rgba(59,130,246,0.6)" }}
            >
              <ShieldCheck className="h-4 w-4 text-white" />
            </div>
          )}
        </div>
        {(isInstalled || needsUpdate) && (
          <div
            className={`rounded-full px-2.5 py-1 text-xs font-semibold text-white backdrop-blur-sm ${
              needsUpdate ? "bg-amber-500/90" : "bg-green-500/90"
            }`}
          >
            {needsUpdate ? t("gameCard.updateAvailable") : t("gameCard.installed")}
          </div>
        )}
      </div>

      {/* Bottom: the art already shows the title, so keep this to a slim info bar */}
      <h2 className="sr-only">{sanitizeText(game.game)}</h2>
      <div className="absolute inset-x-0 bottom-0 p-3">
        <div className="flex items-center gap-3 rounded-lg bg-black/55 p-2 pl-3 text-xs text-white/90 backdrop-blur-md">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
            {gameRating > 0 && (
              <span
                className="flex items-center gap-1 font-semibold text-white"
                title={t("gameCard.ratingTooltip")}
              >
                <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                <span className="tabular-nums">{Math.round(gameRating)}</span>
              </span>
            )}
            {viewCount > 0 && (
              <span
                className="flex items-center gap-1"
                title={t("gameCard.viewsTooltip")}
              >
                <Eye className="h-3.5 w-3.5 text-white/60" />
                <span className="tabular-nums">
                  {t("gameCard.views", { views: formatCompactNumber(viewCount) })}
                </span>
              </span>
            )}
            {game.size && (
              <span className="flex items-center gap-1">
                <HardDrive className="h-3.5 w-3.5 text-white/60" />
                <span className="font-semibold tabular-nums">
                  {catalogSizeText(game, t)}
                </span>
              </span>
            )}
            {game.latest_update && (
              <span className="flex items-center gap-1">
                <Calendar className="h-3.5 w-3.5 text-white/60" />
                <span>{formatLatestUpdate(game.latest_update)}</span>
              </span>
            )}
            {game.dlc && (
              <span className="flex items-center gap-1 rounded-md bg-violet-500/25 px-1.5 py-0.5 text-[11px] font-semibold text-violet-200">
                <Gift className="h-3 w-3" />
                {t("gameCard.dlcTooltip")}
              </span>
            )}
            {game.online && (
              <span className="flex items-center gap-1 rounded-md bg-sky-500/25 px-1.5 py-0.5 text-[11px] font-semibold text-sky-200">
                <Gamepad2 className="h-3 w-3" />
                {t("gameCard.onlineTooltip")}
              </span>
            )}
          </div>

          <div className="shrink-0" onClick={e => e.stopPropagation()}>
            <Button
              size="sm"
              className={`gap-2 font-semibold shadow-lg transition-all duration-200 ${
                needsUpdate
                  ? "bg-amber-500 text-white hover:bg-amber-600"
                  : isInstalled
                    ? "bg-green-500/20 text-green-400 hover:bg-green-500/30"
                    : "bg-primary text-secondary hover:bg-primary/90"
              }`}
              variant={needsUpdate ? "default" : isInstalled ? "secondary" : "default"}
              onClick={handleDownloadClick}
              disabled={isInstalled && !needsUpdate}
            >
              {isInstalled && !needsUpdate && <Check className="h-4 w-4" />}
              {!isInstalled && !needsUpdate && <Info className="h-4 w-4" />}
              {needsUpdate && <ArrowUpFromLine className="h-4 w-4" />}
              <span>
                {needsUpdate
                  ? t("gameCard.update")
                  : isInstalled
                    ? t("gameCard.installed")
                    : t("gameCard.viewDetails")}
              </span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
});

export default FeaturedGameCard;
