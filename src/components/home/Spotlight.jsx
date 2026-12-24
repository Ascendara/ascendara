import { useEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Bookmark, Gamepad2 } from "lucide-react";
import { reasonText } from "@/components/search/reasonText";
import { useCatalogArt } from "@/components/search/TasteCard";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/context/LanguageContext";
import { useSettings } from "@/context/SettingsContext";
import { holdLoad, releaseWhenDecoded } from "@/lib/loadGate";
import { cn, sanitizeText } from "@/lib/utils";

const SWIPE = 60;

function Art({ game, className, onReady }) {
  const { image, loading } = useCatalogArt(game);
  const [broken, setBroken] = useState(null);
  useEffect(() => {
    if (onReady && (image || !loading)) onReady(image);
  }, [image, loading, onReady]);
  return (
    <span
      className={cn(
        "flex h-full w-full items-center justify-center bg-neutral-800",
        className
      )}
    >
      {image && image !== broken ? (
        <img
          src={image}
          alt=""
          draggable="false"
          onError={() => setBroken(image)}
          className="h-full w-full object-cover object-top"
        />
      ) : (
        (image || !loading) && <Gamepad2 className="h-1/4 w-1/4 text-white/30" />
      )}
    </span>
  );
}

function whyText(reason, t) {
  return ["popular", "updated"].includes(reason.type)
    ? t(`home.spotlight.${reason.type}`)
    : reasonText(reason, t);
}

/**
 * The big picture at the top of Home: a few games picked for this person, one
 * at a time, with all of them in reach underneath.
 * @param {object[] | null} slides null while they are being picked
 */
export default function Spotlight({
  slides,
  isSaved,
  onOpen,
  onToggleSaved,
  onContextMenu,
}) {
  const { t } = useLanguage();
  const { settings } = useSettings();
  const still = useReducedMotion() || settings?.reduceEffects;
  const [current, setCurrent] = useState(0);
  // Choosing a game yourself stops the show
  const [chosen, setChosen] = useState(false);
  const [paused, setPaused] = useState(false);
  const swiped = useRef(false);

  // The splash waits for the first picture
  const release = useRef(null);
  useEffect(() => {
    release.current = holdLoad();
    return () => release.current();
  }, []);
  const [showFirst] = useState(
    () => image => release.current && releaseWhenDecoded(release.current, image)
  );
  const empty = slides?.length === 0;
  useEffect(() => {
    if (empty) release.current?.();
  }, [empty]);
  useEffect(() => setCurrent(0), [slides]);

  if (empty) return null;
  if (!slides) {
    return (
      <div className="flex h-full flex-col gap-3" aria-hidden="true">
        <div className="aspect-video animate-pulse rounded-2xl bg-card lg:aspect-[2/1]" />
        <div className="grid grid-cols-6 gap-2 sm:gap-3">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="aspect-video animate-pulse rounded-lg bg-card" />
          ))}
        </div>
      </div>
    );
  }

  const index = Math.min(current, slides.length - 1);
  const { key, game, reason } = slides[index];
  const saved = isSaved(game);
  const playing = !still && !chosen && slides.length > 1;
  const choose = next => {
    setChosen(true);
    setCurrent((next + slides.length) % slides.length);
  };
  const facts = [
    ...(game.category || []).slice(0, 3).map(sanitizeText),
    game.online && t("home.spotlight.online"),
    game.dlc && t("home.spotlight.dlc"),
  ].filter(Boolean);

  return (
    <div
      className="flex h-full flex-col gap-3"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <motion.div
        className="relative aspect-video cursor-pointer touch-pan-y select-none overflow-hidden rounded-2xl bg-neutral-900 lg:aspect-[2/1]"
        onPointerDown={() => {
          swiped.current = false;
        }}
        onPanEnd={(_, { offset }) => {
          if (Math.abs(offset.x) < SWIPE || Math.abs(offset.x) < Math.abs(offset.y))
            return;
          swiped.current = true;
          choose(index + (offset.x < 0 ? 1 : -1));
        }}
        onClick={() => {
          if (!swiped.current) onOpen(game);
        }}
        onContextMenu={event => onContextMenu(event, game)}
      >
        {slides.map((slide, position) => (
          <div
            key={slide.key}
            className={cn(
              "absolute inset-0 transition-opacity duration-700",
              position === index ? "opacity-100" : "opacity-0"
            )}
          >
            <Art
              game={slide.game}
              onReady={position === 0 ? showFirst : undefined}
              className={cn(
                "origin-top",
                !still && "spotlight-drift",
                !still && position === index && "scale-[1.06]"
              )}
            />
          </div>
        ))}
        <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/30 to-transparent" />
        <div className="absolute inset-0 bg-gradient-to-r from-black/50 to-transparent to-60%" />

        <motion.div
          key={key}
          initial={still ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: "easeOut" }}
          className="absolute inset-x-0 bottom-0 p-5 lg:p-7"
        >
          <p className="mb-0 truncate text-sm font-medium text-white/80">
            {whyText(reason, t)}
          </p>
          <h1 className="mb-0 mt-1 line-clamp-2 max-w-2xl text-balance text-2xl font-bold leading-tight tracking-tight text-white lg:text-4xl">
            {sanitizeText(game.game)}
          </h1>
          <p className="mb-0 mt-2 truncate text-sm text-white/70">{facts.join(" · ")}</p>
          <div
            className="mt-4 flex w-fit flex-wrap gap-2"
            onClick={event => event.stopPropagation()}
          >
            <Button className="px-6 text-secondary" onClick={() => onOpen(game)}>
              {t("home.viewGame")}
            </Button>
            <Button
              variant="ghost"
              aria-pressed={saved}
              className="gap-2 bg-white/15 text-white backdrop-blur-md hover:bg-white/25 hover:text-white"
              onClick={() => onToggleSaved(game)}
            >
              <Bookmark className={cn("h-4 w-4", saved && "fill-current")} />
              {t(saved ? "home.spotlight.saved" : "home.spotlight.save")}
            </Button>
          </div>
        </motion.div>
      </motion.div>

      <div className="grid grid-cols-6 gap-2 sm:gap-3">
        {slides.map((slide, position) => {
          const title = sanitizeText(slide.game.game);
          const active = position === index;
          return (
            <button
              key={slide.key}
              type="button"
              title={title}
              aria-label={title}
              aria-current={active}
              onClick={() => choose(position)}
              className={cn(
                "relative aspect-video overflow-hidden rounded-lg ring-offset-2 ring-offset-background transition duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
                active ? "ring-2 ring-primary" : "opacity-60 hover:opacity-100"
              )}
            >
              <Art game={slide.game} />
              {active && playing && (
                <span
                  className="spotlight-progress absolute inset-x-0 bottom-0 h-1 origin-left bg-primary"
                  style={{ animationPlayState: paused ? "paused" : "running" }}
                  onAnimationEnd={() => setCurrent((index + 1) % slides.length)}
                />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
