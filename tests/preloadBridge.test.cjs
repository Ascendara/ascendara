const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");

const {
  STRICT_LEGACY_IPC_ENV,
  createPreloadIpcTransport,
  validateIpcChannel,
} = require("../electron/modules/app/preload-bridge.js");

function createFakeIpcRenderer() {
  const emitter = new EventEmitter();
  emitter.invoke = async (channel, ...args) => ({ channel, args });
  return emitter;
}

test("multiplexes many subscribers onto a single ipcRenderer listener per channel", () => {
  const ipcRenderer = createFakeIpcRenderer();
  const transport = createPreloadIpcTransport(ipcRenderer);
  const received = [];
  const unsubscribers = [];

  for (let i = 0; i < 15; i += 1) {
    unsubscribers.push(
      transport.subscribe("game-assets-updated", payload => {
        received.push(`${i}:${payload.game}`);
      })
    );
  }

  assert.equal(ipcRenderer.listenerCount("game-assets-updated"), 1);

  ipcRenderer.emit("game-assets-updated", { senderId: 99 }, { game: "Hades" });
  assert.equal(received.length, 15);
  assert.equal(received[0], "0:Hades");
  assert.equal(received[14], "14:Hades");

  for (const unsub of unsubscribers) unsub();
  assert.equal(ipcRenderer.listenerCount("game-assets-updated"), 0);
});

test("re-subscribes cleanly after draining to zero and after removeAllListeners", () => {
  const ipcRenderer = createFakeIpcRenderer();
  const transport = createPreloadIpcTransport(ipcRenderer);
  const received = [];

  const unsub1 = transport.subscribe("updates", value => received.push(`a:${value}`));
  unsub1();
  assert.equal(ipcRenderer.listenerCount("updates"), 0);

  transport.subscribe("updates", value => received.push(`b:${value}`));
  assert.equal(ipcRenderer.listenerCount("updates"), 1);
  ipcRenderer.emit("updates", {}, 1);
  assert.deepEqual(received, ["b:1"]);

  transport.removeAllListeners("updates");
  assert.equal(ipcRenderer.listenerCount("updates"), 0);
  ipcRenderer.emit("updates", {}, 2);
  assert.deepEqual(received, ["b:1"]);

  const unsub3 = transport.subscribe("updates", value => received.push(`c:${value}`));
  assert.equal(ipcRenderer.listenerCount("updates"), 1);
  ipcRenderer.emit("updates", {}, 3);
  assert.deepEqual(received, ["b:1", "c:3"]);

  unsub3();
  assert.equal(ipcRenderer.listenerCount("updates"), 0);
});

test("handles duplicate callback registrations for single unsubscribe vs unsubscribe(channel, cb)", () => {
  const ipcRenderer = createFakeIpcRenderer();
  const transport = createPreloadIpcTransport(ipcRenderer);
  let count = 0;
  const callback = () => {
    count += 1;
  };

  const unsubFirst = transport.subscribe("dup", callback);
  transport.subscribe("dup", callback);
  transport.subscribe("dup", callback);
  assert.equal(ipcRenderer.listenerCount("dup"), 1);

  ipcRenderer.emit("dup", {});
  assert.equal(count, 3);

  // Removing a single handle leaves the other registrations active.
  unsubFirst();
  assert.equal(ipcRenderer.listenerCount("dup"), 1);
  ipcRenderer.emit("dup", {});
  assert.equal(count, 5);

  // unsubscribe(channel, callback) removes every remaining registration for callback.
  transport.unsubscribe("dup", callback);
  assert.equal(ipcRenderer.listenerCount("dup"), 0);
  ipcRenderer.emit("dup", {});
  assert.equal(count, 5);
});

test("handles self-unsubscribing listeners during dispatch without skipping later listeners", () => {
  const ipcRenderer = createFakeIpcRenderer();
  const transport = createPreloadIpcTransport(ipcRenderer);
  const calls = [];

  let unsubFirst;
  unsubFirst = transport.subscribe("events", value => {
    calls.push(`first:${value}`);
    unsubFirst();
  });
  const second = value => calls.push(`second:${value}`);
  transport.subscribe("events", second);

  ipcRenderer.emit("events", {}, 1);
  ipcRenderer.emit("events", {}, 2);
  assert.deepEqual(calls, ["first:1", "second:1", "second:2"]);

  transport.unsubscribe("events", second);
  assert.equal(ipcRenderer.listenerCount("events"), 0);
});

test("supports selectArgs, includeEventPlaceholder, and rejects invalid arguments", () => {
  const ipcRenderer = createFakeIpcRenderer();
  const transport = createPreloadIpcTransport(ipcRenderer);
  const calls = [];

  const unsub = transport.subscribe(
    "shaped",
    (eventPlaceholder, picked) => calls.push([eventPlaceholder, picked]),
    {
      includeEventPlaceholder: true,
      selectArgs: args => [args[1]],
    }
  );
  ipcRenderer.emit("shaped", { raw: true }, "ignored", "kept");
  assert.deepEqual(calls, [[null, "kept"]]);
  unsub();

  transport.subscribe("bad-selector", () => {}, {
    selectArgs: () => "not-an-array",
  });
  assert.throws(() => ipcRenderer.emit("bad-selector", {}, 1), TypeError);

  assert.throws(() => validateIpcChannel(""), TypeError);
  assert.throws(() => validateIpcChannel("bad channel!"), TypeError);
  assert.throws(() => transport.subscribe("valid", "not-a-fn"), TypeError);
  assert.throws(() => createPreloadIpcTransport({}), TypeError);
});

test("legacy bridge multiplexes listeners, warns once, and enforces strict mode", async () => {
  const ipcRenderer = createFakeIpcRenderer();
  const transport = createPreloadIpcTransport(ipcRenderer);
  const warnings = [];
  const originalWarn = console.warn;
  const previousStrict = process.env[STRICT_LEGACY_IPC_ENV];
  delete process.env[STRICT_LEGACY_IPC_ENV];
  console.warn = msg => warnings.push(msg);

  try {
    const calls = [];
    const handler = (event, payload) => calls.push([event, payload]);
    transport.legacy.on("legacy-ch", handler);
    transport.legacy.on("legacy-ch", handler);
    assert.equal(ipcRenderer.listenerCount("legacy-ch"), 1);
    assert.equal(warnings.length, 1);

    ipcRenderer.emit("legacy-ch", { raw: true }, "hello");
    assert.deepEqual(calls, [
      [null, "hello"],
      [null, "hello"],
    ]);

    transport.legacy.removeListener("legacy-ch", handler);
    assert.equal(ipcRenderer.listenerCount("legacy-ch"), 0);

    const invoked = await transport.legacy.invoke("ping", 42);
    assert.deepEqual(invoked, { channel: "ping", args: [42] });

    process.env[STRICT_LEGACY_IPC_ENV] = "1";
    assert.throws(
      () => transport.legacy.on("legacy-ch", () => {}),
      /legacy renderer IPC/
    );
    assert.throws(
      () => transport.legacy.off("legacy-ch", handler),
      /legacy renderer IPC/
    );
  } finally {
    console.warn = originalWarn;
    if (previousStrict === undefined) {
      delete process.env[STRICT_LEGACY_IPC_ENV];
    } else {
      process.env[STRICT_LEGACY_IPC_ENV] = previousStrict;
    }
  }
});
