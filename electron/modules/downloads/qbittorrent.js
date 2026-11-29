// qBittorrent the user already runs, used instead of the built-in torrent
// client when chosen in Settings. AscendaraDownloader does the downloading
// through its Web UI; this module only tests the connection from Settings.
const { ipcMain } = require("electron");
const axios = require("axios");
const { getSettingsManager } = require("../core/settings");
const { qbitOrigin } = require("./qbittorrent-core");

/** Sign in and read the version, the same way the downloader connects. */
async function testConnection(settings) {
  const origin = qbitOrigin(settings.torrentHost, settings.torrentPort);
  const headers = { Referer: origin, Origin: origin };
  let cookie = "";
  let loginBody = "";
  try {
    const login = await axios.post(
      `${origin}/api/v2/auth/login`,
      new URLSearchParams({
        username: settings.torrentUsername || "",
        password: settings.torrentPassword || "",
      }).toString(),
      {
        headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" },
        timeout: 8000,
        validateStatus: () => true,
      }
    );
    if (login.status === 403) return { error: "banned" };
    loginBody = typeof login.data === "string" ? login.data.trim() : "";
    const setCookie = [].concat(login.headers["set-cookie"] || []);
    for (const value of setCookie) {
      const sid = value.match(/(?:^|;\s*)(SID|QBT_SID_\d+)=([^;]+)/i);
      if (sid) cookie = `${sid[1]}=${sid[2]}`;
    }
    const version = await axios.get(`${origin}/api/v2/app/version`, {
      headers: cookie ? { ...headers, Cookie: cookie } : headers,
      timeout: 8000,
      validateStatus: () => true,
    });
    if (version.status === 403) return { error: "auth" };
    if (version.status !== 200) return { error: "badResponse" };
    return { version: String(version.data).trim().replace(/^"|"$/g, "") };
  } catch (error) {
    if (loginBody.toLowerCase() === "fails.") return { error: "auth" };
    if (error.response) return { error: "badResponse" };
    return { error: "unreachable" };
  }
}

function registerQbittorrentHandlers() {
  ipcMain.handle("qbittorrent-test", async () => {
    try {
      return await testConnection(getSettingsManager().getSettings());
    } catch (error) {
      console.error("[qBittorrent] Test failed:", error);
      return { error: "badResponse" };
    }
  });
}

module.exports = { registerQbittorrentHandlers, testConnection };
