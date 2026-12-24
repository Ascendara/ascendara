import { useMemo, useState } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/context/LanguageContext";
import { isMatureGame } from "@/lib/matureContent";
import { cn, sanitizeText } from "@/lib/utils";
import { withFeedback } from "@/services/games/tasteService";
import GenreChoice from "./GenreChoice";
import { useCatalogArt } from "./TasteCard";

const GAMES_TO_SHOW = 12;

function PickTile({ game, picked, onToggle }) {
  const { image } = useCatalogArt(game);
  return (
    <button
      type="button"
      aria-pressed={picked}
      onClick={onToggle}
      className={cn(
        "press group relative aspect-video overflow-hidden rounded-lg bg-muted text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
        picked && "ring-2 ring-primary ring-offset-2 ring-offset-background"
      )}
    >
      {image && <img src={image} alt="" className="h-full w-full object-cover" />}
      <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/85 to-transparent px-3 pb-2 pt-6 text-sm font-semibold text-white">
        {sanitizeText(game.game)}
      </span>
      {picked && (
        <span className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-primary text-secondary">
          <Check className="h-4 w-4" />
        </span>
      )}
    </button>
  );
}

// Popular games with different genre mixes, so a few picks say something
function varietyOf(model, showMature, skip) {
  const mixes = new Set();
  const chosen = [];
  const popular = model.entries
    .filter(
      entry =>
        entry.genres.length &&
        !skip.has(entry.key) &&
        (showMature || !isMatureGame(entry.game))
    )
    .sort((a, b) => b.popularity - a.popularity);
  for (const entry of popular) {
    const mix = [...entry.genres].sort().join("|");
    if (mixes.has(mix)) continue;
    mixes.add(mix);
    chosen.push(entry.game);
    if (chosen.length === GAMES_TO_SHOW) break;
  }
  return chosen;
}

/** A quick start for anyone whose library doesn't say enough yet. */
export default function TasteSetup({
  model,
  owned,
  genres,
  taste,
  showMature,
  onDone,
  onBrowse,
}) {
  const { t } = useLanguage();
  const [choice, setChoice] = useState({
    likedGenres: taste.likedGenres,
    avoidedGenres: taste.avoidedGenres,
  });
  const [picked, setPicked] = useState([]);
  const games = useMemo(
    () => varietyOf(model, showMature, owned),
    [model, showMature, owned]
  );

  return (
    <div data-tour="for-you" className="space-y-8 py-2">
      <div className="max-w-2xl space-y-2">
        <h2 className="text-2xl font-bold text-foreground">
          {t("search.forYou.setup.title")}
        </h2>
        <p className="text-muted-foreground">{t("search.forYou.setup.description")}</p>
      </div>
      <section className="space-y-3">
        <h3 className="font-semibold text-foreground">
          {t("search.forYou.setup.genres")}
        </h3>
        <p className="text-sm text-muted-foreground">{t("search.forYou.genre.hint")}</p>
        <GenreChoice
          genres={genres}
          liked={choice.likedGenres}
          avoided={choice.avoidedGenres}
          onChange={setChoice}
        />
      </section>
      <section className="space-y-3">
        <h3 className="font-semibold text-foreground">
          {t("search.forYou.setup.games")}
        </h3>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4">
          {games.map(game => (
            <PickTile
              key={game.gameID || game.game}
              game={game}
              picked={picked.includes(game)}
              onToggle={() =>
                setPicked(current =>
                  current.includes(game)
                    ? current.filter(item => item !== game)
                    : [...current, game]
                )
              }
            />
          ))}
        </div>
      </section>
      <div className="flex gap-2">
        <Button
          className="text-secondary"
          disabled={!picked.length && !choice.likedGenres.length}
          onClick={() =>
            onDone(
              picked.reduce((next, game) => withFeedback(next, game, "like"), {
                ...taste,
                ...choice,
              })
            )
          }
        >
          {t("search.forYou.setup.done")}
        </Button>
        <Button variant="ghost" onClick={onBrowse}>
          {t("search.forYou.setup.skip")}
        </Button>
      </div>
    </div>
  );
}
