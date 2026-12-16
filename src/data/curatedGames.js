/**
 * Games whose index entry needs Ascendara's own info and artwork: titles
 * Steam doesn't list, where the source's banner is a parody or watermark and
 * the name-matched lookups pick the wrong game. Each entry is matched by its
 * gameID, its index imgID or one of its titles, and supplies the details the
 * game pages show (in the same shape as Steam data) and pinned SteamGridDB art.
 * A `runtime` of "vodka" means the game is played through VODKA, the Xbox
 * Series compatibility layer (electron/modules/compat/vodka.js).
 */

// Shared with the main process, which uses it for install art and launching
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

export const findCuratedGameByID = gameID =>
  (gameID && byGameID.get(String(gameID))) || null;

/** Card image to show in place of a curated game's index image, or null. */
export const curatedIndexImage = imgID =>
  (imgID && byImgID.get(String(imgID))?.art.headerUrl) || null;

/** An artwork override, shaped like the API's approved corrections. */
export function curatedArtworkOverride(entry) {
  if (!entry?.art) return null;
  return {
    gameID: entry.gameIDs[0],
    sgdbGameId: entry.art.sgdbGameId,
    gridId: null,
    gridUrl: entry.art.gridUrl,
    heroId: null,
    heroUrl: entry.art.heroUrl,
    curated: true,
  };
}

/** Details in the shape gameInfoService returns for Steam games. */
export function curatedGameDetails(entry) {
  if (!entry?.details) return null;
  const { details, art } = entry;
  const screenshots = (art?.screenshots || []).map((url, index) => ({
    id: `ascendara-${entry.key}-${index}`,
    image_id: `ascendara-${entry.key}-${index}`,
    url,
    formatted_url: url,
  }));
  return {
    id: `ascendara-${entry.key}`,
    appid: null,
    name: details.name,
    type: "game",
    summary: details.description,
    description: details.description,
    short_description: details.description,
    full_description: details.description,
    about_the_game: null,
    storyline: null,
    cover: art?.gridUrl
      ? { id: entry.key, url: art.gridUrl, formatted_url: art.gridUrl }
      : null,
    header_image: art?.headerUrl || null,
    screenshots,
    formatted_screenshots: screenshots,
    videos: [],
    similar_games: [],
    genres: details.genres.map(name => ({ id: name, name })),
    platforms: details.platforms.map(name => ({ id: name, name })),
    platform: details.platforms[0] || null,
    developers: details.developers,
    publishers: details.publishers,
    release_date: details.releaseDate,
    site_detail_url: null,
    system_requirements: null,
    features: [],
    source: "ascendara",
    curated: true,
    runtime: entry.runtime || null,
  };
}

/** True when a game is played through VODKA. */
export const isVodkaGame = game => findCuratedGame(game)?.runtime === "vodka";
