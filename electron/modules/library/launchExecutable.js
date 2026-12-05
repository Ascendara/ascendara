/**
 * Launch Executable Module
 * The executable picked after install isn't always the one that starts the
 * game (a crack's own exe, a launcher, a .bat wrapper). After each session of
 * a catalog game, whether its executable kept running or closed within
 * seconds is shared once with the API. The API recommends the executable
 * enough players got running, or one set by hand, and that file is launched
 * instead of the detected one unless the player chose an executable
 * themselves or the current one already worked for them.
 */

const fs = require("fs-extra");
const path = require("path");
const authHelper = require("../core/auth-helper");
const { API_URL } = require("../core/config");

// A session this long counts as the executable working
const WORKED_MS = 60 * 1000;
const REFRESH_MS = 30 * 60 * 1000;
const LOOKUP_TIMEOUT_MS = 4000;
const LAUNCH_FILE = /\.(exe|bat|cmd)$/i;

let recommendations = null;
let fetchedAt = 0;
let pending = null;

/** `executable` as "dir/file.exe" relative to the game folder, or null if outside it. */
function relativeExecutable(gameDirectory, executable) {
  if (typeof executable !== "string" || !executable) return null;
  const relative = path.relative(gameDirectory, path.resolve(gameDirectory, executable));
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return relative.split(path.sep).join("/");
}

async function loadRecommendations() {
  if (recommendations && Date.now() - fetchedAt < REFRESH_MS) return recommendations;
  if (!pending) {
    pending = fetch(`${API_URL}/app/launch/executables`, {
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    })
      .then(async response => {
        if (!response.ok) throw new Error(`API answered ${response.status}`);
        const data = await response.json();
        recommendations = data?.executables || {};
        fetchedAt = Date.now();
        return recommendations;
      })
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}

async function isFileIn(gameDirectory, file) {
  if (!relativeExecutable(gameDirectory, file)) return false;
  try {
    return (await fs.promises.stat(file)).isFile();
  } catch {
    return false;
  }
}

/**
 * The launch file an installed catalog game should use instead of its current
 * one, as { executable (absolute), source }, or null to keep the current one.
 * A recommendation that closed within seconds on this PC is never used again,
 * and the executable detected at install is restored in its place.
 */
async function recommendedExecutable(gameInfo, gameDirectory) {
  if (!gameInfo?.gameID || gameInfo.executableUserSet) return null;
  const current = relativeExecutable(gameDirectory, gameInfo.executable);
  const outcomes = gameInfo.launchOutcomes || {};
  if (current && outcomes[current.toLowerCase()] === "ok") return null;

  let picks;
  try {
    picks = await loadRecommendations();
  } catch (error) {
    console.warn("[launchExecutable] Lookup failed:", error.message);
    return null;
  }
  const pick = picks?.[String(gameInfo.gameID)];
  if (!pick || typeof pick.executable !== "string" || !LAUNCH_FILE.test(pick.executable))
    return null;
  const pickKey = pick.executable.toLowerCase();

  if (outcomes[pickKey] === "fail") {
    // Back to the detected executable, unless that one failed here too
    if (current?.toLowerCase() !== pickKey) return null;
    const detected = gameInfo.detectedExecutable;
    const detectedPath = detected && path.resolve(gameDirectory, detected);
    const detectedKey = relativeExecutable(gameDirectory, detectedPath)?.toLowerCase();
    if (!detectedKey || detectedKey === pickKey || outcomes[detectedKey] === "fail")
      return null;
    if (!(await isFileIn(gameDirectory, detectedPath))) return null;
    return { executable: detectedPath, source: "detected" };
  }
  if (current?.toLowerCase() === pickKey) return null;

  const candidate = path.resolve(gameDirectory, ...pick.executable.split("/"));
  if (!(await isFileIn(gameDirectory, candidate))) return null; // Not in this release
  return { executable: candidate, source: pick.source };
}

async function getAuthToken() {
  const response = await authHelper.authenticatedFetch(`${API_URL}/auth/token`);
  if (!response.ok) throw new Error(`Failed to get auth token: ${response.status}`);
  return (await response.json()).token;
}

/**
 * Share how a session of a catalog game went: "fail" if it closed within
 * seconds, "ok" once it ran a minute. Each outcome is sent once per executable.
 */
async function reportLaunchOutcome({
  gameInfoPath,
  gameDirectory,
  executable,
  durationMs,
  quickExit,
}) {
  const outcome = quickExit ? "fail" : durationMs >= WORKED_MS ? "ok" : null;
  if (!outcome || !gameInfoPath) return;
  try {
    const info = JSON.parse(await fs.promises.readFile(gameInfoPath, "utf8"));
    const relative = relativeExecutable(gameDirectory, executable);
    if (!info.gameID || !relative || !LAUNCH_FILE.test(relative)) return;
    const key = relative.toLowerCase();
    if (info.launchOutcomes?.[key] === outcome) return;

    const response = await fetch(`${API_URL}/app/launch/report`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${await getAuthToken()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        gameID: String(info.gameID),
        executable: relative,
        outcome,
      }),
    });
    // Server errors and rate limits are retried after the next session
    if (response.status >= 500 || response.status === 429 || response.status === 401) {
      throw new Error(`API answered ${response.status}`);
    }
    // Re-read so changes made while reporting are kept
    const latest = JSON.parse(await fs.promises.readFile(gameInfoPath, "utf8"));
    latest.launchOutcomes = { ...latest.launchOutcomes, [key]: outcome };
    await fs.promises.writeFile(gameInfoPath, JSON.stringify(latest, null, 2));
  } catch (error) {
    console.warn("[launchExecutable] Report failed:", error.message);
  }
}

module.exports = { recommendedExecutable, reportLaunchOutcome };
