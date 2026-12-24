import { memo, useDeferredValue, useEffect, useMemo, useState } from "react";
import { ArrowDownUp, Gamepad2, Gift, Link2, SlidersHorizontal } from "lucide-react";
import AddDownloadDialog from "@/components/AddDownloadDialog";
import GameCard from "@/components/GameCard";
import FeaturedGameCard from "@/components/search/FeaturedGameCard";
import FilterPill from "@/components/search/FilterPill";
import LoadingDots from "@/components/search/LoadingDots";
import ViewHeader from "@/components/search/ViewHeader";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { API_URL } from "@/config/api";
import { useLanguage } from "@/context/LanguageContext";
import { useGameViews } from "@/hooks/useGameViews";
import useIncrementalList from "@/hooks/useIncrementalList";
import { filterCatalog, MAX_SIZE_GB, SORT_KEYS } from "@/lib/catalogSearch";
import { isMatureCategory } from "@/lib/matureContent";

const SORT_LABELS = {
  weight: "search.mostPopular",
  "weight-asc": "search.leastPopular",
  "latest_update-desc": "search.mostRecentlyUpdated",
  name: "search.alphabeticalAZ",
  "name-desc": "search.alphabeticalZA",
};

function readFilters() {
  const read = key => window.sessionStorage.getItem(key);
  let categories = [];
  try {
    const saved = JSON.parse(read("selectedCategories") || "[]");
    if (Array.isArray(saved)) categories = saved;
  } catch {
    // Start without categories
  }
  return {
    categories,
    sort: SORT_KEYS.includes(read("selectedSort")) ? read("selectedSort") : "weight",
    dlc: read("showDLC") === "true",
    online: read("showOnline") === "true",
    maxSize: parseInt(read("maxSize")) || MAX_SIZE_GB,
  };
}

const gameKey = game => game.imgID || game.id || `${game.game}-${game.version}`;

const CatalogCard = memo(function CatalogCard({ game, onContextMenu, trackViews }) {
  const [viewRef, viewCount] = useGameViews(
    game.gameID,
    trackViews && !game.privateSource
  );
  return (
    <div
      ref={viewRef}
      className="h-full"
      data-game-name={game.game}
      onContextMenu={event => onContextMenu(event, game)}
    >
      <GameCard game={game} viewCount={viewCount} />
    </div>
  );
});

