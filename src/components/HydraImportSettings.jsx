import { ArrowRightLeft, Loader, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import HydraImportPanel from "@/components/HydraImportPanel";
import { useHydraImport } from "@/hooks/useHydraImport";

// Settings version of the welcome flow's Hydra step, for people who started
// using Ascendara before it existed or skipped it.
export default function HydraImportSettings() {
  const { t } = useTranslation();
  const hydra = useHydraImport();
  const { data, checking, hasData, result, importing, canImport, detect, runImport } =
    hydra;

  const status = !data
    ? null
    : !data.found
      ? t("hydraImport.notFound")
      : !data.running && !hasData
        ? t("hydraImport.nothingToImport")
        : null;

  return (
    <div className="space-y-4">
      {!data ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader className="h-4 w-4 animate-spin" />
          {t("hydraImport.checking")}
        </p>
      ) : status ? (
        <p className="text-sm text-muted-foreground">{status}</p>
      ) : (
        <HydraImportPanel hydra={hydra} />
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
              {importing ? t("hydraImport.importing") : t("hydraImport.importButton")}
            </Button>
          )}
          <Button variant="outline" onClick={detect} disabled={checking || importing}>
            <RefreshCw className={`mr-2 h-4 w-4 ${checking ? "animate-spin" : ""}`} />
            {t("hydraImport.checkAgain")}
          </Button>
        </div>
      )}
    </div>
  );
}
