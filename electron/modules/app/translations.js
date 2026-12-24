/** Language downloads, their progress, and installed language files. */
const fs = require("fs-extra");
const path = require("path");
const axios = require("axios");
const { ipcMain, BrowserWindow } = require("electron");
const { API_URL, LANG_DIR } = require("../core/config");

let activeJob = null;
const LANGUAGE_CODE = /^[a-z]{2,8}(?:-[a-z0-9]{2,8})*$/i;

function validateLanguageCode(code) {
  if (typeof code !== "string" || !LANGUAGE_CODE.test(code))
    throw new Error("Invalid language code");
  return code;
}

function sendProgress(progress) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed())
      window.webContents.send("translation-progress", progress);
  }
}

/** Earlier versions installed Hebrew as "iw"; the API only publishes "he". */
function migrateOldHebrew() {
  const old = path.join(LANG_DIR, "iw.json");
  const current = path.join(LANG_DIR, "he.json");
  try {
    if (!fs.existsSync(old)) return;
    if (fs.existsSync(current)) fs.removeSync(old);
    else fs.moveSync(old, current);
  } catch (error) {
    console.error("Failed to rename the old Hebrew language file:", error);
  }
}

function isTranslationRunning() {
  return activeJob !== null;
}

/**
 * Download a finished language file from the Ascendara API.
 * @throws with `unpublished` set when the API does not have the language
 */
async function downloadHostedLanguage(languageCode, { version, signal, onProgress }) {
  const response = await axios.get(
    `${API_URL}/language/${encodeURIComponent(languageCode)}`,
    {
      // The version keeps a cached copy of the previous release from being used.
      params: version === undefined ? undefined : { v: version },
      timeout: 60000,
      signal,
      validateStatus: status => status === 200 || status === 404,
      onDownloadProgress: event => onProgress(event.progress || 0),
    }
  );
  if (response.status === 404)
    throw Object.assign(new Error("This language is not available to download yet"), {
      unpublished: true,
    });
  const translation = response.data;
  if (
    !translation ||
    typeof translation !== "object" ||
    Array.isArray(translation) ||
    !Object.keys(translation).length
  )
    throw new Error("The downloaded language file is invalid");
  const target = path.join(LANG_DIR, `${languageCode}.json`);
  const temporary = path.join(LANG_DIR, `.translation-${process.pid}-${Date.now()}.part`);
  try {
    await fs.writeJson(temporary, translation);
    if (signal.aborted) throw new Error("Translation cancelled");
    await fs.move(temporary, target, { overwrite: true });
  } finally {
    await fs.remove(temporary).catch(console.error);
  }
}

/** Install or update a language. Only one can download at a time. */
async function runTranslation(languageCode, { version } = {}) {
  validateLanguageCode(languageCode);
  if (activeJob) throw new Error("A translation is already in progress");
  const job = { cancelled: false, abort: new AbortController(), progress: null };
  const report = (phase, progress, extra) => {
    job.progress = { languageCode, phase, progress, ...extra, timestamp: Date.now() };
    sendProgress(job.progress);
  };
  // Reserve the slot before async filesystem work, including background updates.
  activeJob = job;
  report("starting", 0);
  try {
    await fs.ensureDir(LANG_DIR);
    await downloadHostedLanguage(languageCode, {
      version,
      signal: job.abort.signal,
      onProgress: progress => report("downloading", progress),
    });
    activeJob = null;
    report("completed", 1);
    return true;
  } catch (error) {
    const failure = job.cancelled ? new Error("Translation cancelled") : error;
    activeJob = null;
    report(job.cancelled ? "cancelled" : "error", 0, { error: failure.message });
    throw failure;
  }
}

function registerTranslationHandlers() {
  migrateOldHebrew();
  // Invocation resolves after the output is saved; progress events drive the UI.
  ipcMain.handle("start-translation", (_, code) => runTranslation(code));
  ipcMain.handle("cancel-translation", () => {
    if (!activeJob) return false;
    activeJob.cancelled = true;
    activeJob.abort.abort();
    return true;
  });
  ipcMain.handle("get-translation-progress", () => activeJob?.progress || null);
  ipcMain.handle("get-language-file", async (_, code) => {
    const filename = path.join(LANG_DIR, `${validateLanguageCode(code)}.json`);
    return (await fs.pathExists(filename)) ? fs.readJson(filename) : null;
  });
  ipcMain.handle("get-downloaded-languages", async () => {
    await fs.ensureDir(LANG_DIR);
    const files = await fs.readdir(LANG_DIR);
    const installed = [];
    for (const filename of files) {
      const code = filename.slice(0, -5);
      if (!filename.endsWith(".json") || !LANGUAGE_CODE.test(code)) continue;
      try {
        const data = await fs.readJson(path.join(LANG_DIR, filename));
        if (
          data &&
          typeof data === "object" &&
          !Array.isArray(data) &&
          Object.keys(data).length
        )
          installed.push(code);
      } catch {
        /* A damaged file is not an installed language. */
      }
    }
    return installed;
  });
  ipcMain.handle("language-file-exists", async (_, filename) => {
    if (typeof filename !== "string" || !filename.endsWith(".json")) return false;
    const code = filename.slice(0, -5);
    if (!LANGUAGE_CODE.test(code)) return false;
    return fs.pathExists(path.join(LANG_DIR, filename));
  });
}

module.exports = {
  registerTranslationHandlers,
  runTranslation,
  isTranslationRunning,
};
