// The play sessions the game handler records in a game's file. The handler keeps
// the same limit, see MAX_SESSIONS in its execute.rs.
const MAX_SESSIONS = 200;
// Anything shorter is a launch that didn't turn into play
const MIN_SECONDS = 60;

const isSession = item =>
  Boolean(item) &&
  Number.isFinite(Date.parse(item.startedAt)) &&
  Number.isFinite(item.seconds) &&
  item.seconds >= MIN_SECONDS;

/** Both histories as one, oldest first, without sessions they share. */
function mergeSessions(...histories) {
  const sessions = new Map();
  for (const item of histories.flatMap(list => (Array.isArray(list) ? list : []))) {
    if (!isSession(item)) continue;
    const time = Date.parse(item.startedAt);
    const known = sessions.get(time);
    if (!known || item.seconds > known.seconds) {
      sessions.set(time, {
        startedAt: item.startedAt,
        seconds: item.seconds,
        ...(item.crashed === true && { crashed: true }),
      });
    }
  }
  return [...sessions]
    .sort(([a], [b]) => a - b)
    .slice(-MAX_SESSIONS)
    .map(([, session]) => session);
}

module.exports = { mergeSessions };
