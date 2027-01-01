// Picks games for the time someone has: one to continue, one to give another go
// and one to discover. Pure functions; what is known about play comes from this PC.

import { compareVersions } from "./catalogMatch.js";
import { sessionStats } from "./playSessions.js";
import { buildCatalogModel, genresOf, sizeInGB, tasteKey } from "./tasteEngine.js";

const HOUR = 3600;
const DAY = 24 * 60 * 60 * 1000;
// Shorter averages are launchers, crashes and quick tests rather than play
const MIN_SESSION = 10;
const MAX_SESSION = 12 * 60;
const BARELY_PLAYED = HOUR;
const LONG_HAUL = new Set([
  "Role-playing Game",
  "Open World",
  "Strategy",
  "Survival",
  "Simulation",
  "Building",
]);

export const TIME_STOPS = [20, 45, 90, 180, 360];

// Recorded sessions needed before they say more than an average does
const ENOUGH_SESSIONS = 3;

/**
 * How long someone usually plays a game for, in minutes, or null when there is
 * too little to go on. Games played before sessions were recorded fall back to
 * time per launch. Hours added by hand say nothing about sessions, so that reads
 * only the time Ascendara measured.
 */
export function usualSession(game) {
  const recorded = sessionStats(game);
  if (recorded?.count >= ENOUGH_SESSIONS) return recorded.usual / 60;
  const launches = Number(game?.launchCount) || 0;
  const seconds = Number(game?.playTime) || 0;
  if (launches < 2) return null;
  const minutes = seconds / launches / 60;
  return minutes >= MIN_SESSION && minutes <= MAX_SESSION ? minutes : null;
}

// 1 when the lengths match, 0 when one is four times the other or more
const fit = (session, minutes) =>
  Math.max(0, 1 - Math.abs(Math.log2(session / minutes)) / 2);

// Without play data, small games suit a short evening and sprawling ones a long one
function pace(game, minutes) {
  const genres = genresOf(game);
  const long = genres.filter(genre => LONG_HAUL.has(genre)).length;
  const size = sizeInGB(game?.size);
  let length = Math.min(1, long / 2);
  if (size) length = 0.6 * length + 0.4 * Math.min(1, size / 40);
  const wanted = Math.min(1, Math.max(0, Math.log2(minutes / 20) / Math.log2(18)));
  return 1 - Math.abs(length - wanted);
}

const timeOf = value =>
  typeof value === "number" ? value : Date.parse(value || "") || 0;

/**
 * @param {object} input
 * @param {object[]} input.library installed games with `totalTime` in seconds,
 * `playedAt` in ms, playTime, launchCount, sessions, and category and size where known
 * @param {object[]} input.saved Play Later games
 * @param {{ key: string, game: object, reason: object }[]} input.feed For You picks
 * @param {number} input.minutes
 * @returns {{ slot: string, options: object[] }[]} three slots, each with its best
 * option first; fewer when there is nothing to offer
 */
export function planTonight({ library, saved, feed, minutes, now = Date.now() }) {
  const best = options => options.sort((a, b) => b.score - a.score);

  const played = [];
  const barely = [];
  for (const game of library) {
    const key = tasteKey(game);
    const total = Number(game.totalTime) || 0;
    const last = game.playedAt || 0;
    const days = last ? (now - last) / DAY : null;
    if (total >= BARELY_PLAYED) {
      const session = usualSession(game);
      const recent = days === null ? 0.2 : Math.max(0, 1 - days / 60);
      played.push({
        key,
        game,
        installed: true,
        reason: session
          ? { type: "session", minutes: session }
          : { type: "played", total },
        score:
          (session ? fit(session, minutes) : 0.5 * pace(game, minutes)) +
          0.35 * recent +
          0.1 * Math.min(1, total / (20 * HOUR)),
      });
    } else {
      barely.push({
        key,
        game,
        installed: true,
        reason: total >= 60 ? { type: "barely", total } : { type: "unopened" },
        // Something put down yesterday doesn't need a second chance yet
        score: pace(game, minutes) - (days !== null && days < 2 ? 0.5 : 0),
      });
    }
  }

  const taken = new Set(library.map(tasteKey));
  const waiting = saved
    .filter(game => !taken.has(tasteKey(game)))
    .map(game => ({
      key: tasteKey(game),
      game,
      reason: { type: "saved" },
      // Installed games come first: they can be played right now
      score: pace(game, minutes) - 1,
    }));
  waiting.forEach(option => taken.add(option.key));

  const fresh = best(
    feed
      .filter(item => !taken.has(item.key))
      .slice(0, 40)
      .map((item, index) => ({
        key: item.key,
        game: item.game,
        reason: { type: "taste", taste: item.reason },
        score: 0.5 * pace(item.game, minutes) - index / 40,
      }))
  );

  const slots = [
    { slot: "continue", options: best(played) },
    { slot: "retry", options: best([...barely, ...waiting]) },
    { slot: "discover", options: [] },
  ].filter(({ slot, options }) => slot === "discover" || options.length);

  // Newcomers have nothing to continue, so they get more to discover instead
  const discovering = 3 - (slots.length - 1);
  const discover = Array.from({ length: discovering }, (_, start) => ({
    slot: "discover",
    options: fresh.filter((_, index) => index % discovering === start),
  }));
  return [...slots.slice(0, -1), ...discover].filter(({ options }) => options.length);
}

// "23473169" is a Steam build and "1.0.6" a version; neither says which is newer
const isBuild = version => /^\d{6,}$/.test(version);

/**
 * Installed games the catalog has a newer version of, latest update first.
 * Looks up installed titles in `buildCatalogModel(catalog).byKey` (grouped
 * catalog: first entry per `tasteKey`), or reuses an already-built `catalogModel`.
 */
export function newerVersions(library, catalog, catalogModel = null) {
  const installed = new Map();
  for (const game of library || []) {
    const version = String(game.version || "").trim();
    if (!game.isCustom && /\d/.test(version) && version !== "-1") {
      const key = tasteKey(game);
      if (key) installed.set(key, version);
    }
  }
  if (!installed.size) return [];
  const { byKey } = catalogModel || buildCatalogModel(catalog || []);
  const updates = [];
  for (const [key, current] of installed) {
    const entry = byKey.get(key);
    if (!entry) continue;
    const latest = String(entry.game.version || "").trim();
    if (
      latest &&
      isBuild(current) === isBuild(latest) &&
      compareVersions(latest, current) > 0
    ) {
      updates.push(entry.game);
    }
  }
  return updates.sort((a, b) => timeOf(b.latest_update) - timeOf(a.latest_update));
}
