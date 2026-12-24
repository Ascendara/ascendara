import { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import { isMatureGame } from "@/lib/matureContent";
import { buildCatalogModel, buildTasteProfile, recommend } from "@/lib/tasteEngine";
import {
  applySources,
  loadTasteSignals,
  readTaste,
  withFeedback,
  writeTaste,
} from "@/services/games/tasteService";

const FILTERS_KEY = "for-you-filters";
const DEFAULT_FILTERS = { mood: null, genres: [], similarTo: null, adventure: 0.2 };
const NO_PINS = [];

function readFilters() {
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(FILTERS_KEY) || "{}");
    return {
      ...DEFAULT_FILTERS,
      ...saved,
      genres: Array.isArray(saved.genres) ? saved.genres : [],
    };
  } catch {
    return DEFAULT_FILTERS;
  }
}

/**
 * The For You page's data: the taste profile, the ranked games and the ways to
 * change either.
 * @param {object[]} games the full catalog
 * @param {boolean} active whether the page is on screen
 */
export default function useForYou(games, showMature, active) {
  const [taste, setTaste] = useState(readTaste);
  const [signals, setSignals] = useState(null);
  const [filters, setFilters] = useState(readFilters);
  // Cards up to the one just rated keep their place while the rest re-rank
  const [pins, setPins] = useState(NO_PINS);

  const model = useMemo(() => buildCatalogModel(games), [games]);

  // Read again on every visit, so new installs and playtime count
  useEffect(() => {
    if (!active) return;
    let current = true;
    loadTasteSignals()
      .catch(error => {
        console.error("[ForYou] Could not read the library:", error);
        return [];
      })
      .then(found => {
        if (!current) return;
        // The same library keeps the same list, so nothing re-ranks for no reason
        setSignals(previous =>
          previous && JSON.stringify(previous) === JSON.stringify(found)
            ? previous
            : found
        );
      });
    return () => {
      current = false;
    };
  }, [active]);

  useEffect(() => {
    window.sessionStorage.setItem(FILTERS_KEY, JSON.stringify(filters));
  }, [filters]);

  const profile = useMemo(
    () =>
      signals && buildTasteProfile(model, applySources(signals, taste.sources), taste),
    [model, signals, taste]
  );

  // The slider and pills respond at once; the ranking follows
  const deferredFilters = useDeferredValue(filters);
  const ranked = useMemo(() => {
    if (!profile || !model.supported) return [];
    return recommend(model, profile, {
      ...deferredFilters,
      allow: game => showMature || !isMatureGame(game),
    });
  }, [model, profile, deferredFilters, showMature]);

  const feed = useMemo(() => {
    if (!pins.length) return ranked;
    const byKey = new Map(ranked.map(item => [item.key, item]));
    const kept = pins.map(key => byKey.get(key)).filter(Boolean);
    const placed = new Set(kept.map(item => item.key));
    return [...kept, ...ranked.filter(item => !placed.has(item.key))];
  }, [ranked, pins]);

  const saveTaste = useCallback(next => {
    writeTaste(next);
    setTaste(next);
  }, []);

  const changeTaste = useCallback(
    next => {
      setPins(NO_PINS);
      saveTaste(next);
    },
    [saveTaste]
  );

  const changeFilters = useCallback(patch => {
    setPins(NO_PINS);
    setFilters(current => ({ ...current, ...patch }));
  }, []);

  /** Rate a game; returns a function that takes the rating back. */
  const rate = useCallback(
    (game, kind) => {
      const index = feed.findIndex(item => item.game === game);
      if (index >= 0) setPins(feed.slice(0, index + 1).map(item => item.key));
      saveTaste(withFeedback(taste, game, kind));
      return () => saveTaste(taste);
    },
    [feed, taste, saveTaste]
  );

  return {
    ready: Boolean(profile),
    supported: model.supported,
    model,
    profile,
    signals,
    taste,
    changeTaste,
    rate,
    filters,
    listKey: deferredFilters,
    changeFilters,
    resetFilters: () => changeFilters({ mood: null, genres: [], similarTo: null }),
    feed,
  };
}
