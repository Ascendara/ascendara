import { useCallback, useEffect, useState } from "react";
import { Cpu, ExternalLink, FolderOpen, Loader, RefreshCw, Wrench } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { OptionSelect } from "@/components/HighballSettings";
import { useLanguage } from "@/context/LanguageContext";

const MB = 1048576;

/**
 * VODKA, the Xbox Series compatibility layer some games are played through.
 * Ascendara installs and updates it on its own; on the download page this
 * explains that and can set it up early, and for an installed game it holds
 * VODKA's console preset and a way into its own launcher for graphics,
 * controls and mods.
 */
export default function VodkaPanel({ installed = false }) {
  const { t } = useLanguage();
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(null);
  const [progress, setProgress] = useState(null);

  const refresh = useCallback(async () => {
    try {
      setStatus((await window.electron?.vodkaGetStatus?.()) || null);
    } catch {
      setStatus(null);
    }
  }, []);

  useEffect(() => {
    refresh();
    return window.electron?.onVodkaSetupProgress?.(update => {
      setProgress(update?.stage === "done" ? null : update);
      if (update?.stage === "done") refresh();
    });
  }, [refresh]);

  if (!status) return null;

  const run = async (key, action, successKey) => {
    setBusy(key);
    try {
      const result = await action();
      if (result?.success === false) throw new Error(result.error);
      if (result?.status) setStatus(result.status);
      if (successKey) toast.success(t(successKey));
    } catch (error) {
      toast.error(t("vodka.setupFailed"), { description: error.message });
    } finally {
      setBusy(null);
      setProgress(null);
      refresh();
    }
  };

  const progressText = progress
    ? `${progress.message}${
        progress.totalBytes
          ? ` (${Math.round(progress.receivedBytes / MB)} / ${Math.round(progress.totalBytes / MB)} MB)`
          : ""
      }`
    : null;

  return (
    <section className="space-y-3 rounded-xl bg-card p-5 shadow">
      <div className="flex items-center gap-2">
        <Cpu className="h-4 w-4 text-primary" />
        <span className="text-sm font-medium">{t("vodka.title")}</span>
        {status.version && (
          <span className="ml-auto text-xs text-muted-foreground">{status.version}</span>
        )}
      </div>

      <p className="text-xs text-muted-foreground">{t("vodka.description")}</p>

      {!status.supported ? (
        <p className="text-xs text-red-500">{t("vodka.windowsOnly")}</p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">{t("vodka.requirements")}</p>

          {progressText && (
            <p className="flex items-center gap-2 text-xs text-primary">
              <Loader className="h-3 w-3 shrink-0 animate-spin" />
              <span className="min-w-0 truncate">{progressText}</span>
            </p>
          )}

          {!status.installed || !status.runtimesReady ? (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">{t("vodka.notInstalled")}</p>
              <Button
                size="sm"
                variant="outline"
                className="h-8 w-full gap-1 text-xs"
                disabled={!!busy}
                onClick={() =>
                  run("setup", () => window.electron.vodkaSetup(), "vodka.ready")
                }
              >
                {busy === "setup" ? (
                  <Loader className="h-3 w-3 animate-spin" />
                ) : (
                  <Wrench className="h-3 w-3" />
                )}
                {t("vodka.setUpNow")}
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">{t("vodka.ready")}</p>
          )}

          {installed && status.installed && (
            <>
              <label className="block space-y-1">
                <span className="text-xs text-muted-foreground">
                  {t("vodka.console")}
                </span>
                <OptionSelect
                  className="h-8 text-xs"
                  value={status.console}
                  onChange={value =>
                    run("console", () => window.electron.vodkaSetConsole(value))
                  }
                  options={[
                    { value: "series-s", label: t("vodka.consoleSeriesS") },
                    { value: "series-x", label: t("vodka.consoleSeriesX") },
                  ]}
                />
              </label>
              <p className="text-xs text-muted-foreground">{t("vodka.consoleHint")}</p>

              <Button
                size="sm"
                variant="outline"
                className="h-8 w-full gap-1 text-xs"
                disabled={!status.launcherAvailable}
                onClick={() => run("launcher", () => window.electron.vodkaOpenLauncher())}
              >
                <ExternalLink className="h-3 w-3" />
                {t("vodka.openLauncher")}
              </Button>
              <p className="text-xs text-muted-foreground">{t("vodka.launcherHint")}</p>

              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 flex-1 gap-1 text-xs"
                  disabled={!!busy}
                  onClick={() =>
                    run(
                      "update",
                      () => window.electron.vodkaSetup({ forceUpdateCheck: true }),
                      "vodka.upToDate"
                    )
                  }
                >
                  {busy === "update" ? (
                    <Loader className="h-3 w-3 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3 w-3" />
                  )}
                  {t("vodka.checkUpdates")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 flex-1 gap-1 text-xs"
                  disabled={!!busy}
                  onClick={() =>
                    run(
                      "repair",
                      () => window.electron.vodkaRepairRuntimes(),
                      "vodka.repaired"
                    )
                  }
                >
                  {busy === "repair" ? (
                    <Loader className="h-3 w-3 animate-spin" />
                  ) : (
                    <Wrench className="h-3 w-3" />
                  )}
                  {t("vodka.repairRuntimes")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 px-2"
                  title={t("vodka.openFolder")}
                  onClick={() => window.electron.vodkaOpenFolder()}
                >
                  <FolderOpen className="h-3 w-3" />
                </Button>
              </div>
            </>
          )}
        </>
      )}

      <p className="text-[11px] text-muted-foreground/80">{t("vodka.credit")}</p>
    </section>
  );
}
