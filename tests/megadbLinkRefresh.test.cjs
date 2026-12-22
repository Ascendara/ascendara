const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs-extra");
const os = require("node:os");
const path = require("node:path");
const {
  createLinkRefresher,
  isLinkFailure,
} = require("../electron/modules/downloads/megadb");

const EXPIRED =
  'The download host returned a web page ("Error - MegaDB") instead of the game file.';

async function setup(t, { resolve, pageUrl = "https://megadb.net/abc", message } = {}) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "ascendara-megadb-"));
  t.after(() => fs.remove(folder));
  const metadata = path.join(folder, "Game.ascendara.json");
  const cacheFile = path.join(folder, "cache.json");
  const failed = {
    error: true,
    message: message || EXPIRED,
    progressCompleted: "44.30",
  };
  await fs.writeJson(metadata, { game: "Game", downloadingData: failed });
  await fs.writeJson(cacheFile, { link: "https://fs1.megadb.xyz/old", pageUrl });
  const resumed = [];
  const refresher = createLinkRefresher({
    locate: async () => ({ metadata, cacheFile }),
    resolve: resolve ? () => resolve(metadata) : async () => "https://fs1.megadb.xyz/new",
    resume: async () => {
      resumed.push({
        link: (await fs.readJson(cacheFile)).link,
        data: (await fs.readJson(metadata)).downloadingData,
      });
      return { success: true };
    },
  });
  const data = async () => (await fs.readJson(metadata)).downloadingData;
  const fail = progress =>
    fs.writeJson(metadata, {
      downloadingData: { ...failed, progressCompleted: progress },
    });
  return { refresher, resumed, data, fail, failed, cacheFile };
}

test("an expired link is replaced and the download resumed with its progress", async t => {
  const { refresher, resumed } = await setup(t);
  assert.equal((await refresher.refresh("Game", { automatic: true })).success, true);
  assert.equal(resumed.length, 1);
  assert.equal(resumed[0].link, "https://fs1.megadb.xyz/new");
  assert.equal(resumed[0].data.stopped, true);
  assert.equal(resumed[0].data.progressCompleted, "44.30");
  assert.equal(resumed[0].data.refreshingLink, undefined);
});

test("pausing while the link is fetched keeps the download paused", async t => {
  const { refresher, resumed, data, cacheFile } = await setup(t, {
    resolve: async metadata => {
      const info = await fs.readJson(metadata);
      assert.equal(info.downloadingData.refreshingLink, true);
      info.downloadingData = {
        ...info.downloadingData,
        stopped: true,
        downloading: false,
      };
      await fs.writeJson(metadata, info);
      return "https://fs1.megadb.xyz/new";
    },
  });
  await refresher.refresh("Game");
  assert.equal(resumed.length, 0);
  assert.equal((await data()).stopped, true);
  assert.equal((await data()).refreshingLink, undefined);
  assert.equal((await fs.readJson(cacheFile)).link, "https://fs1.megadb.xyz/new");
});

test("removing the download while the link is fetched does not bring it back", async t => {
  const { refresher, resumed } = await setup(t, {
    resolve: async metadata => {
      await fs.remove(metadata);
      return "https://fs1.megadb.xyz/new";
    },
  });
  await refresher.refresh("Game");
  assert.equal(resumed.length, 0);
});

test("a failed refresh shows the original error again", async t => {
  const { refresher, resumed, data, failed } = await setup(t, {
    resolve: async () => {
      throw Object.assign(new Error("timeout"), { isAxiosError: true });
    },
  });
  const result = await refresher.refresh("Game");
  assert.equal(result.success, false);
  assert.equal(result.offline, true);
  assert.equal(resumed.length, 0);
  assert.deepEqual(await data(), failed);
});

test("automatic refreshes stop when they bring no progress", async t => {
  const { refresher, resumed, fail } = await setup(t);
  const again = async progress => {
    await fail(progress);
    return (await refresher.refresh("Game", { automatic: true })).success;
  };
  assert.deepEqual(
    [await again("10.00"), await again("10.00"), await again("10.00")],
    [true, true, true]
  );
  assert.equal(await again("10.00"), false);
  assert.equal(await again("12.00"), true);
  assert.equal(resumed.length, 4);
});

test("other hosts and other errors are left alone", async t => {
  const other = await setup(t, { pageUrl: null });
  assert.equal((await other.refresher.refresh("Game")).success, false);
  const disk = await setup(t, { message: "There is not enough space on the disk." });
  assert.equal((await disk.refresher.refresh("Game")).success, false);
  assert.deepEqual(await disk.data(), disk.failed);
  assert.ok(isLinkFailure("Server did not honor the byte range (HTTP 200)"));
  assert.ok(!isLinkFailure("Download server is busy (HTTP 429)"));
});
