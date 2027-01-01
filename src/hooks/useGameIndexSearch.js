import { useEffect, useRef, useState } from "react";
import { useSearch } from "@/context/SearchContext";
import gameService from "@/services/games/gameService";
import { useSettings } from "@/context/SettingsContext";
import { filterMatureGames } from "@/lib/matureContent";

export function buildSearchableIndexGames(games, showMature) {
  // Mature games only show when the setting allows them
  const filtered = filterMatureGames(Array.isArray(games) ? games : [], showMature);

  return filtered.map(game => ({
    id: game.gameID || game.game,
    type: "index",
    label: game.game,
    description: game.description || "Available for download",
    keywords: [
      game.game,
      ...(game.tags || []),
      game.online ? "online" : "",
      game.singlePlayer ? "singleplayer" : "",
    ].filter(Boolean),
    badge: game.online ? "Online" : null,
    onSelect: navigate => {
      navigate("/download", {
        state: {
          gameData: game,
        },
      });
    },
  }));
}

export const useGameIndexSearch = () => {
  const { isOpen, searchContext, registerSearchable, unregisterSearchable } = useSearch();
  const [isLoading, setIsLoading] = useState(false);
  const [indexVersion, setIndexVersion] = useState(0);
  const { settings } = useSettings();
  const showMature = Boolean(settings?.seeInappropriateContent);
  const loadedKeyRef = useRef(null);
  const shouldLoadIndex =
    isOpen && (!searchContext || searchContext === "global" || searchContext === "index");

  // Track background index refreshes even while the search palette is closed so
  // the next open reloads fresh entries instead of serving stale data.
  useEffect(() => {
    const handleIndexRefreshed = () => {
      gameService.clearMemoryCache();
      loadedKeyRef.current = null;
      unregisterSearchable("index");
      setIndexVersion(version => version + 1);
    };
    window.addEventListener("index-refreshed", handleIndexRefreshed);
    return () => window.removeEventListener("index-refreshed", handleIndexRefreshed);
  }, [unregisterSearchable]);

  // Defer loading and mapping the full catalog until global/index search opens.
  useEffect(() => {
    const targetKey = `${indexVersion}:${showMature}`;
    if (!shouldLoadIndex) {
      setIsLoading(false);
      if (loadedKeyRef.current && loadedKeyRef.current !== targetKey) {
        loadedKeyRef.current = null;
        unregisterSearchable("index");
      }
      return undefined;
    }
    if (loadedKeyRef.current === targetKey) return undefined;

    let isMounted = true;

    const loadGameIndex = async () => {
      setIsLoading(true);
      try {
        const gamesData = await gameService.getAllGames();

        if (!isMounted) return;

        const searchableGames = buildSearchableIndexGames(
          gamesData?.games || [],
          showMature
        );

        registerSearchable("index", searchableGames);
        loadedKeyRef.current = targetKey;
      } catch (error) {
        console.error("Error loading game index for search:", error);
      } finally {
        if (isMounted) {
          setIsLoading(false);
        }
      }
    };

    loadGameIndex();

    return () => {
      isMounted = false;
    };
  }, [
    shouldLoadIndex,
    indexVersion,
    showMature,
    registerSearchable,
    unregisterSearchable,
  ]);

  useEffect(() => () => unregisterSearchable("index"), [unregisterSearchable]);

  return { isLoading };
};
