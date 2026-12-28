/**
 * Configures Electron's Linux Chromium switches before app ready.
 *
 * Ascendara previously appended --ignore-gpu-blocklist and
 * --disable-gpu-process-crash-limit on Linux. Under Electron 40 / Chromium 144
 * on Wayland those overrides bypass Chromium's Wayland Vulkan blocklist and
 * disable its GPU crash-loop fallback, triggering Wayland+Vulkan startup errors,
 * GPU lockups, and infinite GPU respawn loops (SIGBUS) when an AppImage exits.
 */

const DISABLE_GPU_ENV = "ASCENDARA_DISABLE_GPU";
const WAYLAND_VULKAN_FEATURES = ["Vulkan", "DefaultANGLEVulkan", "VulkanFromANGLE"];

function splitFeatureList(value) {
  if (typeof value !== "string" || !value.trim()) return [];
  return value
    .split(",")
    .map(item => item.trim())
    .filter(Boolean);
}

function featureName(token) {
  return token.split(/[:<]/)[0].trim();
}

function getSwitchValue(commandLine, name) {
  if (typeof commandLine.getSwitchValue !== "function") return "";
  return commandLine.getSwitchValue(name) || "";
}

function isWaylandSession({ app, env = process.env }) {
  const ozonePlatform = getSwitchValue(app.commandLine, "ozone-platform")
    .trim()
    .toLowerCase();
  if (ozonePlatform && ozonePlatform !== "auto") {
    return ozonePlatform === "wayland";
  }

  const ozoneHint = getSwitchValue(app.commandLine, "ozone-platform-hint")
    .trim()
    .toLowerCase();
  if (ozoneHint && ozoneHint !== "auto") {
    return ozoneHint === "wayland";
  }

  return (
    env.XDG_SESSION_TYPE?.trim().toLowerCase() === "wayland" ||
    Boolean(env.WAYLAND_DISPLAY)
  );
}

function userRequestedVulkan(commandLine) {
  if (commandLine.hasSwitch("use-vulkan")) return true;
  const angle = getSwitchValue(commandLine, "use-angle").trim().toLowerCase();
  if (angle === "vulkan") return true;
  const enabled = splitFeatureList(getSwitchValue(commandLine, "enable-features"));
  return enabled.some(feature => WAYLAND_VULKAN_FEATURES.includes(featureName(feature)));
}

function appendDisabledFeatures(commandLine, features) {
  const existing = splitFeatureList(getSwitchValue(commandLine, "disable-features"));
  const existingNames = new Set(existing.map(featureName));
  const toAdd = features.filter(feature => !existingNames.has(feature));
  if (toAdd.length === 0) return [];
  if (existing.length > 0 && typeof commandLine.removeSwitch === "function") {
    commandLine.removeSwitch("disable-features");
  }
  commandLine.appendSwitch("disable-features", [...existing, ...toAdd].join(","));
  return toAdd;
}

/**
 * Apply Linux sandbox and Wayland/GPU safety switches before app ready.
 * Explicit user CLI flags always take precedence.
 */
function configureLinuxGraphics({ app, platform = process.platform, env = process.env }) {
  if (platform !== "linux") return { applied: false };

  const { commandLine } = app;
  const appliedSwitches = [];
  let hardwareAccelerationDisabled = false;

  if (!commandLine.hasSwitch("no-sandbox")) {
    commandLine.appendSwitch("no-sandbox");
    appliedSwitches.push("no-sandbox");
  }

  const shouldDisableGpu = env[DISABLE_GPU_ENV] === "1";
  if (
    shouldDisableGpu &&
    !commandLine.hasSwitch("disable-gpu") &&
    !commandLine.hasSwitch("ignore-gpu-blocklist")
  ) {
    if (typeof app.disableHardwareAcceleration === "function") {
      app.disableHardwareAcceleration();
      hardwareAccelerationDisabled = true;
    }
  }

  // On Wayland, Ozone GBM NV12 video-frame allocations fail repeatedly on
  // several Mesa/AMD and NVIDIA stacks, and Chromium's Wayland surface factory
  // rejects Vulkan unless X11 is used. Keep normal OpenGL/EGL acceleration
  // while avoiding both broken paths unless the user explicitly opted in.
  const wayland = isWaylandSession({ app, env });
  if (wayland && !hardwareAccelerationDisabled && !commandLine.hasSwitch("disable-gpu")) {
    if (
      !commandLine.hasSwitch("enable-gpu-memory-buffer-video-frames") &&
      !commandLine.hasSwitch("disable-gpu-memory-buffer-video-frames")
    ) {
      commandLine.appendSwitch("disable-gpu-memory-buffer-video-frames");
      appliedSwitches.push("disable-gpu-memory-buffer-video-frames");
    }

    if (!userRequestedVulkan(commandLine)) {
      const added = appendDisabledFeatures(commandLine, WAYLAND_VULKAN_FEATURES);
      if (added.length > 0) {
        appliedSwitches.push(`disable-features=${added.join(",")}`);
      }
    }
  }

  return {
    applied: true,
    wayland,
    hardwareAccelerationDisabled,
    appliedSwitches,
  };
}

module.exports = {
  DISABLE_GPU_ENV,
  WAYLAND_VULKAN_FEATURES,
  configureLinuxGraphics,
  isWaylandSession,
};
