const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const SPECS = {
  os: "Windows_NT 10.0.22631",
  platform: "win32",
  osRelease: "10.0.22631",
  arch: "x64",
  cpu: "Intel Core i7-10700K",
  gpu: "NVIDIA GeForce RTX 3070",
  directx: "Version 12",
  totalMemory: 17e9,
  cpuCores: 16,
  cpuSpeedMhz: 3800,
};

// The real service over a fake monitor, with its timer driven by hand
async function setup(t, respond) {
  const sent = [];
  let interval;
  const original = {
    window: globalThis.window,
    fetch: globalThis.fetch,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    now: Date.now,
    error: console.error,
  };
  let now = Date.now();
  Date.now = () => now;
  console.error = () => {};
  globalThis.window = {
    electron: {
      fetchSystemSpecs: async () => ({ ...SPECS, ram: "16 GB" }),
      getGames: async () => [],
      getCustomGames: async () => [],
      getRunningGameSessions: async () => [],
    },
  };
  globalThis.setInterval = callback => ((interval = callback), 1);
  globalThis.clearInterval = () => {};
  globalThis.fetch = async (url, options) => {
    if (!url.endsWith("/desktop/specs"))
      return { ok: true, json: async () => ({ commands: [] }) };
    sent.push(JSON.parse(options.body));
    return respond(sent.length);
  };
  const service = await loadModule("src/services/ascend/desktopLibrarySyncService.js", {
    fresh: true,
  });
  t.after(() => {
    service.stopDesktopLibrarySync();
    Date.now = original.now;
    console.error = original.error;
    globalThis.window = original.window;
    globalThis.fetch = original.fetch;
    globalThis.setInterval = original.setInterval;
    globalThis.clearInterval = original.clearInterval;
  });
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  return {
    sent,
    async signIn() {
      service.initializeDesktopLibrarySync({ uid: "u", getIdToken: async () => "token" });
      await settle();
    },
    async advance(ms) {
      now += ms;
      interval();
      await settle();
    },
  };
}

const ok = () => ({ ok: true, json: async () => ({ success: true }) });

test("specs are sent once per sign-in with only the compared fields", async t => {
  const app = await setup(t, ok);
  await app.signIn();
  assert.deepEqual(app.sent, [{ specs: SPECS }]);
  await app.advance(3600000);
  assert.equal(app.sent.length, 1);
  await app.signIn();
  assert.equal(app.sent.length, 2);
});

test("a monitor without the route is retried with a growing wait", async t => {
  const missing = { ok: false, status: 404, json: async () => ({}) };
  const app = await setup(t, count => (count < 3 ? missing : ok()));
  await app.signIn();
  await app.advance(3000);
  assert.equal(app.sent.length, 1);
  await app.advance(60000);
  assert.equal(app.sent.length, 2);
  await app.advance(60000);
  assert.equal(app.sent.length, 2);
  await app.advance(60000);
  assert.equal(app.sent.length, 3);
  await app.advance(3600000);
  assert.equal(app.sent.length, 3);
});
