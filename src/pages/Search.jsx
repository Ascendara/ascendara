import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ExternalLink,
  LayoutGrid,
  Search as SearchIcon,
  Sparkles,
} from "lucide-react";
import GameContextMenu from "@/components/GameContextMenu";
import IndexInfoDialog from "@/components/IndexInfoDialog";
import BrowseCatalog from "@/components/search/BrowseCatalog";
import ForYou from "@/components/search/ForYou";
import SearchBar from "@/components/search/SearchBar";
import SearchWelcome from "@/components/search/SearchWelcome";
import { useLanguage } from "@/context/LanguageContext";
import { useSettings } from "@/context/SettingsContext";
import useForYou from "@/hooks/useForYou";
import useOpenGame from "@/hooks/useOpenGame";
import useSearchCatalog from "@/hooks/useSearchCatalog";
import useStableNavigate from "@/hooks/useStableNavigate";
import { blockGamePageNavigation } from "@/lib/gamePageAccess";
import { readPlayLater } from "@/lib/libraryCollection";
import { cn } from "@/lib/utils";

const VIEW_KEY = "search-view";
const STICKY_AFTER = 200;
const MENU_SIZE = { width: 260, height: 250 };

function togglePlayLater(game) {
  const saved = readPlayLater();
  const next = saved.some(item => item.game === game.game)
    ? saved.filter(item => item.game !== game.game)
    : [
        ...saved,
        {
          privateSource: game.privateSource,
          privateMetadata: game.privateMetadata,
          packageType: game.packageType,
          game: game.game,
          gameID: game.gameID,
          imgID: game.imgID,
          version: game.version,
          size: game.size,
          category: game.category,
          dlc: game.dlc,
          online: game.online,
          storyOnly: game.storyOnly,
          download_links: game.download_links,
          desc: game.desc,
          addedAt: Date.now(),
        },
      ];
  if (next.length < saved.length)
    localStorage.removeItem(`play-later-image-${game.game}`);
  localStorage.setItem("play-later-games", JSON.stringify(next));
  window.dispatchEvent(new CustomEvent("play-later-updated"));
}

function usePlayLater() {
  const [names, setNames] = useState(() => new Set());
  useEffect(() => {
    const load = () => setNames(new Set(readPlayLater().map(game => game.game)));
    load();
    window.addEventListener("play-later-updated", load);
    return () => window.removeEventListener("play-later-updated", load);
  }, []);
  return names;
}

// Shows a shortcut back to the search box once it has scrolled away
function useScrolledPast(containerRef, active) {
  const [past, setPast] = useState(false);
  useEffect(() => {
    const container = containerRef?.current;
    if (!active || !container) return;
    const update = () => setPast(container.scrollTop > STICKY_AFTER);
    update();
    container.addEventListener("scroll", update, { passive: true });
    return () => container.removeEventListener("scroll", update);
  }, [containerRef, active]);
  return past;
}

