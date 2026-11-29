// Pure helpers for the qBittorrent connection, kept apart for tests.

/**
 * `http://host:port`, matching the downloader: a host that names a scheme
 * keeps it, and a port or reverse-proxy path in the host wins over `port`.
 */
function qbitOrigin(host, port) {
  let value = String(host || "")
    .trim()
    .replace(/\/+$/, "");
  if (!value) value = "localhost";
  let scheme = "http";
  const match = value.match(/^([a-z][a-z0-9+.-]*):\/\/(.*)$/i);
  if (match) {
    scheme = match[1].toLowerCase();
    value = match[2];
  }
  const hasPort = /:\d+$/.test(value) && !value.endsWith("]");
  const portNumber = parseInt(port, 10);
  if (hasPort || !portNumber || value.includes("/")) return `${scheme}://${value}`;
  return `${scheme}://${value}:${portNumber}`;
}

module.exports = { qbitOrigin };