/** The whole catalog: sort, filters and the grid of games. */
export default function BrowseCatalog({
  games,
  query,
  loading,
  limited,
  keepOrder,
  showMature,
  active,
  onOpenGame,
  onContextMenu,
}) {
  const { t } = useLanguage();
  const [filters, setFilters] = useState(readFilters);
  const [featuredId, setFeaturedId] = useState(null);
  const [addOpen, setAddOpen] = useState(false);
  const change = patch => setFilters(current => ({ ...current, ...patch }));

  useEffect(() => {
    fetch(`${API_URL}/json/featured-game`)
      .then(res => res.json())
      .then(data => data?.gameId && setFeaturedId(data.gameId))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const { sessionStorage } = window;
    sessionStorage.setItem("selectedCategories", JSON.stringify(filters.categories));
    sessionStorage.setItem("selectedSort", filters.sort);
    sessionStorage.setItem("showDLC", String(filters.dlc));
    sessionStorage.setItem("showOnline", String(filters.online));
    sessionStorage.setItem("maxSize", String(filters.maxSize));
  }, [filters]);

  const categories = useMemo(() => {
    const counts = new Map();
    for (const game of games)
      for (const category of game.category || [])
        if (showMature || !isMatureCategory(category))
          counts.set(category, (counts.get(category) || 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]).map(([category]) => category);
  }, [games, showMature]);

  // Mature genres picked before the setting was turned off no longer count
  const selected = useMemo(
    () => filters.categories.filter(item => showMature || !isMatureCategory(item)),
    [filters.categories, showMature]
  );

  const criteria = useMemo(
    () => ({
      ...filters,
      categories: selected,
      query,
      sort: keepOrder ? null : filters.sort,
    }),
    [filters, selected, query, keepOrder]
  );
  // Lets the pills and slider answer before thousands of games are filtered
  const deferred = useDeferredValue(criteria);
  const found = useMemo(() => filterCatalog(games, deferred), [games, deferred]);

  const featured = useMemo(
    () =>
      deferred.query.trim() || !featuredId
        ? null
        : found.find(game => game.gameID === featuredId) || null,
    [found, featuredId, deferred.query]
  );
  const rest = useMemo(
    () => (featured ? found.filter(game => game !== featured) : found),
    [found, featured]
  );
  const { shown, hasMore, endRef } = useIncrementalList(rest, deferred, active);

  const extras =
    Number(filters.dlc) + Number(filters.online) + Number(filters.maxSize < MAX_SIZE_GB);
  const filtered = extras > 0 || selected.length > 0;
  const clear = () =>
    change({ categories: [], dlc: false, online: false, maxSize: MAX_SIZE_GB });

  return (
    <div className="space-y-6">
      <div data-tour="search-filters" className="space-y-6">
        <ViewHeader
          title={t(query.trim() ? "search.resultsTitle" : "search.views.browse")}
          subtitle={
            !loading &&
            (query.trim()
              ? t("search.resultsFor", {
                  count: found.length,
                  formatted: found.length.toLocaleString(),
                  query: query.trim(),
                })
              : t("search.gamesShown", {
                  count: found.length,
                  formatted: found.length.toLocaleString(),
                }))
          }
        >
          {filtered && (
            <Button variant="ghost" onClick={clear}>
              {t("search.clearFilters")}
            </Button>
          )}
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" className="gap-2 bg-card">
                <SlidersHorizontal className="h-4 w-4" />
                {t("search.filters")}
                {extras > 0 && (
                  <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-xs text-secondary">
                    {extras}
                  </span>
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="space-y-4">
              {[
                ["dlc", Gift, "search.showDLC"],
                ["online", Gamepad2, "search.showOnline"],
              ].map(([key, Icon, label]) => (
                <label
                  key={key}
                  className="flex cursor-pointer items-center gap-2 text-sm font-medium"
                >
                  <Icon className="h-4 w-4 text-primary" />
                  <span className="flex-1">{t(label)}</span>
                  <Switch
                    checked={filters[key]}
                    onCheckedChange={value => change({ [key]: value })}
                  />
                </label>
              ))}
              <div className="space-y-3 border-t border-border/60 pt-4">
                <div className="flex items-center justify-between text-sm font-medium">
                  {t("search.maxGameSize")}
                  <span className="tabular-nums text-primary">
                    {filters.maxSize >= MAX_SIZE_GB
                      ? t("search.anySize")
                      : `≤ ${filters.maxSize} GB`}
                  </span>
                </div>
                <Slider
                  aria-label={t("search.maxGameSize")}
                  min={5}
                  max={MAX_SIZE_GB}
                  step={5}
                  value={[filters.maxSize]}
                  onValueChange={([maxSize]) => change({ maxSize })}
                />
              </div>
            </PopoverContent>
          </Popover>
          <Select
            value={filters.sort}
            onValueChange={sort => change({ sort })}
            disabled={limited}
          >
            <SelectTrigger
              className="h-10 w-auto min-w-[190px] bg-card [&>span]:flex-1"
              aria-label={t("search.sortBy")}
            >
              <ArrowDownUp className="h-4 w-4 shrink-0 text-muted-foreground" />
              <SelectValue className="flex-1" />
            </SelectTrigger>
            <SelectContent>
              {SORT_KEYS.map(key => (
                <SelectItem key={key} value={key}>
                  {t(SORT_LABELS[key])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </ViewHeader>

        {categories.length > 0 && (
          <div
            role="group"
            aria-label={t("search.categories")}
            className="flex flex-wrap gap-2"
          >
            {categories.map(category => {
              const on = selected.includes(category);
              return (
                <FilterPill
                  key={category}
                  active={on}
                  onClick={() =>
                    change({
                      categories: on
                        ? selected.filter(item => item !== category)
                        : [...selected, category],
                    })
                  }
                >
                  {category}
                </FilterPill>
              );
            })}
          </div>
        )}
      </div>

      {loading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
          {[...Array(8)].map((_, index) => (
            <div key={index} className="h-[340px] animate-pulse rounded-lg bg-card" />
          ))}
        </div>
      ) : found.length === 0 ? (
        <div className="flex flex-col items-center gap-3 py-16 text-center">
          <p className="text-lg font-semibold text-foreground">{t("search.noResults")}</p>
          <p className="max-w-md text-sm text-muted-foreground">
            {t("search.addLinkHint")}
          </p>
          <div className="mt-1 flex gap-2">
            {filtered && (
              <Button variant="outline" onClick={clear}>
                {t("search.clearFilters")}
              </Button>
            )}
            <Button variant="outline" className="gap-2" onClick={() => setAddOpen(true)}>
              <Link2 className="h-4 w-4" />
              {t("search.addLink")}
            </Button>
          </div>
          <AddDownloadDialog
            open={addOpen}
            onOpenChange={setAddOpen}
            initialName={query.trim()}
          />
        </div>
      ) : (
        <>
          <div
            data-tour="search-results"
            className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4"
          >
            {featured && (
              <FeaturedGameCard
                key={`${gameKey(featured)}-featured`}
                game={featured}
                onDownload={overrides => onOpenGame({ ...featured, ...overrides })}
                onContextMenu={onContextMenu}
                trackViews={!limited}
              />
            )}
            {shown.map(game => (
              <CatalogCard
                key={gameKey(game)}
                game={game}
                onContextMenu={onContextMenu}
                trackViews={!limited}
              />
            ))}
          </div>
          {hasMore && <LoadingDots ref={endRef} />}
        </>
      )}
    </div>
  );
}