const Search = memo(({ scrollContainerRef, isVisible = true }) => {
  const { t } = useLanguage();
  const { settings } = useSettings();
  const navigate = useStableNavigate();
  const catalog = useSearchCatalog();
  const { games, shownGames, showMature, metadata, loading } = catalog;
  const inputRef = useRef(null);
  const playLater = usePlayLater();
  const [openGame, opening] = useOpenGame();
  const scrolledPast = useScrolledPast(scrollContainerRef, isVisible);
  const [menu, setMenu] = useState(null);

  const [query, setQuery] = useState(
    () => window.sessionStorage.getItem("searchQuery") || ""
  );
  const [view, setView] = useState(() =>
    localStorage.getItem(VIEW_KEY) === "browse" ? "browse" : "forYou"
  );
  useEffect(() => window.sessionStorage.setItem("searchQuery", query), [query]);

  const forYou = useForYou(games, showMature, isVisible);
  // Sources without genres have nothing to match a taste against
  const forYouAvailable = loading || forYou.supported;
  const searching = query.trim().length > 0;
  const shownView = searching || !forYouAvailable ? "browse" : view;

  const scrollToTop = useCallback(
    behavior => scrollContainerRef?.current?.scrollTo({ top: 0, behavior }),
    [scrollContainerRef]
  );
  const changeView = next => {
    setView(next);
    setQuery("");
    localStorage.setItem(VIEW_KEY, next);
    scrollToTop("auto");
  };
  const changeQuery = useCallback(
    value => {
      setQuery(value);
      scrollToTop("auto");
    },
    [scrollToTop]
  );

  const openMenu = useCallback((event, game) => {
    event.preventDefault();
    event.stopPropagation();
    const { clientX: x, clientY: y } = event;
    const { innerWidth, innerHeight } = window;
    const fits = y + MENU_SIZE.height <= innerHeight;
    setMenu({
      game,
      position: {
        x: Math.max(0, Math.min(x, innerWidth - MENU_SIZE.width)),
        y: fits ? y : Math.max(0, y - MENU_SIZE.height),
      },
    });
  }, []);
  const goToDownload = (game, autoStart) => {
    if (blockGamePageNavigation(settings, t)) return;
    navigate("/download", {
      state: { gameData: game, ...(autoStart && { autoStart: true }) },
    });
  };

  const views = useMemo(
    () => [
      ["forYou", Sparkles, t("search.views.forYou")],
      ["browse", LayoutGrid, t("search.views.browse")],
    ],
    [t]
  );

  return (
    <div className="flex flex-col bg-background">
      <GameContextMenu
        isOpen={Boolean(menu)}
        onClose={() => setMenu(null)}
        position={menu?.position}
        game={menu?.game}
        onDownload={openGame}
        onStartDownload={game => goToDownload(game, true)}
        onReadMore={game => goToDownload(game)}
        onPlayLater={togglePlayLater}
        isPlayLater={Boolean(menu && playLater.has(menu.game.game))}
      />
      <SearchWelcome
        ready={isVisible && !loading && forYou.ready && forYou.supported}
        feed={forYou.feed}
        onForYou={() => changeView("forYou")}
        onBrowse={() => changeView("browse")}
      />

      <button
        type="button"
        tabIndex={scrolledPast ? 0 : -1}
        aria-hidden={!scrolledPast}
        onClick={() => {
          scrollToTop("smooth");
          inputRef.current?.focus({ preventScroll: true });
        }}
        className={cn(
          "fixed left-1/2 z-40 flex min-w-[280px] -translate-x-1/2 items-center gap-3 rounded-full border border-border/50 bg-background/80 px-6 py-2.5 text-sm text-muted-foreground shadow-lg backdrop-blur-md transition-all duration-300 ease-out hover:border-border hover:bg-background/90",
          scrolledPast
            ? "top-4 opacity-100"
            : "pointer-events-none top-0 -translate-y-full opacity-0"
        )}
      >
        <SearchIcon className="h-4 w-4" />
        <span className="max-w-[320px] truncate">{query || t("search.placeholder")}</span>
      </button>

      <div className="flex-1 p-8 pb-24">
        <div className="mx-auto max-w-[1400px] space-y-6">
          {metadata && !metadata.local && (
            <div className="flex items-center gap-2 rounded-lg border border-yellow-500/30 bg-yellow-500/10 px-3 py-2 text-sm text-yellow-600 dark:text-yellow-400">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{t("search.usinganApiWarning")}</span>
              <button
                type="button"
                className="inline-flex shrink-0 items-center text-xs text-primary hover:underline"
                onClick={() =>
                  window.electron.openURL(
                    "https://ascendara.app/docs/downloads/external-sources"
                  )
                }
              >
                {t("common.learnMore")}
                <ExternalLink className="ml-1 h-3 w-3" />
              </button>
            </div>
          )}
          {catalog.indexUpdating && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-lg border border-yellow-500/30 bg-yellow-500/10 px-3 py-2 text-sm text-yellow-600 dark:text-yellow-400"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {t("search.indexUpdating")}
            </div>
          )}

          <div className="flex flex-col gap-3 md:flex-row md:items-center">
            <div className="min-w-0 flex-1">
              <SearchBar
                inputRef={inputRef}
                query={query}
                onQuery={changeQuery}
                games={shownGames}
                onOpenGame={openGame}
              >
                {metadata && (
                  <div
                    data-tour="search-indexed"
                    className="flex items-center gap-2 text-sm text-muted-foreground"
                  >
                    <span className="hidden tabular-nums lg:inline">
                      {(Number(metadata.games) || games.length).toLocaleString()}{" "}
                      {t("search.gamesIndexed")}
                    </span>
                    <IndexInfoDialog
                      metadata={metadata}
                      games={games}
                      lastRefreshTime={catalog.lastRefreshTime}
                      onOpenSettings={() =>
                        navigate("/settings", { state: { scrollTo: "game-index" } })
                      }
                    />
                  </div>
                )}
              </SearchBar>
            </div>
            {forYouAvailable && (
              <div
                data-tour="search-views"
                role="group"
                aria-label={t("search.views.label")}
                className="flex h-12 shrink-0 gap-1 rounded-xl border border-border/60 bg-card p-1 shadow-sm"
              >
                {views.map(([id, Icon, label]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={shownView === id}
                    onClick={() => changeView(id)}
                    className={cn(
                      "press-sm flex flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-4 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                      shownView === id
                        ? "bg-primary/10 text-primary"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    <Icon className="h-4 w-4" />
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {shownView === "forYou" ? (
            <ForYou
              forYou={forYou}
              games={shownGames}
              loading={loading}
              showMature={showMature}
              active={isVisible}
              playLater={playLater}
              opening={opening}
              onOpenGame={openGame}
              onSave={togglePlayLater}
              onContextMenu={openMenu}
              onBrowse={() => changeView("browse")}
              onStart={() => scrollToTop("auto")}
            />
          ) : (
            <BrowseCatalog
              games={shownGames}
              query={query}
              loading={loading}
              limited={catalog.limited}
              keepOrder={catalog.keepOrder}
              showMature={showMature}
              active={isVisible}
              onOpenGame={openGame}
              onContextMenu={openMenu}
            />
          )}
        </div>
      </div>
    </div>
  );
});

export default Search;
