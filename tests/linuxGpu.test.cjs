const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  DISABLE_GPU_ENV,
  WAYLAND_VULKAN_FEATURES,
  configureLinuxGraphics,
  isWaylandSession,
} = require("../electron/modules/core/linux-gpu.js");

function fakeApp(initialSwitches = {}) {
  const switches = { ...initialSwitches };
  const removedSwitches = [];
  let hardwareAccelerationDisabled = false;
  return {
    disableHardwareAcceleration: () => {
      hardwareAccelerationDisabled = true;
    },
    commandLine: {
      hasSwitch: name => Object.prototype.hasOwnProperty.call(switches, name),
      getSwitchValue: name => (switches[name] == null ? "" : String(switches[name])),
      removeSwitch: name => {
        removedSwitches.push(name);
        delete switches[name];
      },
      appendSwitch: (name, value) => {
        switches[name] = value === undefined ? "" : String(value);
      },
    },
    switches,
    removedSwitches,
    get hardwareAccelerationDisabled() {
      return hardwareAccelerationDisabled;
    },
  };
}

test("does nothing outside Linux", () => {
  const app = fakeApp();
  const result = configureLinuxGraphics({
    app,
    platform: "win32",
    env: { WAYLAND_DISPLAY: "wayland-0" },
  });
  assert.deepEqual(result, { applied: false });
  assert.deepEqual(app.switches, {});
});

test("Linux X11 appends no-sandbox without ignoring GPU blocklist or crash limit", () => {
  const app = fakeApp();
  const result = configureLinuxGraphics({
    app,
    platform: "linux",
    env: { DISPLAY: ":0" },
  });
  assert.equal(result.applied, true);
  assert.equal(result.wayland, false);
  assert.equal(app.commandLine.hasSwitch("no-sandbox"), true);
  assert.equal(app.commandLine.hasSwitch("ignore-gpu-blocklist"), false);
  assert.equal(app.commandLine.hasSwitch("disable-gpu-process-crash-limit"), false);
  assert.equal(
    app.commandLine.hasSwitch("disable-gpu-memory-buffer-video-frames"),
    false
  );
  assert.equal(app.commandLine.hasSwitch("disable-features"), false);
});

test("Linux Wayland disables GBM video frames and Vulkan while keeping GL acceleration", () => {
  const app = fakeApp();
  const result = configureLinuxGraphics({
    app,
    platform: "linux",
    env: { WAYLAND_DISPLAY: "wayland-1", DISPLAY: ":1" },
  });
  assert.equal(result.applied, true);
  assert.equal(result.wayland, true);
  assert.equal(app.hardwareAccelerationDisabled, false);
  assert.equal(app.commandLine.hasSwitch("no-sandbox"), true);
  assert.equal(app.commandLine.hasSwitch("ignore-gpu-blocklist"), false);
  assert.equal(app.commandLine.hasSwitch("disable-gpu-process-crash-limit"), false);
  assert.equal(app.commandLine.hasSwitch("disable-gpu-memory-buffer-video-frames"), true);
  assert.equal(app.switches["disable-features"], WAYLAND_VULKAN_FEATURES.join(","));
  assert.deepEqual(app.removedSwitches, []);
});

test("merges into existing --disable-features cleanly with removeSwitch and Chromium trial syntax", () => {
  const app = fakeApp({
    "disable-features": "UseChromeOSDirectVideoDecoder,Vulkan<Study:param/val",
  });
  configureLinuxGraphics({
    app,
    platform: "linux",
    env: { WAYLAND_DISPLAY: "wayland-1" },
  });
  assert.deepEqual(app.removedSwitches, ["disable-features"]);
  assert.equal(
    app.switches["disable-features"],
    "UseChromeOSDirectVideoDecoder,Vulkan<Study:param/val,DefaultANGLEVulkan,VulkanFromANGLE"
  );
});

