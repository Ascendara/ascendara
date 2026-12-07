// Main-process copy of src/lib/matureContent.js: keep the two patterns in step.
const MATURE_CATEGORY =
  /\b(?:nudity|nsfw|sexual|sex|adult|hentai|porn\w*|erotic\w*|18\+)(?:\b|$)/i;

const isMatureCategory = category =>
  typeof category === "string" && MATURE_CATEGORY.test(category.trim());

// Catalogue entries keep their genres in `category`; other sources use genre(s).
const gameCategories = game => {
  const value = game?.category || game?.genre || game?.genres;
  if (Array.isArray(value))
    return value.map(item => (typeof item === "string" ? item : item?.name));
  return typeof value === "string" ? value.split(",") : [];
};

const isMatureGame = game => gameCategories(game).some(isMatureCategory);

module.exports = { isMatureGame };
