import { memo, useEffect, useRef, useState } from "react";
import {
  Clock,
  EyeOff,
  Gamepad2,
  Gift,
  Loader,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useLanguage } from "@/context/LanguageContext";
import { useImageLoader } from "@/hooks/useImageLoader";
import usePrivateArtwork from "@/hooks/usePrivateArtwork";
import { catalogSizeText } from "@/lib/installSpace";
import { cn, sanitizeText } from "@/lib/utils";
import gamePagePreparer from "@/services/games/gamePagePreparer";
import { reasonDetail, reasonText } from "./reasonText";

function useSeen() {
  const ref = useRef(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => entry.isIntersecting && setSeen(true),
      { rootMargin: "300px" }
    );
    if (ref.current) observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, seen];
}

export function useCatalogArt(game, enabled = true) {
  const priv = usePrivateArtwork(enabled ? game?.privateSource : null);
  const { cachedImage, loading } = useImageLoader(game?.imgID, {
    quality: "high",
    priority: "high",
    enabled: enabled && Boolean(game) && !game.privateSource,
    fallbackGameName: game && !game.privateSource && !game.imgID ? game.game : null,
    fallbackSlot: "card",
  });
  return { image: game?.privateSource ? priv : cachedImage, loading };
}

function IconAction({ label, icon: Icon, active, onClick }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={active}
          onClick={event => {
            event.stopPropagation();
            onClick();
          }}
          className={cn(
            "press-sm flex h-9 w-9 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
            active
              ? "bg-primary/15 text-primary"
              : "text-muted-foreground hover:bg-accent hover:text-foreground"
          )}
        >
          <Icon
            className={cn("h-4 w-4", active && Icon === ThumbsUp && "fill-current")}
          />
        </button>
      </TooltipTrigger>
      <TooltipContent>
        <p className="text-secondary">{label}</p>
      </TooltipContent>
    </Tooltip>
  );
}

export function WhyThis({ reason, className }) {
  const { t } = useLanguage();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-card-part="reason"
          className={cn(
            "inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md bg-primary/10 px-2 py-1 text-xs font-medium text-primary",
            className
          )}
        >
          <Sparkles className="h-3 w-3 shrink-0" />
          <span className="truncate">{reasonText(reason, t)}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">
        <p className="font-medium text-secondary">{reasonText(reason, t)}</p>
        <p className="text-secondary">{reasonDetail(reason, t)}</p>
      </TooltipContent>
    </Tooltip>
  );
}

/** One recommendation. `featured` is the wide version used for the top pick. */
const TasteCard = memo(function TasteCard({
  item,
  featured,
  liked,
  saved,
  opening,
  onOpen,
  onRate,
  onSave,
  onContextMenu,
}) {
  const { game, reason } = item;
  const { t } = useLanguage();
  const [ref, seen] = useSeen();
  const { image, loading } = useCatalogArt(game, seen);
  const prefetchTimer = useRef(null);
  useEffect(() => () => clearTimeout(prefetchTimer.current), []);
  const title = sanitizeText(game.game);
  const size = catalogSizeText(game, t);

  return (
    <TooltipProvider delayDuration={300}>
      <article
        ref={ref}
        data-game-card
        data-game-name={game.game}
        aria-busy={opening}
        onClick={() => onOpen(game)}
        onContextMenu={event => onContextMenu(event, game)}
        onPointerEnter={() => {
          clearTimeout(prefetchTimer.current);
          prefetchTimer.current = setTimeout(() => gamePagePreparer.prefetch(game), 200);
        }}
        onPointerLeave={() => clearTimeout(prefetchTimer.current)}
        onPointerDown={event => {
          if (event.button === 0) {
            clearTimeout(prefetchTimer.current);
            gamePagePreparer.prefetch(game);
          }
        }}
        className={cn(
          "group relative flex cursor-pointer overflow-hidden rounded-xl bg-card transition-shadow duration-300 animate-in fade-in-50 hover:shadow-xl hover:shadow-primary/10",
          featured ? "flex-col md:flex-row" : "h-full flex-col"
        )}
      >
        <div
          className={cn(
            "relative aspect-video shrink-0 overflow-hidden bg-muted",
            featured && "md:w-[42%]"
          )}
        >
          {loading && !image && (
            <div className="absolute inset-0 animate-pulse bg-muted" />
          )}
          {image && (
            <img
              src={image}
              alt=""
              className="absolute inset-0 h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
            />
          )}
          {opening && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 text-xs font-medium text-white">
              <Loader className="h-6 w-6 animate-spin" />
              {t("gameCard.loading")}
            </div>
          )}
        </div>

        <div
          className={cn(
            "flex min-w-0 flex-1 flex-col",
            featured ? "justify-center gap-2.5 p-6 lg:px-8" : "gap-2 p-4 pb-2"
          )}
        >
          {featured && (
            <p className="text-sm font-medium text-muted-foreground">
              {t("search.forYou.topPick")}
            </p>
          )}
          <h3
            className={cn(
              "font-bold text-foreground",
              featured ? "text-2xl leading-tight lg:text-3xl" : "truncate text-base"
            )}
            title={title}
          >
            <button
              type="button"
              className={cn(
                "max-w-full text-left font-[inherit] text-[length:inherit] focus-visible:underline focus-visible:outline-none",
                !featured && "truncate"
              )}
            >
              {title}
            </button>
          </h3>
          <div className="flex min-w-0">
            <WhyThis reason={reason} />
          </div>
          <p
            className={cn(
              "text-muted-foreground",
              featured ? "text-sm" : "truncate text-xs"
            )}
          >
            {(game.category || []).join(", ")}
          </p>
          <div
            className={cn(
              "flex items-center gap-3 text-xs text-muted-foreground",
              !featured && "mt-auto"
            )}
          >
            {size && <span className="truncate">{size}</span>}
            {game.online && (
              <span className="flex shrink-0 items-center gap-1">
                <Gamepad2 className="h-3.5 w-3.5" />
                {t("gameCard.online")}
              </span>
            )}
            {game.dlc && (
              <span className="flex shrink-0 items-center gap-1">
                <Gift className="h-3.5 w-3.5" />
                {t("gameCard.dlc")}
              </span>
            )}
          </div>

          <div
            className={cn(
              "flex items-center gap-1",
              featured ? "mt-2" : "-mx-2 border-t border-border/50 pt-2"
            )}
          >
            {featured && (
              <Button
                className="mr-2 text-secondary"
                onClick={event => {
                  event.stopPropagation();
                  onOpen(game);
                }}
              >
                {t("gameCard.viewDetails")}
              </Button>
            )}
            <IconAction
              label={t("search.forYou.moreLikeThis")}
              icon={ThumbsUp}
              active={liked}
              onClick={() => onRate(game, liked ? "clear" : "like")}
            />
            <IconAction
              label={t("search.forYou.notForMe")}
              icon={ThumbsDown}
              onClick={() => onRate(game, "dislike")}
            />
            <IconAction
              label={t("search.forYou.hide")}
              icon={EyeOff}
              onClick={() => onRate(game, "hide")}
            />
            <div className={featured ? "" : "ml-auto"}>
              <IconAction
                label={t(
                  saved ? "gameCard.removeFromPlayLater" : "gameCard.addToPlayLater"
                )}
                icon={Clock}
                active={saved}
                onClick={() => onSave(game)}
              />
            </div>
          </div>
        </div>
      </article>
    </TooltipProvider>
  );
});

export default TasteCard;
