import { extraLanguages } from "./extraLanguages";

// Base languages that come with the app
export const baseLanguages = {
  en: { name: "English", nativeName: "English" },
  ar: { name: "Arabic", nativeName: "العربية" },
  bn: { name: "Bengali", nativeName: "বাংলা" },
  es: { name: "Spanish", nativeName: "Español" },
  hi: { name: "Hindi", nativeName: "हिन्दी" },
  ja: { name: "Japanese", nativeName: "日本語" },
  pt: { name: "Portuguese", nativeName: "Português" },
  ru: { name: "Russian", nativeName: "Русский" },
  "zh-CN": { name: "Chinese (Simplified)", nativeName: "简体中文" },
  it: { name: "Italian", nativeName: "Italiano" },
  de: { name: "German", nativeName: "Deutsch" },
  fr: { name: "French", nativeName: "Français" },
};

// Every language Ascendara offers, bundled or downloaded on first use
export const languageCatalog = Object.entries({ ...extraLanguages, ...baseLanguages })
  .filter(([id]) => id !== "iw") // old code for Hebrew, listed as "he"
  .map(([id, info]) => ({ id, ...info }))
  .sort((a, b) => a.name.localeCompare(b.name, "en"));

const byId = new Map(languageCatalog.map(lang => [lang.id, lang]));

// Codes systems report that differ from the ones Ascendara uses
const ALIASES = { fil: "tl", iw: "he", jv: "jw", nb: "no", nn: "no" };

export const getLanguageInfo = id => byId.get(id) || { id, name: id, nativeName: id };

/** The offered language for a system language tag such as "ko-KR", or null. */
export function matchLanguage(tag) {
  if (!tag) return null;
  if (byId.has(tag)) return tag;
  const [base, ...rest] = tag.toLowerCase().split("-");
  if (base === "zh")
    return rest.some(part => ["hant", "tw", "hk", "mo"].includes(part))
      ? "zh-TW"
      : "zh-CN";
  const id = ALIASES[base] || base;
  return byId.has(id) ? id : null;
}

/** The current language, the system's languages, then English. */
export function suggestedLanguages(current, systemTags = []) {
  const ids = [current, ...systemTags.map(matchLanguage), "en"];
  return [...new Set(ids)].filter(id => byId.has(id)).map(id => byId.get(id));
}

const fold = text =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

/** Search by English name, native name or code, ignoring accents. */
export function searchLanguages(query) {
  const wanted = fold(query.trim());
  if (!wanted) return languageCatalog;
  return languageCatalog.filter(({ id, name, nativeName }) =>
    [id, name, nativeName].some(text => fold(text).includes(wanted))
  );
}
