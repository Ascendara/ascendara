import { useEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { useLanguage } from "@/context/LanguageContext";
import { buildSettingsIndex, searchSettings } from "@/lib/settingsSearch";
import { cn } from "@/lib/utils";

const LISTBOX_ID = "settings-search-results";

// Finds a setting in any category; picking one hands it back to open and highlight
export default function SettingsSearch({ categories, platform, onSelect }) {
  const { t } = useLanguage();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);

  const hasQuery = query.trim() !== "";
  const results = useMemo(
    () =>
      hasQuery
        ? searchSettings(buildSettingsIndex({ t, categories, platform }), query)
        : [],
    [hasQuery, query, t, categories, platform]
  );
  const showResults = open && hasQuery;
  const selected = Math.min(selectedIndex, results.length - 1);

  useEffect(() => {
    listRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const updateQuery = value => {
    setQuery(value);
    setSelectedIndex(0);
    setOpen(true);
  };

  const select = result => {
    updateQuery("");
    setOpen(false);
    inputRef.current?.blur();
    onSelect(result);
  };

  const handleKeyDown = event => {
    // Enter and the arrows belong to the input method while it is composing
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && query) {
      event.preventDefault();
      event.stopPropagation();
      updateQuery("");
    } else if (results.length === 0) {
      return;
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setOpen(true);
      setSelectedIndex((selected + step + results.length) % results.length);
    } else if (event.key === "Enter" && showResults) {
      event.preventDefault();
      select(results[selected]);
    }
  };

  const label = t("globalSearch.placeholder.settings");

  return (
    <div
      role="search"
      className="relative order-last w-full lg:order-none lg:w-auto lg:min-w-48 lg:max-w-sm lg:flex-1"
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={inputRef}
        value={query}
        onChange={event => updateQuery(event.target.value)}
        onFocus={() => setOpen(true)}
        onKeyDown={handleKeyDown}
        placeholder={label}
        aria-label={label}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showResults}
        aria-controls={LISTBOX_ID}
        aria-activedescendant={
          showResults && results.length > 0 ? `${LISTBOX_ID}-${selected}` : undefined
        }
        autoComplete="off"
        spellCheck={false}
        className="px-9"
      />
      {query && (
        <button
          type="button"
          onClick={() => {
            updateQuery("");
            inputRef.current?.focus();
          }}
          aria-label={t("common.clear")}
          className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}

      {showResults && (
        <div
          // Keep focus in the input so a click or scrollbar drag doesn't close the list
          onMouseDown={event => event.preventDefault()}
          className="absolute left-0 top-full z-30 mt-2 max-h-[min(60vh,26rem)] w-full min-w-72 overflow-y-auto rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-xl"
        >
          <div id={LISTBOX_ID} ref={listRef} role="listbox" aria-label={label}>
            {results.map((result, index) => {
              const Icon = result.category.icon;
              const isSelected = index === selected;
              return (
                <div
                  key={result.id}
                  id={`${LISTBOX_ID}-${index}`}
                  role="option"
                  aria-selected={isSelected}
                  onMouseMove={() => setSelectedIndex(index)}
                  onClick={() => select(result)}
                  className={cn(
                    "flex cursor-pointer items-start gap-3 rounded-lg px-3 py-2",
                    isSelected && "bg-accent text-accent-foreground"
                  )}
                >
                  <Icon className="mt-0.5 h-4 w-4 shrink-0 opacity-70" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="truncate text-sm font-medium">{result.title}</span>
                      <span className="shrink-0 text-xs opacity-60">
                        {result.category.title}
                      </span>
                    </div>
                    <p className="truncate text-xs opacity-70">{result.description}</p>
                  </div>
                </div>
              );
            })}
          </div>
          {results.length === 0 && (
            <div role="status" className="px-3 py-6 text-center">
              <p className="text-sm">{t("globalSearch.noResults")}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {t("globalSearch.tryDifferent")}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
