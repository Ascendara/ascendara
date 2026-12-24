// A game's playtime has two parts: playTime, timed by Ascendara and synced to
// Ascend, and playTimeAdjustment, a local edit (or imported hours) that only
// this PC shows. Use these for anything the user sees about their own library;
// anything sent to Ascend must keep reading playTime.

export const playTimeAdjustment = game =>
  Math.round(Number(game?.playTimeAdjustment) || 0);

export const isPlayTimeEdited = game => playTimeAdjustment(game) !== 0;

/**
 * When a game was last played, in ms, or 0. lastPlayed comes from cloud and store
 * sync, while the game handler stamps lastSession on every exit.
 */
export const lastPlayedTime = game => {
  const times = [game?.lastPlayed, game?.lastSession?.endedAt]
    .map(value => (typeof value === "number" ? value : Date.parse(value)))
    .filter(Number.isFinite);
  return times.length ? Math.max(...times) : 0;
};

/** A length of time rounded to what someone would say out loud. */
export function spokenTime(seconds, language) {
  const minutes = seconds / 60;
  const hours = minutes >= 55;
  let value;
  if (minutes >= 600) value = Math.round(minutes / 60);
  else if (hours) value = Math.round(minutes / 30) / 2;
  else if (minutes >= 10) value = Math.round(minutes / 5) * 5;
  else value = Math.max(1, Math.round(minutes));
  return new Intl.NumberFormat(language || "en", {
    style: "unit",
    unit: hours ? "hour" : "minute",
    unitDisplay: "long",
  }).format(value);
}

// Undefined when the game has never been played or edited, so "never played"
// labels keep working
export const displayPlayTime = game => {
  if (game?.playTime === undefined && !isPlayTimeEdited(game)) return undefined;
  return Math.max(0, (Number(game?.playTime) || 0) + playTimeAdjustment(game));
};
