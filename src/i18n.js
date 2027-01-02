import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "./translations/en.json";
import realDebridResources from "./i18n/realDebridResources";
import featureCenterResources from "./i18n/featureCenterResources";
import { baseLanguages } from "./lib/languages";

export { baseLanguages };

// Static map of dynamic import loaders so Vite splits each non-English bundled
// locale into its own on-demand chunk instead of bloating the entry bundle.
const bundledLocaleLoaders = {
  ar: () => import("./translations/ar.json"),
  bn: () => import("./translations/bn.json"),
  de: () => import("./translations/de.json"),
  es: () => import("./translations/es.json"),
  fr: () => import("./translations/fr.json"),
  hi: () => import("./translations/hi.json"),
  it: () => import("./translations/it.json"),
  ja: () => import("./translations/ja.json"),
  pt: () => import("./translations/pt.json"),
  ru: () => import("./translations/ru.json"),
  "zh-CN": () => import("./translations/zh-CN.json"),
};

const loadedBundledLocales = new Set(["en"]);
const pendingBundledLoads = new Map();

// All available languages, including downloaded ones
export const languages = { ...baseLanguages };

// Function to add a new language to the available languages
export const addLanguage = (code, name, nativeName) => {
  if (!languages[code]) {
    languages[code] = { name, nativeName };
  }
};

// Function to check if a language file exists in the languages folder
export const isExtraLanguageFile = async lang => {
  try {
    const { electron } = window;
    return await electron.languageFileExists(`${lang}.json`);
  } catch (err) {
    return false;
  }
};

// Function to check if a language is supported
export const isSupportedLanguage = lang => {
  return Object.hasOwn(languages, lang);
};

// Function to get the closest supported language
export const getClosestSupportedLanguage = lang => {
  if (!lang) return "en";
  // Hebrew's old code, still saved in the settings of earlier versions
  if (lang === "iw") lang = "he";
  if (isSupportedLanguage(lang)) return lang;

  // Try to match language without region code
  const baseLang = lang.split("-")[0];
  const match = Object.keys(languages).find(code => code.startsWith(baseLang));
  return match || "en";
};

export const isBundledLanguage = code =>
  code === "en" || Object.hasOwn(bundledLocaleLoaders, code);

export const isBundledLanguageLoaded = code => loadedBundledLocales.has(code);

// Apply supplemental in-repo copy overlays (Real-Debrid, Feature Center) once a
// locale's base bundle is loaded, so we never pre-populate partial namespaces
// for unloaded locales.
export const applyLocaleOverlays = code => {
  if (code === "en") {
    i18n.addResourceBundle(
      "en",
      "translation",
      { realDebrid: realDebridResources },
      true,
      true
    );
  }
  if (Object.hasOwn(featureCenterResources, code)) {
    i18n.addResourceBundle(code, "translation", featureCenterResources[code], true, true);
  }
};

/**
 * Lazily load a bundled non-English translation chunk on demand.
 * Concurrent calls for the same locale share one in-flight import.
 */
export const loadBundledLanguage = code => {
  if (code === "en" || loadedBundledLocales.has(code)) {
    return Promise.resolve(true);
  }
  if (!Object.hasOwn(bundledLocaleLoaders, code)) {
    return Promise.resolve(false);
  }
  if (pendingBundledLoads.has(code)) {
    return pendingBundledLoads.get(code);
  }
  const loadPromise = bundledLocaleLoaders[code]()
    .then(module => {
      const translation = module?.default ?? module;
      if (
        !translation ||
        typeof translation !== "object" ||
        Array.isArray(translation) ||
        !Object.keys(translation).length
      ) {
        throw new Error(`Bundled translation for ${code} is missing or invalid`);
      }
      i18n.addResourceBundle(code, "translation", translation, true, true);
      applyLocaleOverlays(code);
      loadedBundledLocales.add(code);
      return true;
    })
    .finally(() => {
      if (pendingBundledLoads.get(code) === loadPromise) {
        pendingBundledLoads.delete(code);
      }
    });
  pendingBundledLoads.set(code, loadPromise);
  return loadPromise;
};

// Initialize i18next with English synchronously as the default and fallback;
// other bundled locales load on demand via loadBundledLanguage().
i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
  },
  lng: "en",
  fallbackLng: "en",
  interpolation: {
    escapeValue: false,
  },
});

applyLocaleOverlays("en");

export default i18n;
