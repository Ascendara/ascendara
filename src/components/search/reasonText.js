/** The "Why this?" line for a recommendation. */
export function reasonText(reason, t) {
  const { type, games, genres } = reason;
  if (games.length > 1)
    return t(`search.forYou.why.${type}Two`, { game: games[0], other: games[1] });
  if (games.length) return t(`search.forYou.why.${type}`, { game: games[0] });
  if (type === "wildcard") return t("search.forYou.why.wildcard", { genre: genres[0] });
  return t(`search.forYou.why.${type}`, { genres: genres.join(" + ") });
}

/** The longer version, with the genres the games have in common. */
export function reasonDetail(reason, t) {
  if (reason.type === "wildcard") {
    return reason.genres.length > 1
      ? t("search.forYou.why.wildcardKnown", {
          genres: reason.genres.slice(1).join(", "),
        })
      : t("search.forYou.why.wildcardNew");
  }
  return reason.games.length && reason.genres.length
    ? t("search.forYou.why.shared", { genres: reason.genres.join(", ") })
    : t("search.forYou.why.fromGenres");
}
