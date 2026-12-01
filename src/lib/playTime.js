// A game's playtime has two parts: playTime, timed by Ascendara and synced to
// Ascend, and playTimeAdjustment, a local edit (or imported hours) that only
// this PC shows. Use these for anything the user sees about their own library;
// anything sent to Ascend must keep reading playTime.

export const playTimeAdjustment = game =>
  Math.round(Number(game?.playTimeAdjustment) || 0);

export const isPlayTimeEdited = game => playTimeAdjustment(game) !== 0;

// Undefined when the game has never been played or edited, so "never played"
// labels keep working
export const displayPlayTime = game => {
  if (game?.playTime === undefined && !isPlayTimeEdited(game)) return undefined;
  return Math.max(0, (Number(game?.playTime) || 0) + playTimeAdjustment(game));
};
