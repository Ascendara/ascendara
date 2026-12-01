import { ArrowRightLeft, Loader, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import PlayniteImportPanel from "@/components/PlayniteImportPanel";
import { usePlayniteImport } from "@/hooks/usePlayniteImport";

// Settings version of the welcome flow's Playnite import, for people who
// started using Ascendara before it existed or skipped it.
export default function PlayniteImportSettings() {
  const { t } = useTranslation();
  const playnite = usePlayniteImport();
  const { data, checking, hasData, result, importing, canImport, detect, runImport } =
    playnite;

  const status = !data
    ? null
    : !data.found
      ? t("playniteImport.notFound")
      : !data.running && !hasData
        ? t("playniteImport.nothingToImport")
        : null;

  return (
    <div className="space-y-4">
      {!data ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader className="h-4 w-4 animate-spin" />
          {t("playniteImport.checking")}
        </p>
      ) : status ? (
        <p className="text-sm text-muted-foreground">{status}</p>
      ) : (
        <PlayniteImportPanel playnite={playnite} />
      )}

      {data && !data.running && (
        <div className="flex flex-wrap gap-2">
          {hasData && !result && (
            <Button className="text-secondary" onClick={runImport} disabled={!canImport}>
              {importing ? (
                <Loader className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <ArrowRightLeft className="mr-2 h-4 w-4" />
              )}
              {importing
                ? t("playniteImport.importing")
                : t("playniteImport.importButton")}
            </Button>
          )}
          <Button variant="outline" onClick={detect} disabled={checking || importing}>
            <RefreshCw className={`mr-2 h-4 w-4 ${checking ? "animate-spin" : ""}`} />
            {t("playniteImport.checkAgain")}
          </Button>
        </div>
      )}
    </div>
  );
}
