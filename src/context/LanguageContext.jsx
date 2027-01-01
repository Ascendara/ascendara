import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import i18n, {
  languages,
  addLanguage,
  getClosestSupportedLanguage,
  isBundledLanguage,
} from "@/i18n";
import { holdLoad } from "@/lib/loadGate";
import { changeLanguage, getAvailableLanguages } from "@/services/app/languageService";

const LanguageContext = createContext();

export function LanguageProvider({ children }) {
  const [resourceRevision, setResourceRevision] = useState(0);
  const [language, setLanguage] = useState(() => i18n.language || "en");
  const userChangedRef = useRef(false);

  // Initialize language from electron settings
  useEffect(() => {
    let cancelled = false;
    const releaseLoad = holdLoad();

    const initLanguage = async () => {
      try {
        // Populate downloaded languages in the background so bundled locales
        // never wait on disk scans of LANG_DIR before loading.
        const availablePromise = getAvailableLanguages()
          .then(installed => {
            if (!cancelled) {
              installed.forEach(({ id, name, nativeName }) =>
                addLanguage(id, name, nativeName)
              );
            }
            return installed;
          })
          .catch(error => {
            console.warn("Failed to list available languages:", error);
            return [];
          });

        const settings = await window.electron.getSettings();
        if (cancelled || userChangedRef.current) return;

        const requestedLang = settings?.language || navigator.language;
        let targetLang;
        if (requestedLang && isBundledLanguage(requestedLang)) {
          targetLang = requestedLang;
        } else {
          await availablePromise;
          if (cancelled || userChangedRef.current) return;
          targetLang = getClosestSupportedLanguage(requestedLang);
        }

        // Keep the startup splash held while loading a local bundled chunk or
        // an already-downloaded language file so non-English users never see an
        // English flash, but release before any network translation download.
        if (!isBundledLanguage(targetLang)) {
          const hasLocalFile = await window.electron
            .getLanguageFile?.(targetLang)
            .catch(() => null);
          if (cancelled || userChangedRef.current) return;
          if (!hasLocalFile) {
            releaseLoad();
          }
        }

        try {
          await changeLanguage(targetLang);
          if (!cancelled && !userChangedRef.current) {
            setLanguage(targetLang);
          }
        } catch (error) {
          if (cancelled || userChangedRef.current) return;
          console.warn(
            `Failed to load language ${targetLang}, falling back to English`,
            error
          );
          await i18n.changeLanguage("en");
          if (!cancelled && !userChangedRef.current) {
            setLanguage("en");
          }
        }
      } catch (error) {
        if (cancelled || userChangedRef.current) return;
        console.error("Error loading language from settings:", error);
        // Fall back to English on error
        await i18n.changeLanguage("en");
        if (!cancelled && !userChangedRef.current) {
          setLanguage("en");
        }
      } finally {
        releaseLoad();
      }
    };

    initLanguage();
    return () => {
      cancelled = true;
      releaseLoad();
    };
  }, []);

  const setLanguageAndSave = useCallback(async newLanguage => {
    userChangedRef.current = true;
    try {
      await changeLanguage(newLanguage);
      setLanguage(newLanguage);
      await window.electron.saveSettings({ language: newLanguage });
    } catch (error) {
      console.error("Failed to change language:", error);
      throw error;
    }
  }, []);

  useEffect(() => {
    const onLanguageChanged = newLanguage => {
      setLanguage(newLanguage);
      setResourceRevision(revision => revision + 1);
    };
    const onResourcesAdded = code => {
      if (code === i18n.language) setResourceRevision(revision => revision + 1);
    };
    i18n.on("languageChanged", onLanguageChanged);
    i18n.store.on("added", onResourcesAdded);
    return () => {
      i18n.off("languageChanged", onLanguageChanged);
      i18n.store.off("added", onResourcesAdded);
    };
  }, []);

  useEffect(() => {
    // Set HTML lang attribute
    document.documentElement.lang = language;
  }, [language]);

  const value = useMemo(
    () => ({
      language,
      changeLanguage: setLanguageAndSave,
      languages,
      resourceRevision,
      t: i18n.t.bind(i18n),
    }),
    [language, setLanguageAndSave, resourceRevision]
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage() {
  const context = useContext(LanguageContext);
  if (!context) {
    throw new Error("useLanguage must be used within a LanguageProvider");
  }
  return context;
}
