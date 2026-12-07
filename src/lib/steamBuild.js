import { API_URL } from "@/config/api";

// Whether a catalog game was made from the build Steam currently serves. The
// API only knows this for sources that say which Steam build they posted, so
// null means unknown, not outdated.
export function steamBuildStatus(game) {
  const source = Number(game?.sourceBuildId);
  const latest = Number(game?.latestBuildId);
  if (!source || !latest) return null;
  // Steam build IDs only go up
  return source >= latest ? "latest" : "behind";
}

const publicBuilds = new Map();

/** Steam's current public-branch build ID for an app, or null when unknown. */
export function fetchSteamPublicBuild(appId) {
  const key = String(appId || "").trim();
  if (!/^\d+$/.test(key)) return Promise.resolve(null);
  if (!publicBuilds.has(key)) {
    const request = fetch(`${API_URL}/api/steam/build/${key}`)
      .then(response => (response.ok ? response.json() : null))
      .then(data => (data?.buildId ? String(data.buildId) : null))
      .catch(() => null)
      .then(build => {
        // A failed or empty answer may be temporary; ask again next time
        if (!build) publicBuilds.delete(key);
        return build;
      });
    publicBuilds.set(key, request);
  }
  return publicBuilds.get(key);
}
