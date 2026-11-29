const { test } = require("node:test");
const assert = require("node:assert/strict");
const { qbitOrigin } = require("../electron/modules/downloads/qbittorrent-core");

// Must match QbitConfig::origin in the downloader.
test("qBittorrent address is built like the downloader builds it", () => {
  assert.equal(qbitOrigin("localhost", 8080), "http://localhost:8080");
  assert.equal(qbitOrigin("", 8080), "http://localhost:8080");
  assert.equal(qbitOrigin("https://seedbox.example/", 443), "https://seedbox.example:443");
  assert.equal(qbitOrigin("192.168.1.5:9090", 8080), "http://192.168.1.5:9090");
  assert.equal(qbitOrigin("[::1]", 8080), "http://[::1]:8080");
  assert.equal(
    qbitOrigin("https://host.example/qbittorrent", 8080),
    "https://host.example/qbittorrent"
  );
  assert.equal(qbitOrigin("localhost", "8090"), "http://localhost:8090");
});
