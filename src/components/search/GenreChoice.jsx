import { Ban, Heart } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import { cn } from "@/lib/utils";

const NEXT = { none: "liked", liked: "avoided", avoided: "none" };

/** Genres that switch between no opinion, more of this and never show this. */
export default function GenreChoice({ genres, liked, avoided, onChange }) {
  const { t } = useLanguage();
  const without = (list, genre) => list.filter(item => item !== genre);
  return (
    <div className="flex flex-wrap gap-2">
      {genres.map(genre => {
        const state = liked.includes(genre)
          ? "liked"
          : avoided.includes(genre)
            ? "avoided"
            : "none";
        const next = NEXT[state];
        return (
          <button
            key={genre}
            type="button"
            aria-label={`${genre}: ${t(`search.forYou.genre.${state}`)}`}
            onClick={() =>
              onChange({
                likedGenres: next === "liked" ? [...liked, genre] : without(liked, genre),
                avoidedGenres:
                  next === "avoided" ? [...avoided, genre] : without(avoided, genre),
              })
            }
            className={cn(
              "press-sm inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
              state === "liked" && "border-primary bg-primary text-secondary",
              state === "avoided" &&
                "border-red-500/40 bg-red-500/10 text-red-500 line-through",
              state === "none" &&
                "border-border/60 bg-card text-muted-foreground hover:border-primary/40 hover:text-foreground"
            )}
          >
            {state === "liked" && <Heart className="h-3.5 w-3.5 fill-current" />}
            {state === "avoided" && <Ban className="h-3.5 w-3.5" />}
            {genre}
          </button>
        );
      })}
    </div>
  );
}
