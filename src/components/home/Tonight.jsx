import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Clock, Play, RefreshCw } from "lucide-react";
import { reasonText } from "@/components/search/reasonText";
import { useCatalogArt } from "@/components/search/TasteCard";
import { Button } from "@/components/ui/button";
import { SpringSlider } from "@/components/ui/spring-slider";
import { useLanguage } from "@/context/LanguageContext";
import { useGameRunning } from "@/hooks/useGameRunning";
import { spokenTime } from "@/lib/playTime";
import { TIME_STOPS } from "@/lib/tonight";
import { imageDataUrlFromBase64, sanitizeText } from "@/lib/utils";

const TIME_KEYS = ["short", "medium", "evening", "long", "night"];
const GAP = 100 / (TIME_STOPS.length - 1);
const stopAt = percent => Math.round(percent / GAP);

function whyText(reason, t, language) {
  if (reason.taste?.type === "popular") return t("home.tonight.why.popular");
  if (reason.type === "taste") return reasonText(reason.taste, t);
  if (reason.type === "session")
    return t("home.tonight.why.session", {
      time: spokenTime(reason.minutes * 60, language),
    });
  if (reason.type === "played" || reason.type === "barely")
    return t(`home.tonight.why.${reason.type}`, {
      time: spokenTime(reason.total, language),
    });
  return t(`home.tonight.why.${reason.type}`);
}

// Covers read from disk, so coming back to Home shows them right away
const ownCovers = new Map();

// The cover saved with the game, or the catalog's while there is none
function useCover(game, installed) {
  const [own, setOwn] = useState(() => (installed && ownCovers.get(game.game)) || null);
  const [checked, setChecked] = useState(!installed || ownCovers.has(game.game));
  const { image } = useCatalogArt(game, checked && !own);
  useEffect(() => {
    if (!installed) return;
    let active = true;
    window.electron
      .getGameImage(game.game, "grid")
      .then(data => {
        const cover = data ? imageDataUrlFromBase64(data) : null;
        ownCovers.set(game.game, cover);
        if (active) setOwn(cover);
      })
      .catch(() => {})
      .finally(() => active && setChecked(true));
    return () => {
      active = false;
    };
  }, [game.game, installed]);
  return own || image;
}

function Pick({ option, label, more, onNext, onPlay, onOpen, onContextMenu }) {
  const { t, language } = useLanguage();
  const { game, reason, installed } = option;
  const image = useCover(game, installed);
  const running = useGameRunning(game.game);
  const title = sanitizeText(game.game);
  const open = () => onOpen(game, installed);

  return (
    <motion.article
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      transition={{ duration: 0.18 }}
      onClick={open}
      onContextMenu={installed ? undefined : event => onContextMenu(event, game)}
      className="group flex h-full cursor-pointer flex-col overflow-hidden rounded-xl border border-border/50 bg-card transition-shadow duration-300 hover:shadow-xl hover:shadow-primary/10"
    >
      <div className="relative aspect-video shrink-0 overflow-hidden bg-muted">
        {image && (
          <img
            src={image}
            alt=""
            className="absolute inset-0 h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
          />
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col p-4">
        <p className="mb-0 text-xs font-medium text-primary">{label}</p>
        <h3 className="mb-0 mt-1 text-lg font-bold leading-tight text-foreground">
          <button
            type="button"
            title={title}
            className="block w-full truncate text-left font-[inherit] text-[length:inherit] focus-visible:underline focus-visible:outline-none"
          >
            {title}
          </button>
        </h3>
        <p className="mb-4 mt-1 line-clamp-2 text-sm text-muted-foreground">
          {whyText(reason, t, language)}
        </p>
        <div className="mt-auto flex gap-2" onClick={event => event.stopPropagation()}>
          {installed ? (
            <Button
              className="flex-1 gap-2 text-secondary"
              disabled={running}
              onClick={() => onPlay(game)}
            >
              <Play className="h-4 w-4 fill-current" />
              {t(running ? "library.running" : "library.play")}
            </Button>
          ) : (
            <Button
              variant="ghost"
              className="flex-1 bg-primary/10 text-primary hover:bg-primary/20 hover:text-primary"
              onClick={open}
            >
              {t("gameCard.viewDetails")}
            </Button>
          )}
          {more && (
            <Button
              variant="ghost"
              className="w-10 shrink-0 px-0"
              aria-label={t("home.tonight.another")}
              title={t("home.tonight.another")}
              onClick={onNext}
            >
              <RefreshCw className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>
    </motion.article>
  );
}

const labelOf = ({ slot }, { reason }) =>
  slot === "retry" ? `home.tonight.slot.${reason.type}` : `home.tonight.slot.${slot}`;

/** Asks how long someone has and suggests what to play in that time. */
export default function Tonight({ slots, minutes, onMinutes, ...actions }) {
  const { t } = useLanguage();
  // How many times each slot asked for another game
  const [turns, setTurns] = useState({});
  useEffect(() => setTurns({}), [minutes]);

  if (slots && !slots.length) return null;
  const hour = new Date().getHours();
  const evening = hour >= 17 || hour < 5;

  return (
    <section data-tour="home-tonight" className="mb-10 mt-10">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
        <div className="min-w-0">
          <h2 className="mb-0 text-2xl font-bold leading-tight tracking-tight text-foreground">
            {t(evening ? "home.tonight.titleEvening" : "home.tonight.titleDay")}
          </h2>
          <p className="mb-0 mt-1 text-sm text-muted-foreground">
            {t("home.tonight.description")}
          </p>
        </div>
        <SpringSlider
          className="sm:w-80"
          icon={Clock}
          turn={[0, 360]}
          stops={TIME_STOPS.length}
          title={t("home.tonight.howLong")}
          describe={percent => t(`home.tonight.time.${TIME_KEYS[stopAt(percent)]}`)}
          value={Math.max(0, TIME_STOPS.indexOf(minutes)) * GAP}
          onChange={percent => onMinutes(TIME_STOPS[stopAt(percent)])}
        />
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {slots
          ? slots.map((slot, index) => {
              const id = `${slot.slot}-${index}`;
              const option = slot.options[(turns[id] || 0) % slot.options.length];
              return (
                <AnimatePresence key={id} mode="wait" initial={false}>
                  <Pick
                    key={option.key}
                    option={option}
                    label={t(labelOf(slot, option))}
                    more={slot.options.length > 1}
                    onNext={() =>
                      setTurns(current => ({ ...current, [id]: (current[id] || 0) + 1 }))
                    }
                    {...actions}
                  />
                </AnimatePresence>
              );
            })
          : TIME_KEYS.slice(0, 3).map(key => (
              <div key={key} className="h-80 animate-pulse rounded-xl bg-card" />
            ))}
      </div>
    </section>
  );
}
