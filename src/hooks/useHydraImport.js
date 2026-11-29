import { useCallback, useEffect, useState } from "react";
import { useSettings } from "@/context/SettingsContext";

/**
 * Finds Hydra Launcher data on this PC and moves the chosen parts over.
 * data is null until the first check, then { found, running, games, notInstalled, sources }.
 * result is { games: { imported, skipped, failed } | null, sources: number | null, failed }.
 */
export function useHydraImport() {
  const { updateSetting } = useSettings();
  const [data, setData] = useState(null);
  // A recheck keeps the last data so the UI around it doesn't change meanwhile
  const [checking, setChecking] = useState(true);
  const [choices, setChoices] = useState({ games: true, sources: true });
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState(null);

  const detect = useCallback(async () => {
    setChecking(true);
    setResult(null);
    try {
      setData((await window.electron.detectHydraData()) || { found: false });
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
    sources: data?.sources?.length || 0,
  };
  const hasData = counts.games > 0 || counts.sources > 0;
  const canImport =
    !importing &&
    !checking &&
    ((choices.games && counts.games > 0) || (choices.sources && counts.sources > 0));

  const toggle = (id, value) =>
    setChoices(current => ({ ...current, [id]: value ?? !current[id] }));

  const runImport = async () => {
    setImporting(true);
    const next = { games: null, sources: null, failed: false };
    try {
      if (choices.games && counts.games) {
        const games = await window.electron.importHydraGames();
        if (games?.error === "hydraRunning") {
          // Hydra was opened after the check; ask again once it's closed
          setData({ found: true, running: true });
          return;
        }
        if (games?.success) next.games = games;
        else next.failed = true;
      }
      if (choices.sources && counts.sources) {
        const current = (await window.electron.getSettings())?.customSourcesLibrary || [];
        const saved = new Set(current.map(source => source?.url));
        const added = data.sources
          .filter(source => !saved.has(source.url))
          .map(source => ({
            ...source,
            description: "",
            status: [],
            rating: null,
            addedDate: null,
            topDownloadOption: null,
            lastUsed: Date.now(),
          }));
        await updateSetting("customSourcesLibrary", [...added, ...current]);
        next.sources = added.length;
      }
      setResult(next);
    } catch (error) {
      console.error("Hydra import failed:", error);
      setResult({ ...next, failed: true });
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