test("respects explicit user overrides for X11, Vulkan, GBM video frames, and --disable-gpu", () => {
  const x11App = fakeApp({ "ozone-platform": "x11" });
  const x11Result = configureLinuxGraphics({
    app: x11App,
    platform: "linux",
    env: { WAYLAND_DISPLAY: "wayland-1" },
  });
  assert.equal(x11Result.wayland, false);
  assert.equal(x11App.commandLine.hasSwitch("disable-features"), false);
  assert.equal(
    x11App.commandLine.hasSwitch("disable-gpu-memory-buffer-video-frames"),
    false
  );

  const vulkanFeatureApp = fakeApp({
    "enable-features": "DefaultANGLEVulkan<Study",
    "enable-gpu-memory-buffer-video-frames": "",
  });
  configureLinuxGraphics({
    app: vulkanFeatureApp,
    platform: "linux",
    env: { WAYLAND_DISPLAY: "wayland-1" },
  });
  assert.equal(vulkanFeatureApp.commandLine.hasSwitch("disable-features"), false);
  assert.equal(
    vulkanFeatureApp.commandLine.hasSwitch("disable-gpu-memory-buffer-video-frames"),
    false
  );

  const angleVulkanApp = fakeApp({ "use-angle": "vulkan" });
  configureLinuxGraphics({
    app: angleVulkanApp,
    platform: "linux",
    env: { WAYLAND_DISPLAY: "wayland-1" },
  });
  assert.equal(angleVulkanApp.commandLine.hasSwitch("disable-features"), false);

  const useVulkanApp = fakeApp({ "use-vulkan": "native" });
  configureLinuxGraphics({
    app: useVulkanApp,
    platform: "linux",
    env: { WAYLAND_DISPLAY: "wayland-1" },
  });
  assert.equal(useVulkanApp.commandLine.hasSwitch("disable-features"), false);

  const alreadyDisabledGmbApp = fakeApp({
    "disable-gpu-memory-buffer-video-frames": "",
  });
  const alreadyDisabledResult = configureLinuxGraphics({
    app: alreadyDisabledGmbApp,
    platform: "linux",
    env: { WAYLAND_DISPLAY: "wayland-1" },
  });
  assert.equal(
    alreadyDisabledResult.appliedSwitches.includes(
      "disable-gpu-memory-buffer-video-frames"
    ),
    false
  );

  const disableGpuCliApp = fakeApp({ "disable-gpu": "" });
  const disableGpuCliResult = configureLinuxGraphics({
    app: disableGpuCliApp,
    platform: "linux",
    env: { WAYLAND_DISPLAY: "wayland-1", [DISABLE_GPU_ENV]: "1" },
  });
  assert.equal(disableGpuCliResult.hardwareAccelerationDisabled, false);
  assert.equal(disableGpuCliApp.commandLine.hasSwitch("disable-features"), false);
});

test("ASCENDARA_DISABLE_GPU=1 disables hardware acceleration unless --ignore-gpu-blocklist is passed", () => {
  const envApp = fakeApp();
  const envResult = configureLinuxGraphics({
    app: envApp,
    platform: "linux",
    env: { WAYLAND_DISPLAY: "wayland-1", [DISABLE_GPU_ENV]: "1" },
  });
  assert.equal(envResult.hardwareAccelerationDisabled, true);
  assert.equal(envApp.hardwareAccelerationDisabled, true);
  assert.equal(envApp.commandLine.hasSwitch("disable-features"), false);

  const blocklistOverrideApp = fakeApp({ "ignore-gpu-blocklist": "" });
  const overrideResult = configureLinuxGraphics({
    app: blocklistOverrideApp,
    platform: "linux",
    env: { WAYLAND_DISPLAY: "wayland-1", [DISABLE_GPU_ENV]: "1" },
  });
  assert.equal(overrideResult.hardwareAccelerationDisabled, false);
  assert.equal(blocklistOverrideApp.hardwareAccelerationDisabled, false);
});

test("isWaylandSession follows Electron 40 ozone switches and session env", () => {
  assert.equal(
    isWaylandSession({
      app: fakeApp({ "ozone-platform": "wayland" }),
      env: {},
    }),
    true
  );
  assert.equal(
    isWaylandSession({
      app: fakeApp({ "ozone-platform": "headless" }),
      env: { WAYLAND_DISPLAY: "wayland-1" },
    }),
    false
  );
  assert.equal(
    isWaylandSession({
      app: fakeApp({ "ozone-platform": "auto" }),
      env: { XDG_SESSION_TYPE: "wayland" },
    }),
    true
  );
  assert.equal(
    isWaylandSession({
      app: fakeApp({ "ozone-platform-hint": "wayland" }),
      env: {},
    }),
    true
  );
  assert.equal(
    isWaylandSession({
      app: fakeApp({ "ozone-platform-hint": "x11" }),
      env: { WAYLAND_DISPLAY: "wayland-1" },
    }),
    false
  );
  // Electron 39+ removed ELECTRON_OZONE_PLATFORM_HINT; stale env values must not mask Wayland.
  assert.equal(
    isWaylandSession({
      app: fakeApp(),
      env: { WAYLAND_DISPLAY: "wayland-1", ELECTRON_OZONE_PLATFORM_HINT: "x11" },
    }),
    true
  );
});

test("electron/app.js and window.js enforce safe Linux GPU setup and clean shutdown", () => {
  const appSource = fs.readFileSync(path.join(__dirname, "../electron/app.js"), "utf8");
  assert.match(appSource, /configureLinuxGraphics\s*\(\s*\{\s*app\s*\}\s*\)/);
  assert.doesNotMatch(appSource, /appendSwitch\([^)]*ignore-gpu-blocklist/);
  assert.doesNotMatch(appSource, /appendSwitch\([^)]*disable-gpu-process-crash-limit/);
  assert.ok(
    appSource.indexOf('app.on("child-process-gone"') <
      appSource.indexOf("void updates.checkBrokenVersion()") &&
      appSource.indexOf('app.on("child-process-gone"') <
        appSource.indexOf("app.whenReady().then"),
    "child-process-gone listener must be registered before async startup work"
  );

  const windowSource = fs.readFileSync(
    path.join(__dirname, "../electron/modules/app/window.js"),
    "utf8"
  );
  assert.match(
    windowSource,
    /if\s*\(!mainWindow\.isDestroyed\(\)\s*&&\s*!app\.isQuitting\)/
  );
});
