import { PROVIDER_DOMAINS } from "../config/providers";
import { hydraHostKey } from "../services/games/hydraSource";
import { isMagnetLink, isTorrentLink } from "../services/downloads/torrentLink";
import { cleanGameTitle } from "./steamMatch";

// The host key for a link straight to a file, with no page to open first
const DIRECT = "direct";
const ARCHIVE_PATH = /\.(?:zip|rar|7z|iso|exe)$/i;

function webUrl(link) {
  try {
    const url = new URL(link);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password
      ? url
      : null;
  } catch {
    return null;
  }
}

function knownProvider(hostname) {
  const match = Object.entries(PROVIDER_DOMAINS).find(([, domains]) =>
    domains.some(domain => hostname === domain || hostname.endsWith(`.${domain}`))
  );
  return match ? match[0] : null;
}

/** The download host a pasted link belongs to, or null when it can't be used. */
export function manualLinkHost(value) {
  const link = typeof value === "string" ? value.trim() : "";
  if (isMagnetLink(link)) return /[?&]xt=urn:bt/i.test(link) ? "torrent" : null;
  const url = webUrl(link);
  if (!url) return null;
  if (isTorrentLink(link)) return "torrent";
  const provider = knownProvider(url.hostname.toLowerCase());
  if (provider) return provider;
  return ARCHIVE_PATH.test(url.pathname) ? DIRECT : hydraHostKey(link);
}

/** A game name read from the link, to fill in an empty name field. */
export function suggestManualName(value) {
  const link = typeof value === "string" ? value.trim() : "";
  let name = "";
  if (isMagnetLink(link)) {
    name = new URLSearchParams(link.slice(link.indexOf("?") + 1)).get("dn") || "";
  } else {
    const file = webUrl(link)?.pathname.split("/").pop() || "";
    if (!/\.(?:zip|rar|7z|iso|exe|torrent)$/i.test(file)) return "";
    try {
      name = decodeURIComponent(file);
    } catch {
      name = file;
    }
  }
  return cleanGameTitle(name.replace(/\.(?:zip|rar|7z|iso|exe|torrent)$/i, ""));
}

/**
 * Router state that opens the download page for a pasted link, so it gets the
 * same space, existing-install, queue and debrid handling as any other game.
 * `game` is a folder-safe name (sanitizeText). Null when it or the link is unusable.
 * `debridHost(host, url)` returns the host when a debrid service can open the link.
 */
export function manualDownloadState({ game, link, source, debridHost }) {
  const url = (link || "").trim();
  const linkHost = manualLinkHost(url);
  // Some hosts end their page links in the file name, so debrid gets to open those
  const host =
    linkHost === DIRECT ? debridHost?.(hydraHostKey(url), url) || DIRECT : linkHost;
  if (!game || /^\.+$/.test(game) || !host) return null;
  return {
    gameData: {
      game,
      size: "",
      customSource: source,
      download_links: { [host]: [url] },
    },
    // A file has no page to open, so it goes through the direct download handoff
    ...(host === DIRECT && { browserDownload: { id: crypto.randomUUID(), url } }),
  };
}
