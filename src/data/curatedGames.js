/**
 * Games that need special handling to run. Each entry is matched by its
 * gameID, its index imgID or one of its titles. A `runtime` of "vodka" means
 * the game is played through VODKA, the Xbox Series compatibility layer
 * (electron/modules/compat/vodka.js). Game info and artwork are never kept
 * here: they're fetched like any other game's.
 */

// Shared with the main process, which uses it for launching
import CURATED_GAMES from "../../electron/modules/library/curated-games.json";

// Letters and digits only, so "GTA VI / GTA 6", "GTA VI - GTA 6" and the
// folder-safe "GTA VI  GTA 6" a title becomes once installed all match
const normalizeTitle = title =>
  String(title || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");

const byGameID = new Map();
const byImgID = new Map();
const byTitle = new Map();
for (const entry of CURATED_GAMES) {
  entry.gameIDs.forEach(id => byGameID.set(String(id), entry));
  entry.imgIDs.forEach(id => byImgID.set(String(id), entry));
  entry.titles.forEach(title => byTitle.set(normalizeTitle(title), entry));
}

/** The curated entry for a game ({ gameID, imgID, game }) or a bare title. */
export function findCuratedGame(game) {
  if (!game) return null;
  if (typeof game === "string") return byTitle.get(normalizeTitle(game)) || null;
  return (
    (game.gameID && byGameID.get(String(game.gameID))) ||
    (game.imgID && byImgID.get(String(game.imgID))) ||
    byTitle.get(normalizeTitle(game.game || game.name)) ||
    null
  );
}

/** True when a game is played through VODKA. */
export const isVodkaGame = game => findCuratedGame(game)?.runtime === "vodka";
