import { useCallback, useEffect, useRef, useState } from "react";
import { Dices, ThumbsDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useLanguage } from "@/context/LanguageContext";
import { surprise } from "@/lib/tasteEngine";
import { cn, sanitizeText } from "@/lib/utils";
import { useCatalogArt, WhyThis } from "./TasteCard";

// Pauses between titles while the reel slows to a stop
const REEL = [60, 60, 60, 70, 80, 95, 115, 145, 190, 260];

/** Picks one game out of the current For You results. */
export default function SurpriseDialog({
  open,
  onOpenChange,
  feed,
  adventure,
  filterText,
  onOpenGame,
  onRate,
}) {
  const { t } = useLanguage();
  const [pick, setPick] = useState(null);
  const [rolling, setRolling] = useState(null);
  const offered = useRef([]);
  const timer = useRef(null);
  // Loads while the reel runs, so the art is there when it stops
  const { image } = useCatalogArt(pick?.game, open);

  const spin = useCallback(
    from => {
      clearTimeout(timer.current);
      const next = surprise(from, { adventure, avoid: offered.current });
      setPick(next);
      if (!next) return;
      offered.current = [...offered.current, next.key].slice(-40);
      if (document.documentElement.dataset.motion === "reduced") {
        setRolling(null);
        return;
      }
      const pool = from.slice(0, 60);
      const step = index => {
        if (index === REEL.length) {
          setRolling(null);
          return;
        }
        setRolling(pool[Math.floor(Math.random() * pool.length)].game.game);
        timer.current = setTimeout(() => step(index + 1), REEL[index]);
      };
      step(0);
    },
    [adventure]
  );

  // Spins on opening only; rating a game changes the feed underneath
  const feedRef = useRef(feed);
  feedRef.current = feed;
  useEffect(() => {
    if (open) spin(feedRef.current);
    else clearTimeout(timer.current);
    return () => clearTimeout(timer.current);
  }, [open, spin]);

  const reject = () => {
    onRate(pick.game, "dislike");
    spin(feed.filter(item => item.key !== pick.key));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl gap-0 overflow-hidden p-0 [&>button]:rounded-full [&>button]:bg-background/80 [&>button]:p-1.5 [&>button]:opacity-100">
        <div className="relative aspect-video overflow-hidden bg-muted">
          {image && (
            <img
              src={image}
              alt=""
              className={cn(
                "h-full w-full object-cover transition-[filter,transform] duration-500",
                rolling && "scale-110 blur-2xl"
              )}
            />
          )}
          {rolling && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/50 px-8">
              <span
                aria-hidden="true"
                className="line-clamp-2 text-center text-2xl font-bold text-white"
              >
                {sanitizeText(rolling)}
              </span>
            </div>
          )}
        </div>
        <div className="space-y-4 p-6">
          <DialogHeader className="min-h-[4.5rem] space-y-2 text-left">
            <DialogTitle className="text-xl" aria-live="polite">
              {pick
                ? rolling
                  ? t("search.forYou.surprise.rolling")
                  : sanitizeText(pick.game.game)
                : t("search.forYou.surprise.nothing")}
            </DialogTitle>
            {pick && !rolling ? (
              <TooltipProvider delayDuration={300}>
                <div className="flex min-w-0">
                  <WhyThis reason={pick.reason} />
                </div>
              </TooltipProvider>
            ) : null}
            <DialogDescription>
              {filterText
                ? t("search.forYou.surprise.scoped", { filters: filterText })
                : t("search.forYou.surprise.description")}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              className="text-secondary"
              disabled={!pick || Boolean(rolling)}
              onClick={() => {
                onOpenChange(false);
                onOpenGame(pick.game);
              }}
            >
              {t("gameCard.viewDetails")}
            </Button>
            <Button
              variant="outline"
              className="gap-2"
              disabled={!pick || Boolean(rolling)}
              onClick={() => spin(feed)}
            >
              <Dices className="h-4 w-4" />
              {t("search.forYou.surprise.again")}
            </Button>
            <Button
              variant="ghost"
              className="ml-auto gap-2"
              disabled={!pick || Boolean(rolling)}
              onClick={reject}
            >
              <ThumbsDown className="h-4 w-4" />
              {t("search.forYou.notForMe")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
