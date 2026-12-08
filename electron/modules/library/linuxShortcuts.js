/**
 * Linux Game Shortcuts
 * A shortcut is a .desktop entry, on the desktop or in the applications menu,
 * that starts the game through an ascendara://play link, the same way Steam
 * shortcuts do, so runners and playtime keep working. The link carries a
 * token kept on this machine, so a web page opening the scheme can't start games.
 */

const fs = require("fs-extra");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");
const { launchToken, appName } = require("./macShortcuts");

const COVER_FILES = [
  "grid.ascendara.png",
  "grid.ascendara.jpg",
  "header.ascendara.png",
  "header.ascendara.jpg",
];

function desktopDirectory() {
  try {
    const dir = execFileSync("xdg-user-dir", ["DESKTOP"], {
      encoding: "utf8",
      timeout: 2000,
    }).trim();
    if (dir && dir !== os.homedir()) return dir;
  } catch {}
  return path.join(os.homedir(), "Desktop");
}

function applicationsDirectory() {
  const dataHome =
    process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return path.join(dataHome, "applications");
}

// One argument of an Exec key: quoted, with the characters the spec reserves
// escaped inside quotes and % doubled so it isn't read as a field code
function execArg(value) {
  const escaped = String(value)
    .replace(/[\\"`$]/g, "\\$&")
    .replace(/%/g, "%%");
  return `"${escaped}"`;
}

// Values of other keys: no line breaks, backslashes escaped
function entryValue(value) {
  return String(value)
    .replace(/\\/g, "\\\\")
    .replace(/[\r\n\t]/g, " ");
}

function fileName(game) {
  return `${appName(game)}.desktop`;
}

/**
 * Write the shortcut for a game into a directory and return its path.
 * launchTarget is the executable (and leading arguments) that starts Ascendara.
 */
async function createLinuxShortcut({ game, directory }, targetDirectory, launchTarget) {
  const encoded = Buffer.from(game, "utf8").toString("base64url");
  const url = `ascendara://play/${encoded}?t=${launchToken()}&b=1`;
  const exec = [launchTarget.exe, ...launchTarget.args, url].map(execArg).join(" ");
  const icon = (directory ? COVER_FILES : [])
    .map(file => path.join(directory, file))
    .find(file => fs.existsSync(file));

  const lines = [
    "[Desktop Entry]",
    "Type=Application",
    "Version=1.0",
    `Name=${entryValue(game)}`,
    `Comment=${entryValue(`Play ${game} with Ascendara`)}`,
    // String escapes are undone before quoting is, so backslashes are doubled again
    `Exec=${entryValue(exec)}`,
    ...(icon ? [`Icon=${entryValue(icon)}`] : []),
    "Terminal=false",
    "Categories=Game;",
    "",
  ];

  await fs.ensureDir(targetDirectory);
  const file = path.join(targetDirectory, fileName(game));
  await fs.writeFile(file, lines.join("\n"));
  await fs.chmod(file, 0o755);
  // GNOME only runs desktop launchers it has been told to trust
  try {
    execFileSync("gio", ["set", file, "metadata::trusted", "true"], { timeout: 2000 });
  } catch {}
  return file;
}

function deleteLinuxShortcut(game, targetDirectory) {
  const file = path.join(targetDirectory, fileName(game));
  if (!fs.existsSync(file)) return false;
  fs.unlinkSync(file);
  return true;
}

module.exports = {
  createLinuxShortcut,
  deleteLinuxShortcut,
  desktopDirectory,
  applicationsDirectory,
};
