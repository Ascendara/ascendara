import { useCallback, useMemo, useState } from "react";
import {
  BookOpen,
  Dices,
  Flame,
  Gem,
  Leaf,
  RefreshCw,
  SlidersHorizontal,
  Tags,
  Timer,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { useLanguage } from "@/context/LanguageContext";
import useIncrementalList from "@/hooks/useIncrementalList";
import { isMatureCategory } from "@/lib/matureContent";
import { tasteKey } from "@/lib/tasteEngine";
import { sanitizeText } from "@/lib/utils";
import FilterPill from "./FilterPill";
import LoadingDots from "./LoadingDots";
import SimilarPicker from "./SimilarPicker";
import SurpriseDialog from "./SurpriseDialog";
import TasteCard from "./TasteCard";
import TasteDialog from "./TasteDialog";
import TasteSetup from "./TasteSetup";

const MOOD_ICONS = {
  quick: Timer,
  together: Users,
  story: BookOpen,
  chill: Leaf,
  intense: Flame,
  gems: Gem,
  fresh: RefreshCw,
};

const FEEDBACK_MESSAGES = {
  like: "search.forYou.toast.like",
  dislike: "search.forYou.toast.dislike",
  hide: "search.forYou.toast.hide",
};

function Skeletons() {
  return (
    <div className="space-y-4" aria-hidden="true">
      <div className="h-72 animate-pulse rounded-xl bg-card" />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
        {[...Array(8)].map((_, index) => (
          <div key={index} className="h-72 animate-pulse rounded-xl bg-card" />
        ))}
      </div>
    </div>
  );
}

/** Games picked from what someone plays and saves, with filters to steer them. */
export default function ForYou({
  forYou,
  games,
  loading,
  showMature,
  active,
  playLater,
  opening,
  onOpenGame,
  onSave,
  onContextMenu,
  onBrowse,
  onStart,
}) {
  const { t } = useLanguage();
  const [tasteOpen, setTasteOpen] = useState(false);
  const [surpriseOpen, setSurpriseOpen] = useState(false);
  const { profile, taste, filters, feed, model, rate, changeFilters } = forYou;
  const { shown, hasMore, endRef } = useIncrementalList(feed, forYou.listKey, active);

  const genres = useMemo(
    () => model.genres.filter(genre => showMature || !isMatureCategory(genre)),
    [model, showMature]
  );
  const liked = useMemo(() => new Set(taste.likes.map(tasteKey)), [taste.likes]);

  const handleRate = useCallback(
    (game, kind) => {
      const undo = rate(game, kind);
      if (!FEEDBACK_MESSAGES[kind]) return;
      toast.success(t(FEEDBACK_MESSAGES[kind], { game: sanitizeText(game.game) }), {
        action: { label: t("search.forYou.toast.undo"), onClick: undo },
      });
    },
    [rate, t]
  );

  if (loading || !forYou.ready) return <Skeletons />;

  if (profile.empty) {
    return (
      <TasteSetup
        model={model}
        owned={profile.owned}
        genres={genres}
        taste={taste}
        showMature={showMature}
        onDone={next => {
          forYou.changeTaste(next);
          onStart();
        }}
        onBrowse={onBrowse}
      />
    );
  }

  const lean = profile.topGenres
    .filter(({ genre }) => showMature || !isMatureCategory(genre))
    .slice(0, 3)
    .map(({ genre }) => genre)
    .join(", ");
  const filterText = [
    filters.mood && t(`search.forYou.moods.${filters.mood}.label`),
    ...filters.genres,
    filters.similarTo &&
      t("search.forYou.similarToGame", { game: sanitizeText(filters.similarTo.game) }),
  ]
    .filter(Boolean)
    .join(", ");
  const adventureLabel =
    filters.adventure <= 0.2 ? "safe" : filters.adventure < 0.7 ? "mixed" : "wild";
  const cardProps = {
    onOpen: onOpenGame,
    onRate: handleRate,
    onSave,
    onContextMenu,
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-2xl font-bold text-foreground">
            {t("search.forYou.heading")}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {profile.seedCount
              ? t("search.forYou.basedOn", { count: profile.seedCount, genres: lean })
              : t("search.forYou.basedOnGenres", { genres: lean })}
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            className="gap-2 bg-card"
            onClick={() => setTasteOpen(true)}
          >
            <SlidersHorizontal className="h-4 w-4" />
            {t("search.forYou.taste.open")}
          </Button>
          <Button
            className="gap-2 text-secondary"
            disabled={!feed.length}
            onClick={() => setSurpriseOpen(true)}
          >
            <Dices className="h-4 w-4" />
            {t("search.forYou.surprise.open")}
          </Button>
        </div>
      </div>

      <div
        data-tour="for-you"
        className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between"
      >
        <div className="flex flex-wrap gap-2">
          {Object.entries(MOOD_ICONS).map(([mood, icon]) => (
            <FilterPill
              key={mood}
              icon={icon}
              active={filters.mood === mood}
              title={t(`search.forYou.moods.${mood}.hint`)}
              onClick={() => changeFilters({ mood: filters.mood === mood ? null : mood })}
            >
              {t(`search.forYou.moods.${mood}.label`)}
            </FilterPill>
          ))}
          <Popover>
            <PopoverTrigger asChild>
              <FilterPill icon={Tags} active={filters.genres.length > 0}>
                {filters.genres.length
                  ? filters.genres.slice(0, 2).join(", ") +
                    (filters.genres.length > 2 ? ` +${filters.genres.length - 2}` : "")
                  : t("search.categories")}
              </FilterPill>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-96">
              <div className="flex flex-wrap gap-2">
                {genres.map(genre => {
                  const on = filters.genres.includes(genre);
                  return (
                    <FilterPill
                      key={genre}
                      active={on}
                      onClick={() =>
                        changeFilters({
                          genres: on
                            ? filters.genres.filter(item => item !== genre)
                            : [...filters.genres, genre],
                        })
                      }
                    >
                      {genre}
                    </FilterPill>
                  );
                })}
              </div>
            </PopoverContent>
          </Popover>
          <SimilarPicker
            value={filters.similarTo}
            seeds={profile.seeds}
            games={games}
            onChange={similarTo => changeFilters({ similarTo })}
          />
        </div>

        <div className="w-full shrink-0 space-y-2.5 lg:w-60">
          <div className="flex justify-between gap-3 text-xs">
            <span className="font-medium text-foreground">
              {t("search.forYou.adventure.title")}
            </span>
            <span className="text-muted-foreground">
              {t(`search.forYou.adventure.${adventureLabel}`)}
            </span>
          </div>
          <Slider
            aria-label={t("search.forYou.adventure.title")}
            min={0}
            max={100}
            step={10}
            value={[Math.round(filters.adventure * 100)]}
            onValueChange={([value]) => changeFilters({ adventure: value / 100 })}
          />
        </div>
      </div>

      {feed.length === 0 ? (
        <div className="flex flex-col items-center gap-3 py-16 text-center">
          <p className="text-lg font-semibold text-foreground">
            {t("search.forYou.nothing")}
          </p>
          <p className="text-sm text-muted-foreground">
            {t("search.forYou.nothingHint")}
          </p>
          <Button variant="outline" onClick={forYou.resetFilters}>
            {t("search.clearFilters")}
          </Button>
        </div>
      ) : (
        <>
          <TasteCard
            key={shown[0].key}
            featured
            item={shown[0]}
            liked={liked.has(shown[0].key)}
            saved={playLater.has(shown[0].game.game)}
            opening={opening === shown[0].game.game}
            {...cardProps}
          />
          <div
            data-tour="search-results"
            className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4"
          >
            {shown.slice(1).map(item => (
              <TasteCard
                key={item.key}
                item={item}
                liked={liked.has(item.key)}
                saved={playLater.has(item.game.game)}
                opening={opening === item.game.game}
                {...cardProps}
              />
            ))}
          </div>
          {hasMore && <LoadingDots ref={endRef} />}
        </>
      )}

      <TasteDialog
        open={tasteOpen}
        onOpenChange={setTasteOpen}
        profile={profile}
        genres={genres}
        signals={forYou.signals}
        taste={taste}
        onChange={forYou.changeTaste}
        showMature={showMature}
      />
      <SurpriseDialog
        open={surpriseOpen}
        onOpenChange={setSurpriseOpen}
        feed={feed}
        adventure={filters.adventure}
        filterText={filterText}
        onOpenGame={onOpenGame}
        onRate={handleRate}
      />
    </div>
  );
}
