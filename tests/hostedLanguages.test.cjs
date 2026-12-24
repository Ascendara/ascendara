const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const TRANSLATIONS = path.join(__dirname, "..", "electron/modules/app/translations.js");

async function withTranslations(respond, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ascendara-lang-"));
  const requests = [];
  const events = [];
  const handlers = {};
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    respond(req, res);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const window = {
    isDestroyed: () => false,
    webContents: { isDestroyed: () => false, send: (_, data) => events.push(data) },
  };
  const realLoad = Module._load;
  Module._load = function (request, ...rest) {
    if (request === "electron")
      return {
        ipcMain: { handle: (name, handler) => (handlers[name] = handler) },
        BrowserWindow: { getAllWindows: () => [window] },
      };
    if (request === "../core/config")
      return {
        API_URL: `http://127.0.0.1:${server.address().port}`,
        LANG_DIR: dir,
      };
    return realLoad.call(this, request, ...rest);
  };
  delete require.cache[TRANSLATIONS];
  try {
    const translations = require(TRANSLATIONS);
    translations.registerTranslationHandlers();
    await run({ ...translations, handlers, dir, requests, events });
  } finally {
    Module._load = realLoad;
    delete require.cache[TRANSLATIONS];
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const json = (res, status, body) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};
const onlyFile = (dir, name) => assert.deepEqual(fs.readdirSync(dir), name ? [name] : []);

test("a published language is downloaded and saved", () =>
  withTranslations(
    (_, res) => json(res, 200, { common: { cancel: "취소" } }),
    async ({ runTranslation, isTranslationRunning, dir, requests, events }) => {
      assert.equal(await runTranslation("ko", { version: "45" }), true);
      assert.deepEqual(requests, ["/language/ko?v=45"]);
      onlyFile(dir, "ko.json");
      assert.equal(
        JSON.parse(fs.readFileSync(path.join(dir, "ko.json"), "utf8")).common.cancel,
        "취소"
      );
      assert.equal(events.at(-1).phase, "completed");
      assert.equal(isTranslationRunning(), false);
    }
  ));

test("an unpublished language reports a clear error", () =>
  withTranslations(
    (_, res) => json(res, 404, { error: "missing" }),
    async ({ runTranslation, dir, events }) => {
      await assert.rejects(runTranslation("ko"), {
        message: /not available to download yet/,
        unpublished: true,
      });
      onlyFile(dir);
      assert.equal(events.at(-1).phase, "error");
    }
  ));

test("a failed or invalid download keeps the installed language", async () => {
  for (const [status, body] of [
    [500, { error: "down" }],
    [200, {}],
    [200, "<html>"],
  ])
    await withTranslations(
      (_, res) => json(res, status, body),
      async ({ runTranslation, dir }) => {
        fs.writeFileSync(path.join(dir, "ko.json"), '{"old":"1"}');
        await assert.rejects(runTranslation("ko"));
        onlyFile(dir, "ko.json");
        assert.equal(fs.readFileSync(path.join(dir, "ko.json"), "utf8"), '{"old":"1"}');
      }
    );
});

test("Hebrew saved under its old code is renamed", async () => {
  for (const existing of [null, '{"new":"1"}'])
    await withTranslations(
      (_, res) => json(res, 404, {}),
      async ({ registerTranslationHandlers, dir }) => {
        fs.writeFileSync(path.join(dir, "iw.json"), '{"old":"1"}');
        if (existing) fs.writeFileSync(path.join(dir, "he.json"), existing);
        registerTranslationHandlers();
        onlyFile(dir, "he.json");
        assert.equal(
          fs.readFileSync(path.join(dir, "he.json"), "utf8"),
          existing || '{"old":"1"}'
        );
      }
    );
});

test("a download can be cancelled", async () => {
  let arrived;
  const started = new Promise(resolve => (arrived = resolve));
  await withTranslations(
    () => arrived(),
    async ({ runTranslation, handlers, dir, events }) => {
      const result = assert.rejects(runTranslation("ko"), /cancelled/i);
      await started;
      assert.equal(handlers["cancel-translation"](), true);
      await result;
      onlyFile(dir);
      assert.equal(events.at(-1).phase, "cancelled");
    }
  );
});
