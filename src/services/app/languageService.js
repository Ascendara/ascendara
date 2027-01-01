import i18n from "i18next";
import {
  addLanguage,
  applyLocaleOverlays,
  isBundledLanguage,
  isBundledLanguageLoaded,
  loadBundledLanguage,
} from "@/i18n";
import { baseLanguages, getLanguageInfo } from "@/lib/languages";

const { electron } = window;
const progressListeners = new Set();
const languageListeners = new Set();
let currentTranslation = null;
let pendingDownload = null;
let progressRevision = 0;

function publishProgress(progress) {
  currentTranslation = progress;
  progressListeners.forEach(listener => listener(progress));
}

function notifyLanguageListChange() {
  languageListeners.forEach(listener => listener());
}

async function loadLanguage(code, preloadedTranslation = null) {
  const translation = preloadedTranslation ?? (await electron.getLanguageFile(code));
  if (
    !translation ||
    typeof translation !== "object" ||
    Array.isArray(translation) ||
    !Object.keys(translation).length
  ) {
    throw new Error("The language file is missing or invalid");
  }
  i18n.addResourceBundle(code, "translation", translation, true, true);
  applyLocaleOverlays(code);
  const info = getLanguageInfo(code);
  addLanguage(code, info.name, info.nativeName);
  notifyLanguageListChange();
  return translation;
}

electron.onTranslationProgress(progress => {
  if (!progress) return;
  progressRevision += 1;
  if (["completed", "error", "cancelled"].includes(progress.phase)) {
    progressListeners.forEach(listener => listener(progress));
    publishProgress(null);
    // Background updates also refresh bundles already loaded in this renderer.
    if (
      progress.phase === "completed" &&
      pendingDownload?.code !== progress.languageCode
    ) {
      loadLanguage(progress.languageCode).catch(error =>
        console.error("Failed to reload language:", error)
      );
    }
    return;
  }
  publishProgress(progress);
});

// Restore an in-flight job after a renderer reload without replacing newer events.
const initialRevision = progressRevision;
electron
  .getTranslationProgress()
  .then(progress => {
    if (
      progressRevision === initialRevision &&
      progress &&
      !["completed", "error", "cancelled"].includes(progress.phase)
    )
      publishProgress(progress);
  })
  .catch(error => console.error("Failed to read translation progress:", error));

export const getCurrentTranslation = () => currentTranslation;
export const onTranslationProgress = listener => {
  progressListeners.add(listener);
  listener(currentTranslation);
  return () => progressListeners.delete(listener);
};
export const onLanguageListChange = listener => {
  languageListeners.add(listener);
  return () => languageListeners.delete(listener);
};

export const downloadLanguage = languageCode => {
  if (pendingDownload) {
    if (pendingDownload.code === languageCode) return pendingDownload.promise;
    return Promise.reject(new Error("A translation is already in progress"));
  }
  if (currentTranslation)
    return Promise.reject(new Error("A translation is already in progress"));
  const request = { code: languageCode };
  pendingDownload = request;
  publishProgress({ languageCode, phase: "starting", progress: 0 });
  request.promise = (async () => {
    try {
      const cached = await electron.getLanguageFile(languageCode);
      if (!cached) {
        const success = await electron.startTranslation(languageCode);
        if (!success) throw new Error("Failed to start translation");
      }
      const translation = await loadLanguage(languageCode);
      return translation;
    } finally {
      if (pendingDownload === request) pendingDownload = null;
      if (currentTranslation?.languageCode === languageCode) publishProgress(null);
    }
  })();
  return request.promise;
};

export const cancelTranslation = async () => {
  await electron.cancelTranslation();
  // Keep the controls locked until the process actually exits.
};

export const isLanguageLoaded = code =>
  isBundledLanguage(code)
    ? isBundledLanguageLoaded(code)
    : i18n.hasResourceBundle(code, "translation");

export const changeLanguage = async code => {
  if (!isLanguageLoaded(code)) {
    if (isBundledLanguage(code)) {
      await loadBundledLanguage(code);
    } else {
      const existing = await electron.getLanguageFile(code);
      if (existing) {
        // Installed languages remain selectable while another language is updating.
        await loadLanguage(code, existing);
      } else {
        await downloadLanguage(code);
      }
    }
  }
  await i18n.changeLanguage(code);
};

export const getDownloadedLanguages = async () => {
  try {
    return await electron.getDownloadedLanguages();
  } catch (error) {
    console.error("Failed to list downloaded languages:", error);
    return [];
  }
};

/** Languages that work offline: the bundled ones and those already downloaded. */
export const getAvailableLanguages = async () => {
  const downloaded = await getDownloadedLanguages();
  return [...new Set([...Object.keys(baseLanguages), ...downloaded])].map(
    getLanguageInfo
  );
};
