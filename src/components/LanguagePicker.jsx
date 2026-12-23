import { useEffect, useMemo, useState } from "react";
import { Check, Loader, Search } from "lucide-react";
import { toast } from "sonner";
import { useLanguage } from "@/context/LanguageContext";
import { Input } from "@/components/ui/input";
import GameInfoLanguageBadge from "@/components/GameInfoLanguageBadge";
import {
  cancelTranslation,
  getDownloadedLanguages,
  onLanguageListChange,
  onTranslationProgress,
} from "@/services/app/languageService";
import {
  baseLanguages,
  languageCatalog,
  searchLanguages,
  suggestedLanguages,
} from "@/lib/languages";
import { cn } from "@/lib/utils";

/**
 * Every language in one searchable list. Choosing one downloads it when needed,
 * then switches to it. onSelect replaces the default switch; onSelected runs after.
 */
export default function LanguagePicker({
  onSelect,
  onSelected,
  className,
  listClassName,
}) {
  const { language, changeLanguage, t } = useLanguage();
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState(null);
  const [progress, setProgress] = useState(null);
  const [installed, setInstalled] = useState([]);
  // Kept from when the picker opened, so rows don't move under the pointer
  const [suggested] = useState(() => suggestedLanguages(language, navigator.languages));

  useEffect(() => {
    const load = () => getDownloadedLanguages().then(setInstalled);
    load();
    return onLanguageListChange(load);
  }, []);
  useEffect(() => onTranslationProgress(setProgress), []);

  const results = useMemo(() => searchLanguages(query), [query]);
  const others = useMemo(
    () => languageCatalog.filter(lang => !suggested.includes(lang)),
    [suggested]
  );

  const select = async lang => {
    if (lang.id === language) {
      onSelected?.(lang.id);
      return;
    }
    setPending(lang.id);
    try {
      await (onSelect || changeLanguage)(lang.id);
      onSelected?.(lang.id);
    } catch (error) {
      if (!String(error?.message).toLowerCase().includes("cancelled"))
        toast.error(
          t("settings.languagePicker.changeFailed", { language: lang.nativeName })
        );
    } finally {
      setPending(null);
    }
  };

  const renderRows = list => (
    <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
      {list.map(lang => {
        const current = language === lang.id;
        const needsDownload = !baseLanguages[lang.id] && !installed.includes(lang.id);
        return (
          <button
            key={lang.id}
            type="button"
            role="radio"
            aria-checked={current}
            aria-busy={pending === lang.id || undefined}
            // Only one language can download at a time
            disabled={Boolean(pending) || (Boolean(progress) && needsDownload)}
            onClick={() => select(lang)}
            className={cn(
              "flex min-w-0 items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50",
              current ? "border-primary bg-primary/5" : "border-transparent",
              pending === lang.id && "disabled:opacity-100"
            )}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium" lang={lang.id}>
                {lang.nativeName}
              </span>
              {lang.name !== lang.nativeName && (
                <span className="block truncate text-xs text-muted-foreground">
                  {lang.name}
                </span>
              )}
            </span>
            <GameInfoLanguageBadge code={lang.id} />
            {pending === lang.id ? (
              <Loader className="h-4 w-4 shrink-0 animate-spin text-primary" />
            ) : (
              current && <Check className="h-4 w-4 shrink-0 text-primary" />
            )}
          </button>
        );
      })}
    </div>
  );

  return (
    <div className={cn("flex min-h-0 flex-col gap-3 text-left", className)}>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          className="pl-9"
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder={t("settings.extraLanguagesPanel.searchLanguages")}
          aria-label={t("settings.extraLanguagesPanel.searchLanguages")}
        />
      </div>
      <div
        role="radiogroup"
        aria-label={t("settings.languageSettings")}
        className={cn("min-h-0 flex-1 overflow-y-auto pr-1", listClassName)}
      >
        {query.trim() ? (
          results.length ? (
            renderRows(results)
          ) : (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {t("search.noResults")}
            </p>
          )
        ) : (
          <>
            <p className="mb-1 px-3 text-xs font-medium text-muted-foreground">
              {t("settings.languagePicker.suggested")}
            </p>
            {renderRows(suggested)}
            <div className="my-3 border-t border-border" />
            {renderRows(others)}
          </>
        )}
      </div>
      <div className="flex min-h-5 items-center justify-between gap-4 text-xs text-muted-foreground">
        <span>{t("settings.languagePicker.aiNote")}</span>
        {pending && progress?.languageCode === pending && (
          <button
            type="button"
            className="shrink-0 font-medium text-primary hover:underline"
            onClick={() => cancelTranslation().catch(console.error)}
          >
            {t("common.cancel")}
          </button>
        )}
      </div>
    </div>
  );
}
