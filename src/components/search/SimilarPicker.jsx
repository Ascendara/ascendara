import { useMemo, useState } from "react";
import { Copy, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useLanguage } from "@/context/LanguageContext";
import { titleOf } from "@/lib/tasteEngine";
import { sanitizeText } from "@/lib/utils";
import FilterPill from "./FilterPill";

const MAX_RESULTS = 8;

/** "Similar to…": pick any game, with the user's own offered first. */
export default function SimilarPicker({ value, seeds, games, onChange }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const results = useMemo(() => {
    const wanted = query.trim().toLowerCase();
    if (!wanted) return seeds.slice(0, MAX_RESULTS).map(seed => ({ game: seed.name }));
    const starts = [];
    const contains = [];
    for (const game of games) {
      const at = titleOf(game).toLowerCase().indexOf(wanted);
      if (at === 0) starts.push(game);
      else if (at > 0) contains.push(game);
      if (starts.length >= MAX_RESULTS) break;
    }
    return [...starts, ...contains].slice(0, MAX_RESULTS);
  }, [query, seeds, games]);

  const choose = game => {
    // Only the title; the engine looks the rest up in the catalog
    onChange({ game: titleOf(game) });
    setOpen(false);
    setQuery("");
  };

  if (value) {
    return (
      <FilterPill active icon={Copy} onClick={() => onChange(null)}>
        <span className="max-w-[16rem] truncate">
          {t("search.forYou.similarToGame", { game: sanitizeText(value.game) })}
        </span>
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </FilterPill>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <FilterPill icon={Copy}>{t("search.forYou.similarTo")}</FilterPill>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-2">
        <Input
          autoFocus
          value={query}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Enter" && results.length) choose(results[0]);
          }}
          placeholder={t("search.forYou.similarSearch")}
          aria-label={t("search.forYou.similarSearch")}
        />
        <ul className="mt-2 max-h-72 overflow-y-auto">
          {results.map(game => (
            <li key={titleOf(game)}>
              <button
                type="button"
                onClick={() => choose(game)}
                className="w-full truncate rounded-lg px-3 py-2 text-left text-sm text-foreground hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
              >
                {sanitizeText(titleOf(game))}
              </button>
            </li>
          ))}
          {!results.length && (
            <li className="px-3 py-4 text-center text-sm text-muted-foreground">
              {t("search.noResults")}
            </li>
          )}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
