// Reads the play sessions recorded by the game handler: when each one started,
// how many seconds it lasted, and whether the game crashed.

// Shorter ones are quick checks and failed starts rather than an evening's play
const MIN_SECONDS = 5 * 60;
const RECENT = 20;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * @returns {{ count: number, usual: number, longest: number } | null} lengths in
 * seconds, or null before there is a real session. `usual` follows recent habits
 * and isn't thrown off by one very long night.
 */
export function sessionStats(game) {
  const lengths = (Array.isArray(game?.sessions) ? game.sessions : [])
    .filter(session => !session?.crashed && Number(session?.seconds) >= MIN_SECONDS)
    .map(session => Number(session.seconds));
  if (!lengths.length) return null;
  return {
    count: lengths.length,
    usual: median(lengths.slice(-RECENT)),
    longest: Math.max(...lengths),
  };
}
