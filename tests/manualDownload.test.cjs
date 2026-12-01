const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const MAGNET = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567";

test("pasted links are sent to the host that can download them", async () => {
  const { manualLinkHost } = await loadModule("src/lib/manualDownload.js");
  for (const [link, host] of [
    [MAGNET, "torrent"],
    [`  ${MAGNET}&dn=Game  `, "torrent"],
    ["https://example.test/game.torrent", "torrent"],
    ["https://gofile.io/d/abc", "gofile"],
    ["https://bzzhr.to/abc", "buzzheavier"],
    ["https://1fichier.com/?abc", "1fichier"],
    ["https://example.test/files/game.zip?token=1", "direct"],
    ["https://files.example.test/abc", "example"],
    // A known host named elsewhere in the link is not that host
    ["https://example.test/?next=gofile.io", "example"],
    ["https://notgofile.io/d/abc", "notgofile"],
    ["magnet:?dn=no-hash", null],
    ["ftp://example.test/game.zip", null],
    ["file:///C:/game.zip", null],
    ["file:///C:/game.torrent", null],
    ["https://user:pass@example.test/game.zip", null],
    ["game.torrent", null],
    ["not a link", null],
    ["", null],
    [null, null],
  ]) {
    assert.equal(manualLinkHost(link), host, String(link));
  }
});

test("a name is suggested from the link when it carries one", async () => {
  const { suggestManualName } = await loadModule("src/lib/manualDownload.js");
  assert.equal(suggestManualName(`${MAGNET}&dn=Some+Game+%5BRepack%5D`), "Some Game");
  assert.equal(suggestManualName("https://example.test/Some%20Game.zip"), "Some Game");
  assert.equal(suggestManualName("https://gofile.io/d/abc"), "");
  assert.equal(suggestManualName("https://example.test/%E0%A4%A.zip"), "%E0%A4%A");
  assert.equal(suggestManualName(MAGNET), "");
});

test("the download page opens with the link, and only files start directly", async () => {
  const { manualDownloadState } = await loadModule("src/lib/manualDownload.js");
  const torrent = manualDownloadState({
    game: "Some Game",
    link: ` ${MAGNET} `,
    source: "Added link",
  });
  assert.deepEqual(torrent, {
    gameData: {
      game: "Some Game",
      size: "",
      customSource: "Added link",
      download_links: { torrent: [MAGNET] },
    },
  });

  const url = "https://example.test/game.zip";
  const direct = manualDownloadState({ game: "Game", link: url, source: "Added link" });
  assert.equal(direct.browserDownload.url, url);
  assert.ok(direct.browserDownload.id);

  const hosted = manualDownloadState({
    game: "Game",
    link: "https://filehost.test/view/1/game.rar",
    debridHost: host => host,
  });
  assert.equal(hosted.browserDownload, undefined);
  assert.deepEqual(Object.keys(hosted.gameData.download_links), ["filehost"]);

  for (const game of ["", ".", ".."]) {
    assert.equal(manualDownloadState({ game, link: url }), null, game);
  }
  assert.equal(manualDownloadState({ game: "Game", link: "nope" }), null);
});
