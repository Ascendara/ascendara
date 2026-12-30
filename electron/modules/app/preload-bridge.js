const IPC_CHANNEL_PATTERN = /^[A-Za-z0-9:_-]+$/;
const STRICT_LEGACY_IPC_ENV = "ASCENDARA_STRICT_RENDERER_IPC";

function validateIpcChannel(channel) {
  if (typeof channel !== "string" || !IPC_CHANNEL_PATTERN.test(channel)) {
    throw new TypeError("IPC channel names may only contain letters, numbers, :, _ and -");
  }

  return channel;
}

function legacyBridgeIsStrict() {
  return process.env[STRICT_LEGACY_IPC_ENV] === "1";
}

// Keep a single ipcRenderer listener per channel so many subscribed UI cards
// never trigger Node's MaxListenersExceededWarning, while preserving exact
// unsubscribe/removeAllListeners behavior.
function createPreloadIpcTransport(ipcRenderer) {
  if (!ipcRenderer || typeof ipcRenderer.invoke !== "function") {
    throw new TypeError("A valid ipcRenderer instance is required");
  }

  const channelDispatchers = new Map();
  const listenerRegistry = new Map();
  const warnedLegacyCalls = new Set();

  function attachListener(channel, listener) {
    let entry = channelDispatchers.get(channel);
    if (!entry) {
      const listeners = new Set();
      const dispatcher = (event, ...args) => {
        for (const fn of [...listeners]) {
          fn(event, ...args);
        }
      };
      entry = { dispatcher, listeners };
      channelDispatchers.set(channel, entry);
      ipcRenderer.on(channel, dispatcher);
    }
    entry.listeners.add(listener);
  }

  function detachListener(channel, listener) {
    const entry = channelDispatchers.get(channel);
    if (!entry) return;
    entry.listeners.delete(listener);
    if (entry.listeners.size === 0) {
      channelDispatchers.delete(channel);
      ipcRenderer.removeListener(channel, entry.dispatcher);
    }
  }

  function rememberListener(channel, callback, listener) {
    let callbacks = listenerRegistry.get(channel);
    if (!callbacks) {
      callbacks = new WeakMap();
      listenerRegistry.set(channel, callbacks);
    }

    let listeners = callbacks.get(callback);
    if (!listeners) {
      listeners = new Set();
      callbacks.set(callback, listeners);
    }

    listeners.add(listener);
  }

  function forgetListener(channel, callback, listener) {
    const callbacks = listenerRegistry.get(channel);
    const listeners = callbacks?.get(callback);
    if (!listeners) return;

    listeners.delete(listener);
    if (listeners.size === 0) callbacks.delete(callback);
  }

  function invoke(channel, ...args) {
    return ipcRenderer.invoke(validateIpcChannel(channel), ...args);
  }

  function subscribe(channel, callback, options = {}) {
    const safeChannel = validateIpcChannel(channel);
    if (typeof callback !== "function") {
      throw new TypeError(`Listener for "${safeChannel}" must be a function`);
    }

    const { includeEventPlaceholder = false, selectArgs = args => args } = options;
    const listener = (_event, ...args) => {
      const selectedArgs = selectArgs(args);
      if (!Array.isArray(selectedArgs)) {
        throw new TypeError(`Argument selector for "${safeChannel}" must return an array`);
      }

      // Some older callbacks expect (event, data), but the page does not need the event.
      if (includeEventPlaceholder) {
        callback(null, ...selectedArgs);
      } else {
        callback(...selectedArgs);
      }
    };

    attachListener(safeChannel, listener);
    rememberListener(safeChannel, callback, listener);

    return () => {
      detachListener(safeChannel, listener);
      forgetListener(safeChannel, callback, listener);
    };
  }

  function unsubscribe(channel, callback) {
    const safeChannel = validateIpcChannel(channel);
    const callbacks = listenerRegistry.get(safeChannel);
    const listeners = callbacks?.get(callback);
    if (!listeners) return;

    for (const listener of listeners) {
      detachListener(safeChannel, listener);
    }
    callbacks.delete(callback);
  }

  function removeAllListeners(channel) {
    const safeChannel = validateIpcChannel(channel);
    const entry = channelDispatchers.get(safeChannel);
    if (entry) {
      entry.listeners.clear();
      channelDispatchers.delete(safeChannel);
    }
    ipcRenderer.removeAllListeners(safeChannel);
    listenerRegistry.delete(safeChannel);
  }

  function guardLegacyCall(method, channel) {
    const safeChannel = validateIpcChannel(channel);
    const callName = `ipcRenderer.${method}("${safeChannel}")`;

    // Strict mode is only for finding callers that still use the legacy bridge.
    if (legacyBridgeIsStrict()) {
      throw new Error(
        `${callName} uses Ascendara's legacy renderer IPC bridge. Add or use a named preload API instead.`
      );
    }

    // Warn once per call shape without changing normal runtime behavior.
    const warningKey = `${method}:${safeChannel}`;
    if (!warnedLegacyCalls.has(warningKey)) {
      warnedLegacyCalls.add(warningKey);
      console.warn(
        `[Preload] ${callName} is deprecated; migrate this caller to a named preload API.`
      );
    }

    return safeChannel;
  }

  const legacy = {
    on: (channel, callback) =>
      subscribe(guardLegacyCall("on", channel), callback, {
        includeEventPlaceholder: true,
      }),
    off: (channel, callback) => unsubscribe(guardLegacyCall("off", channel), callback),
    removeListener: (channel, callback) =>
      unsubscribe(guardLegacyCall("removeListener", channel), callback),
    invoke: (channel, ...args) => invoke(guardLegacyCall("invoke", channel), ...args),
    readFile: (filePath, encoding) => {
      guardLegacyCall("readFile", "read-local-file");
      return invoke("read-local-file", filePath, encoding);
    },
    writeFile: (filePath, content) => {
      guardLegacyCall("writeFile", "write-file");
      return invoke("write-file", filePath, content);
    },
  };

  return {
    invoke,
    legacy,
    removeAllListeners,
    subscribe,
    unsubscribe,
  };
}

module.exports = {
  STRICT_LEGACY_IPC_ENV,
  createPreloadIpcTransport,
  legacyBridgeIsStrict,
  validateIpcChannel,
};
