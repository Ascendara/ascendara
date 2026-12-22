/**
 * MegaDB links
 * MegaDB's file links stop working after a while, often in the middle of a
 * download: the server then answers with a web page. The page a link came from
 * is remembered, so a new link can be fetched and the download continued.
 */

const fs = require("fs-extra");
const axios = require("axios");
const { isSafeExternalUrl } = require("../core/security");

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
// New links in a row that brought no progress before the error is shown.
const MAX_FRUITLESS = 3;

const isMegaDbHost = host =>
  ["megadb.net", "megadb.xyz"].some(
    domain => host === domain || host.endsWith(`.${domain}`)
  );

// file link -> the page it came from, for links resolved this session.
const pages = new Map();
let readWaitSeconds = async () => 10;

/** Where to read the countdown length when the page does not say. */
function setWaitSeconds(read) {
  readWaitSeconds = read;
}

const pageFor = link => pages.get(link) || null;

/**
 * Resolve a MegaDB page to its file link without opening it: read the final
 * link from the page, wait out the countdown (the server checks it against the
 * session cookie), then follow the link with that cookie and the page as
 * referrer to the file server's redirect.
 */
async function resolveLink(pageUrl, onProgress = () => {}) {
  if (!isSafeExternalUrl(pageUrl)) throw new Error("Invalid link");
  if (!isMegaDbHost(new URL(pageUrl).hostname.toLowerCase())) {
    throw new Error("Not a MegaDB link");
  }
  const page = await axios.get(pageUrl, {
    timeout: 20000,
    responseType: "text",
    headers: { "User-Agent": USER_AGENT, Referer: "https://steamrip.com/" },
  });
  const html = String(page.data || "");
  const finalUrl = html.match(/finalDownloadUrl\s*=\s*'([^']+)'/)?.[1];
  if (!finalUrl || !isMegaDbHost(new URL(finalUrl).hostname.toLowerCase())) {
    throw new Error("Download link not found on page");
  }
  const pageSeconds = Number(html.match(/var\s+seconds\s*=\s*(\d+)/)?.[1]);
  const seconds =
    (Number.isFinite(pageSeconds) && pageSeconds <= 120
      ? pageSeconds
      : await readWaitSeconds()) + 1;
  const cookie = (page.headers["set-cookie"] || [])
    .map(entry => entry.split(";")[0])
    .join("; ");

  onProgress({ stage: "countdown", endsAt: Date.now() + seconds * 1000 });
  await new Promise(resolve => setTimeout(resolve, seconds * 1000));
  onProgress({ stage: "resolving" });

  const redirect = await axios.get(finalUrl, {
    timeout: 20000,
    maxRedirects: 0,
    responseType: "text",
    validateStatus: status => status >= 200 && status < 400,
    headers: {
      "User-Agent": USER_AGENT,
      Referer: pageUrl,
      ...(cookie ? { Cookie: cookie } : {}),
    },
  });
  const location = redirect.headers.location;
  const fileUrl = location ? new URL(location, finalUrl).href : null;
  if (!fileUrl || !isSafeExternalUrl(fileUrl)) {
    throw new Error("MegaDB did not return a download link");
  }
  if (pages.size >= 200) pages.delete(pages.keys().next().value);
  pages.set(fileUrl, pageUrl);
  return fileUrl;
}

/** The downloader's errors that mean the link, not the connection, is the problem. */
const isLinkFailure = message =>
  /returned a web page|did not honor the byte range|rejected the request \(HTTP (?:401|403|404|410)\)/i.test(
    message || ""
  );

/**
 * Continues downloads whose MegaDB link stopped working.
 * `locate(game)` gives { metadata, cacheFile } or null; `resume(game)` starts a
 * paused download from its cached link.
 */
function createLinkRefresher({ locate, resume, resolve = resolveLink }) {
  const refreshing = new Set();
  // game -> { progress, tries } of automatic refreshes.
  const history = new Map();

  const mayRetry = (game, data) => {
    const progress = Number.parseFloat(data.progressCompleted) || 0;
    const last = history.get(game);
    const tries = last && progress <= last.progress ? last.tries + 1 : 1;
    history.set(game, { progress, tries });
    return tries <= MAX_FRUITLESS;
  };

  /**
   * Returns { success } when the download continues or the user paused it
   * meanwhile. `offline` marks a failure where trying again later may work.
   */
  const refresh = async (game, { automatic = false } = {}) => {
    if (refreshing.has(game)) return { success: true };
    refreshing.add(game);
    try {
      const target = await locate(game);
      if (!target) return { success: false };
      const { metadata, cacheFile } = target;
      const cache = await fs.readJson(cacheFile).catch(() => null);
      if (!cache?.pageUrl) return { success: false };
      const info = await fs.readJson(metadata);
      const failed = info.downloadingData;
      if (!failed?.error || !isLinkFailure(failed.message)) return { success: false };
      if (!automatic) history.delete(game);
      else if (!mayRetry(game, failed)) return { success: false };

      info.downloadingData = {
        ...failed,
        error: false,
        stopped: false,
        downloading: true,
        refreshingLink: true,
        progressDownloadSpeeds: "0.00 B/s",
        timeUntilComplete: "",
      };
      delete info.downloadingData.message;
      await fs.writeJson(metadata, info, { spaces: 4 });
      console.log(`[downloads] Getting a new link for ${game}`);

      let link = null;
      let failure = null;
      try {
        link = await resolve(cache.pageUrl);
        await fs.writeJson(cacheFile, { ...cache, link }, { spaces: 2 });
      } catch (error) {
        failure = error;
        console.warn(`[downloads] No new link for ${game}: ${error.message}`);
      }

      // The user may have paused or removed the download during the countdown.
      const current = await fs.readJson(metadata).catch(() => null);
      if (!current?.downloadingData) return { success: true };
      const paused = current.downloadingData.stopped;
      current.downloadingData =
        failure && !paused
          ? failed
          : { ...current.downloadingData, downloading: false, stopped: true };
      delete current.downloadingData.refreshingLink;
      await fs.writeJson(metadata, current, { spaces: 4 });
      if (paused) return { success: true };
      if (failure) {
        return {
          success: false,
          offline: Boolean(failure.isAxiosError && !failure.response),
          error: failure.message,
        };
      }
      const result = await resume(game);
      if (!result?.success) {
        current.downloadingData = failed;
        await fs.writeJson(metadata, current, { spaces: 4 });
      }
      return result;
    } catch (error) {
      console.error(`[downloads] Could not renew the link of ${game}:`, error.message);
      return { success: false, error: error.message };
    } finally {
      refreshing.delete(game);
    }
  };

  return { refresh, isRefreshing: game => refreshing.has(game) };
}

module.exports = {
  resolveLink,
  setWaitSeconds,
  pageFor,
  isLinkFailure,
  createLinkRefresher,
};
