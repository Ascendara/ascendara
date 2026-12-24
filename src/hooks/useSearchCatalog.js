import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSettings } from "@/context/SettingsContext";
import { usesOfficialIndex } from "@/lib/combinedSources";
import { filterMatureGames } from "@/lib/matureContent";
import { getCurrentStatus, subscribeToStatus } from "@/services/app/serverStatus";
import gameService from "@/services/games/gameService";
import verifiedGamesService from "@/services/games/verifiedGamesService";

const isUpdating = status => status?.api?.data?.status === "updatingIndex";

/** The game catalog the Search page shows, reloaded whenever the index changes. */
export default function useSearchCatalog() {
  const { settings: liveSettings } = useSettings();
  const [games, setGames] = useState([]);
  const [metadata, setMetadata] = useState(null);
  const [settings, setSettings] = useState({});
  const [loading, setLoading] = useState(true);
  const [lastRefreshTime, setLastRefreshTime] = useState(null);
  const [indexUpdating, setIndexUpdating] = useState(() =>
    isUpdating(getCurrentStatus())
  );
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    setLoading(true);
    try {
      const [response, currentSettings] = await Promise.all([
        gameService.getAllGames(),
        window.electron.getSettings(),
      ]);
      if (id !== request.current) return;
      if (currentSettings) setSettings(currentSettings);
      setGames(response.games || []);
      setMetadata(response.metadata);
    } catch (error) {
      console.error("Error loading games:", error);
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    verifiedGamesService.loadVerifiedGames().catch(error => {
      console.error("Failed to load verified games:", error);
    });
    const reload = () => {
      gameService.clearMemoryCache();
      setGames([]);
      setMetadata(null);
      load();
    };
    window.addEventListener("index-refreshed", reload);
    return () => window.removeEventListener("index-refreshed", reload);
  }, [load]);

  useEffect(() => subscribeToStatus(status => setIndexUpdating(isUpdating(status))), []);

  useEffect(() => {
    if (!metadata?.local || !settings.localIndex) return;
    window.electron
      .getLocalRefreshProgress?.(settings.localIndex)
      .then(progress => {
        if (progress?.lastSuccessfulTimestamp)
          setLastRefreshTime(new Date(progress.lastSuccessfulTimestamp * 1000));
      })
      .catch(error => console.error("Error checking index age:", error));
  }, [metadata, settings.localIndex]);

  // Read live so the toggle applies while this page stays mounted
  const showMature = Boolean(liveSettings?.seeInappropriateContent);
  const shownGames = useMemo(
    () => filterMatureGames(games, showMature),
    [games, showMature]
  );

  // Combined sources keep the official index, so its filters still apply. Custom
  // sources have no popularity or categories to sort and filter by.
  const limited =
    settings.gameSource === "fitgirl" ||
    !usesOfficialIndex(settings) ||
    metadata?.customSource === true;

  return {
    games,
    shownGames,
    showMature,
    metadata,
    loading,
    lastRefreshTime,
    indexUpdating,
    limited,
    keepOrder: settings.gameSource === "fitgirl",
  };
}
