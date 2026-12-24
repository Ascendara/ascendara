import { useEffect, useMemo, useRef, useState } from "react";
import { Clock, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { useLanguage } from "@/context/LanguageContext";
import { catalogSizeText } from "@/lib/installSpace";
import { cn, formatLatestUpdate, sanitizeText } from "@/lib/utils";

const TYPING_DELAY = 300;
const MAX_SUGGESTIONS = 6;
const MAX_RECENT = 10;

function readRecent() {
  try {
    const saved = JSON.parse(window.localStorage.getItem("recentSearches") || "[]");
    return Array.isArray(saved) ? saved.filter(item => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/** The search box, with suggestions underneath. Children sit at its right end. */
export default function SearchBar({
  inputRef,
  query,
  onQuery,
  games,
  onOpenGame,
  children,
}) {
  const { t } = useLanguage();
  const [text, setText] = useState(query);
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);
  const [recent, setRecent] = useState(readRecent);
  const timer = useRef(null);

  // The query can also be cleared from outside, e.g. by switching view
  useEffect(() => setText(query), [query]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const storeRecent = next => {
    setRecent(next);
    window.localStorage.setItem("recentSearches", JSON.stringify(next));
  };
  const remember = value => {
    const clean = value.trim();
    if (!clean) return;
    const others = recent.filter(item => item.toLowerCase() !== clean.toLowerCase());
    storeRecent([clean, ...others].slice(0, MAX_RECENT));
  };

  const apply = value => {
    clearTimeout(timer.current);
    setText(value);
    onQuery(value);
  };
  const type = value => {
    setText(value);
    setHighlighted(-1);
    setOpen(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => onQuery(value), TYPING_DELAY);
  };

  const suggestions = useMemo(() => {
    const wanted = query.trim().toLowerCase();
    if (!wanted) return [];
    const found = [];
    for (const game of games) {
      if (game.game?.toLowerCase().includes(wanted)) found.push(game);
      if (found.length === MAX_SUGGESTIONS) break;
    }
    return found;
  }, [query, games]);

  const options = [
    ...suggestions.map(game => ({ game })),
    ...recent.slice(0, suggestions.length ? 4 : MAX_RECENT).map(value => ({ value })),
  ];

  const choose = option => {
    setOpen(false);
    inputRef.current?.blur();
    if (option.game) {
      remember(text);
      onOpenGame(option.game);
    } else {
      apply(option.value);
    }
  };

  const onKeyDown = event => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!options.length) return;
      event.preventDefault();
      setOpen(true);
      const step = event.key === "ArrowDown" ? 1 : -1;
      // -1 is the text itself
      const total = options.length + 1;
      setHighlighted(current => ((current + 1 + step + total) % total) - 1);
    } else if (event.key === "Enter") {
      if (open && options[highlighted]) {
        choose(options[highlighted]);
        return;
      }
      remember(text);
      apply(text);
      setOpen(false);
      inputRef.current?.blur();
    } else if (event.key === "Escape") {
      if (open) setOpen(false);
      else if (text) apply("");
    }
  };

  const optionClass = index =>
    cn(
      "flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-left text-sm text-foreground hover:bg-accent",
      highlighted === index && "bg-accent"
    );
  const heading = "px-3 pb-1 pt-2 text-xs font-medium text-muted-foreground";

  return (
    <div data-tour="search-input" className="relative">
      <div className="flex h-12 items-center rounded-xl border border-border/60 bg-card pr-4 shadow-sm transition-colors focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/20">
        <Search className="pointer-events-none ml-4 h-5 w-5 shrink-0 text-muted-foreground" />
        <Input
          ref={inputRef}
          role="combobox"
          aria-expanded={open && options.length > 0}
          aria-controls="search-suggestions"
          aria-activedescendant={
            highlighted >= 0 ? `search-option-${highlighted}` : undefined
          }
          aria-label={t("search.placeholder")}
          placeholder={t("search.placeholder")}
          value={text}
          onChange={event => type(event.target.value)}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
          className="h-full min-w-0 flex-1 border-0 px-3 text-base shadow-none focus-visible:ring-0"
        />
        {text && (
          <button
            type="button"
            onMouseDown={event => event.preventDefault()}
            onClick={() => {
              apply("");
              inputRef.current?.focus();
            }}
            aria-label={t("search.clearSearch")}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        )}
        {children && (
          <div className="ml-3 flex shrink-0 items-center border-l border-border/60 pl-4">
            {children}
          </div>
        )}
      </div>

      {open && options.length > 0 && (
        // Keeps focus in the input, so choosing something isn't cut off by its blur
        <div
          id="search-suggestions"
          role="listbox"
          onMouseDown={event => event.preventDefault()}
          className="absolute inset-x-0 top-full z-50 mt-2 max-h-[420px] overflow-y-auto rounded-xl border border-border/60 bg-popover p-1.5 shadow-xl shadow-black/10"
        >
          {options.map((option, index) => (
            <div key={option.game ? `game-${index}` : `recent-${option.value}`}>
              {index === 0 && suggestions.length > 0 && (
                <div className={heading}>{t("search.quickSearchResults")}</div>
              )}
              {index === suggestions.length && (
                <div className={heading}>{t("search.recentSearches")}</div>
              )}
              <div className="group relative">
                <div
                  id={`search-option-${index}`}
                  role="option"
                  aria-selected={highlighted === index}
                  onClick={() => choose(option)}
                  className={optionClass(index)}
                >
                  {option.game ? (
                    <>
                      <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {sanitizeText(option.game.game)}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {[
                          catalogSizeText(option.game, t),
                          formatLatestUpdate(option.game.latest_update),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </>
                  ) : (
                    <>
                      <Clock className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate pr-8">{option.value}</span>
                    </>
                  )}
                </div>
                {option.value && (
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => {
                      setHighlighted(-1);
                      storeRecent(recent.filter(item => item !== option.value));
                    }}
                    aria-label={t("search.removeRecent")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
