const fs = require("fs");
const path = require("path");

// Installers, redistributables and tools that ship next to a game's executable
const NOT_THE_GAME = [
  "unins",
  "setup",
  "redist",
  "vcredist",
  "directx",
  "dxsetup",
  "quicksfv",
  "checksum",
  "md5",
  "readme",
  "crashreport",
  "crashpad",
];

// Folders of helper scripts and redistributables, never the game's launcher
const NOT_THE_GAME_DIRS = [
  "support",
  "__support",
  "redist",
  "_commonredist",
  "installer",
];
// Scripts that set the game up rather than start it
const NOT_A_LAUNCH_SCRIPT = /install|update|config|report|crash|steam/i;
// Extensions Linux game binaries ship with, besides none at all
const LINUX_BINARY = /^[^.]+$|\.(x86_64|x86|bin|64)$/i;

function isElf(file) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const magic = Buffer.alloc(4);
    return (
      fs.readSync(fd, magic, 0, 4, 0) === 4 && magic.toString("latin1") === "\x7fELF"
    );
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * The file that starts the game under `root`, or null. On Linux a native
 * build's launch script, else its largest Linux program; on macOS its .app;
 * otherwise (and when the release has no native build) the largest .exe that
 * isn't an installer or tool.
 */
function findGameExecutable(root, platform = process.platform) {
  const exes = [];
  const scripts = [];
  const programs = [];
  const apps = [];
  const isTool = name => NOT_THE_GAME.some(word => name.toLowerCase().includes(word));
  const walk = (dir, depth, helperDir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const lower = entry.name.toLowerCase();
      if (entry.isDirectory()) {
        if (platform === "darwin" && lower.endsWith(".app")) {
          if (!helperDir && !isTool(lower)) apps.push({ path: fullPath, depth });
          continue;
        }
        walk(fullPath, depth + 1, helperDir || NOT_THE_GAME_DIRS.includes(lower));
        continue;
      }
      if (!entry.isFile() || isTool(lower)) continue;
      if (lower.endsWith(".exe")) {
        try {
          exes.push({ path: fullPath, size: fs.statSync(fullPath).size });
        } catch {}
      } else if (platform === "linux" && !helperDir) {
        if (lower.endsWith(".sh")) {
          if (depth <= 1 && !NOT_A_LAUNCH_SCRIPT.test(lower))
            scripts.push({ path: fullPath, depth });
        } else if (LINUX_BINARY.test(lower) && isElf(fullPath)) {
          try {
            programs.push({ path: fullPath, size: fs.statSync(fullPath).size });
          } catch {}
        }
      }
    }
  };
  walk(root, 0, false);
  const shallowest = list => list.sort((a, b) => a.depth - b.depth)[0]?.path;
  const largest = list => list.sort((a, b) => b.size - a.size)[0]?.path;
  return (
    shallowest(apps) || shallowest(scripts) || largest(programs) || largest(exes) || null
  );
}

/** A repack installer (setup.exe and the like) at the top of `root`, or null. */
function findInstaller(root) {
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  const installer = entries.find(
    e => e.isFile() && /^(setup|install(er)?).*\.exe$/i.test(e.name)
  );
  return installer ? path.join(root, installer.name) : null;
}

module.exports = { findGameExecutable, findInstaller };
