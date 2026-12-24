import { useEffect, useMemo, useState } from "react";
import { isMatureGame } from "@/lib/matureContent";
import { displayPlayTime, lastPlayedTime } from "@/lib/playTime";
import { readPlayLater } from "@/lib/libraryCollection";
import {
  buildCatalogModel,
  buildTasteProfile,
  recommend,
  tasteKey,
} from "@/lib/tasteEngine";
import { pickSpotlight } from "@/lib/spotlight";
import { newerVersions, planTonight } from "@/lib/tonight";
import { applySources, loadTasteSignals, readTaste } from "@/services/games/tasteService";
import recentGamesService from "@/services/library/recentGamesService";

const FEED_DEPTH = 60;

// Kept between visits, so coming back to Home shows the finished section at once
let cached = null;

const whenIdle = run => {
  if (!window.requestIdleCallback) {
    const timer = setTimeout(run, 200);
    return () => clearTimeout(timer);
  }
  const id = window.requestIdleCallback(run, { timeout: 1500 });
  return () => window.cancelIdleCallback(id);
};

const isDownloading = ({ downloadingData: state }) =>
  Boolean(state?.downloading || state?.extracting || state?.updating || state?.verifying);

function describeLibrary(installed, model, skip) {
  const recent = new Map(
    recentGamesService.getRecentGames().map(game => [game.game, game.lastPlayed])
  );
  const seen = new Set();
  return installed.flatMap(item => {
    const game = { ...item, game: item.game || item.name };
    const key = tasteKey(game);
    if (!key || seen.has(key) || skip.has(key) || item._isDeleted || isDownloading(item))
      return [];
    seen.add(key);
    const entry = model.byKey.get(key)?.game;
    return {
      ...game,
      imgID: game.imgID || entry?.imgID,
      category: game.category?.length ? game.category : entry?.category,
      size: game.size || entry?.size,
      playedAt: Math.max(
        lastPlayedTime(game),
        lastPlayedTime({ lastPlayed: recent.get(game.game) })
      ),
      totalTime: displayPlayTime(game) || 0,
    };
  });
}

/**
 * Everything on Home that depends on the person: the games at the top, what to
 * play in the time available, and which installed games have a newer version.
 * @param {object[]} games the catalog, without mature games unless allowed
 * @param {object[]} installed library entries, custom ones with `isCustom`
 */
export default function useTonight(games, installed, showMature, minutes) {
  const [base, setBase] = useState(() => (cached?.games === games ? cached : null));
  const [saved, setSaved] = useState(readPlayLater);

  useEffect(() => {
    const load = () => setSaved(readPlayLater());
    window.addEventListener("play-later-updated", load);
    return () => window.removeEventListener("play-later-updated", load);
  }, []);

  useEffect(() => {
    let active = true;
    // Reading the whole catalog can wait until the page above has painted
    const cancel = whenIdle(async () => {
      try {
        const model = cached?.games === games ? cached.model : buildCatalogModel(games);
        const signals = await loadTasteSignals();
        if (!active) return;
        const taste = readTaste();
        const profile = buildTasteProfile(
          model,
          applySources(signals, taste.sources),
          taste
        );
        let feed = model.supported
          ? recommend(model, profile, {
              allow: game => showMature || !isMatureGame(game),
            })
          : [];
        const popularity = key => model.byKey.get(key)?.popularity || 0;
        // Without a taste to go on, what everyone plays is the honest suggestion
        if (profile.empty) {
          feed = feed
            .sort((a, b) => popularity(b.key) - popularity(a.key))
            .map(item => ({ ...item, reason: { type: "popular" } }));
        }
        const skip = new Set([...taste.excluded, ...taste.dislikes.map(tasteKey)]);
        let spotlight = pickSpotlight({
          feed,
          popularity,
          games,
          keyOf: tasteKey,
          skip: new Set([...skip, ...signals.map(tasteKey)]),
        });
        // The same picks as before keep the slideshow where it is
        const sameKeys = items => items?.map(item => item.key).join("|");
        if (sameKeys(cached?.spotlight) === sameKeys(spotlight) && cached.games === games)
          spotlight = cached.spotlight;
        // Shown at the top already, so not suggested again further down
        const featured = new Set(spotlight.map(item => item.key));
        feed = feed.filter(item => !featured.has(item.key)).slice(0, FEED_DEPTH);
        cached = {
          games,
          model,
          feed,
          spotlight,
          library: describeLibrary(installed, model, skip),
          updates: newerVersions(installed, games),
        };
        setBase(cached);
      } catch (error) {
        console.error("[Home] Could not plan what to play:", error);
        if (active) setBase({ games, feed: [], spotlight: [], library: [], updates: [] });
      }
    });
    return () => {
      active = false;
      cancel();
    };
  }, [games, installed, showMature]);

  const slots = useMemo(() => {
    if (!base) return null;
    const shown = game => showMature || !isMatureGame(game);
    return planTonight({
      library: base.library,
      saved: saved.filter(shown),
      feed: base.feed,
      minutes,
    });
  }, [base, saved, minutes, showMature]);

  // The first run can be over before the catalog arrives
  const waiting = !base || (!base.games.length && games.length > 0);
  return {
    slots,
    updates: base?.updates || [],
    spotlight: waiting ? null : base.spotlight,
  };
}
