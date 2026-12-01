import { useCallback, useEffect, useState } from "react";

/**
 * Finds a Playnite library on this PC and moves the chosen parts over.
 * data is null until the first check, then
 * { found, running, games, notLaunchable, playtimeGames }.
 * result is { games: { imported, skipped, failed } | null,
 * playtime: { updated, skipped } | null, failed }.
 */
export function usePlayniteImport() {
  const [data, setData] = useState(null);
  // A recheck keeps the last data so the UI around it doesn't change meanwhile
  const [checking, setChecking] = useState(true);
  const [choices, setChoices] = useState({ games: true, playtime: true });
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState(null);

  const detect = useCallback(async () => {
    setChecking(true);
    setResult(null);
    try {
      setData((await window.electron.detectPlayniteData()) || { found: false });
    } catch {
      setData({ found: false });
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    detect();
  }, [detect]);

  const counts = {
    games: data?.games?.length || 0,
    playtime: data?.playtimeGames || 0,
  };
  const hasData = counts.games > 0 || counts.playtime > 0;
  const canImport =
    !importing &&
    !checking &&
    ((choices.games && counts.games > 0) || (choices.playtime && counts.playtime > 0));

  const toggle = (id, value) =>
    setChoices(current => ({ ...current, [id]: value ?? !current[id] }));

  const runImport = async () => {
    setImporting(true);
    try {
      const outcome = await window.electron.importPlaynite({
        games: choices.games && counts.games > 0,
        playtime: choices.playtime && counts.playtime > 0,
      });
      if (outcome?.error === "playniteRunning") {
        // Playnite was opened after the check; ask again once it's closed
        setData({ found: true, running: true });
        return;
      }
      setResult({
        games: outcome?.games || null,
        playtime: outcome?.playtime || null,
        failed: !outcome?.success || Boolean(outcome?.playtime?.failed),
      });
    } catch (error) {
      console.error("Playnite import failed:", error);
      setResult({ games: null, playtime: null, failed: true });
    } finally {
      setImporting(false);
    }
  };

  return {
    data,
    checking,
    counts,
    hasData,
    choices,
    toggle,
    importing,
    canImport,
    result,
    detect,
    runImport,
  };
}
