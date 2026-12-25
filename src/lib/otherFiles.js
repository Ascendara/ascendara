// A source page can offer more than one download. The biggest is the game and
// fills the index entry itself; the smaller ones come in `other_files`:
// [{ version?, size?, kind?: "fix" | "update" | "extra", installGuide?, download_links }]

const firstLink = links =>
  (Array.isArray(links) ? links : [links]).find(
    link => typeof link === "string" && link.trim()
  );

/** The smaller downloads of a game that have at least one usable link. */
export function otherFiles(game) {
  if (!Array.isArray(game?.other_files)) return [];
  return game.other_files.filter(file =>
    Object.values(file?.download_links || {}).some(firstLink)
  );
}

/** Fixes, updates and extras go on top of the game, so they can't be installed as one. */
export const isAddOn = file => !!file?.kind;

/** Hosts of a file with the link to open for each. */
export function fileHosts(file) {
  return Object.entries(file?.download_links || {})
    .map(([host, links]) => ({
      host,
      link: firstLink(links)?.replace(/^(?:https?:)?\/\//, "https://"),
    }))
    .filter(({ link }) => link);
}

/** The game as downloaded from one of its smaller files. */
export function withFile(game, file) {
  if (!game || !file) return game;
  return {
    ...game,
    version: file.version || "",
    size: file.size || "",
    download_links: file.download_links,
    installGuide: file.installGuide,
    // These describe the main download
    installSize: undefined,
    sourceBuildId: undefined,
    latestBuildId: undefined,
    releasedBy: undefined,
    // A different copy of the game is a new download, not an update
    isUpdating: false,
  };
}

/** Lines of the install guide posted with a download, if any. */
export function installGuide(game) {
  if (!Array.isArray(game?.installGuide)) return [];
  return game.installGuide.filter(line => typeof line === "string" && line.trim());
}

/** Whether an installed version is one of the downloads the game offers now. */
export function offersVersion(game, version) {
  return (
    !!version &&
    (game?.version === version ||
      otherFiles(game).some(file => !isAddOn(file) && file.version === version))
  );
}
