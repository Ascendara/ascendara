import gameService from "@/services/games/gameService";

// The catalog entry a game in History can be downloaded again from, or null
export async function findRemovedGame(removed) {
  const gameName = removed.game || removed.name;
  try {
    const found = await gameService.findGameByGameID(removed.gameID);
    if (found) return found;
  } catch {
    /* fall through */
  }
  try {
    const results = await gameService.searchGames(gameName);
    return results.find(result => result.game === gameName) || null;
  } catch {
    return null;
  }
}
