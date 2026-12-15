import { useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  FolderOpen,
  Gamepad2,
  Loader,
  RefreshCw,
  Trash2,
  Wrench,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { OptionSelect } from "@/components/HighballSettings";
import { useLanguage } from "@/context/LanguageContext";
import useVodka from "@/hooks/useVodka";
import curatedGames from "../../electron/modules/library/curated-games.json";
import gtaViLogo from "@/assets/games/gta-vi-logo.svg";

const VODKA_GAMES = curatedGames
  .filter(game => game.runtime === "vodka")
  .map(game => game.details?.name)
  .filter(Boolean);

const REPO_URL = "https://github.com/skuza-oss/vodka";

/** The Windows Compatibility section of Settings: VODKA for Xbox Series games. */
export default function VodkaSettings() {
  const { t } = useLanguage();
  const { status, busy, progressText, run } = useVodka();
  const [confirmRemove, setConfirmRemove] = useState(false);

  if (!status) return null;

  const ready = status.installed && status.runtimesReady;
  const missingRuntimes = Array.isArray(status.missingRuntimes)
    ? status.missingRuntimes
    : [];
  const spinner = key =>
    busy === key ? <Loader className="h-4 w-4 animate-spin" /> : null;

  return (
    <div className="space-y-6">
      <div className="group relative overflow-hidden rounded-xl border border-border/60 bg-card p-6 shadow-sm">
        {/* Vice City dusk, kept faint so it reads on any theme */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-gradient-to-br from-fuchsia-500/10 via-orange-400/[0.06] to-violet-600/10"
        />
        <img
          src={gtaViLogo}
          alt=""
          aria-hidden
          draggable={false}
          className="pointer-events-none absolute right-6 top-1/2 h-28 -translate-y-1/2 rotate-[-6deg] select-none opacity-20 transition-all duration-700 ease-out [mask-image:linear-gradient(to_left,black_60%,transparent)] group-hover:rotate-[-3deg] group-hover:scale-105 group-hover:opacity-30"
        />
        <div className="relative space-y-1 sm:pr-40">
          <h3 className="mb-0 text-lg font-semibold tracking-tight text-foreground">
            {t("settings.vodka.title")}
          </h3>
          <p className="max-w-2xl text-sm text-muted-foreground">
            {t("settings.vodka.description")}
          </p>
        </div>
      </div>

      {VODKA_GAMES.length > 0 && (
        <div className="space-y-2">
          <label className="text-sm font-medium">{t("settings.vodka.games")}</label>
          <div className="flex flex-wrap gap-2">
            {VODKA_GAMES.map(name => (
              <span
                key={name}
                className="flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1 text-xs font-medium text-primary"
              >
                <Gamepad2 className="h-3 w-3" />
                {name}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-2">
        <label className="text-sm font-medium">{t("settings.vodka.howTitle")}</label>
        <ol className="max-w-2xl list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          <li>{t("settings.vodka.howDownload")}</li>
          <li>{t("settings.vodka.howPlay")}</li>
          <li>{t("settings.vodka.howFirstLaunch")}</li>
        </ol>
        <p className="max-w-2xl text-xs text-muted-foreground">
          {t("vodka.requirements")}
        </p>
      </div>

      {!status.supported ? (
        <p className="text-sm text-red-500">{t("vodka.windowsOnly")}</p>
      ) : (
        <>
          <div className="space-y-3 rounded-lg border border-border/60 p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium">
                  {status.installed
                    ? t("settings.vodka.installed", { version: status.version })
                    : t("settings.vodka.notInstalled")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {ready
                    ? t("settings.vodka.runtimesReady")
                    : t("settings.vodka.setUpHint")}
                </p>
                {ready && missingRuntimes.length > 0 && (
                  <p className="text-xs text-yellow-500">
                    {t("settings.vodka.missingRuntimes", {
                      runtimes: missingRuntimes.join(", "),
                    })}
                  </p>
                )}
              </div>
              {ready ? (
                <CheckCircle2 className="h-5 w-5 shrink-0 text-green-500" />
              ) : (
                <Button
                  size="sm"
                  className="shrink-0 gap-2 text-secondary"
                  disabled={!!busy}
                  onClick={() =>
                    run("setup", () => window.electron.vodkaSetup(), "vodka.ready")
                  }
                >
                  {spinner("setup") || <Wrench className="h-4 w-4" />}
                  {t("vodka.setUpNow")}
                </Button>
              )}
            </div>
            {progressText && (
              <p className="flex items-center gap-2 text-xs text-primary">
                <Loader className="h-3 w-3 shrink-0 animate-spin" />
                <span className="min-w-0 truncate">{progressText}</span>
              </p>
            )}
            {status.installed && (
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-2"
                  disabled={!!busy}
                  onClick={() =>
                    run(
                      "update",
                      () => window.electron.vodkaSetup({ forceUpdateCheck: true }),
                      "vodka.upToDate"
                    )
                  }
                >
                  {spinner("update") || <RefreshCw className="h-4 w-4" />}
                  {t("vodka.checkUpdates")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-2"
                  disabled={!!busy}
                  onClick={() =>
                    run(
                      "repair",
                      () => window.electron.vodkaRepairRuntimes(),
                      "vodka.repaired"
                    )
                  }
                >
                  {spinner("repair") || <Wrench className="h-4 w-4" />}
                  {t("vodka.repairRuntimes")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-2"
                  onClick={() => window.electron.vodkaOpenFolder()}
                >
                  <FolderOpen className="h-4 w-4" />
                  {t("vodka.openFolder")}
                </Button>
              </div>
            )}
          </div>

          <div className="flex items-start justify-between gap-6">
            <div className="space-y-1">
              <label className="text-sm font-medium">
                {t("settings.vodka.autoUpdate")}
              </label>
              <p className="max-w-2xl text-xs text-muted-foreground">
                {t("settings.vodka.autoUpdateHint")}
              </p>
            </div>
            <Switch
              checked={status.autoUpdate !== false}
              disabled={!!busy}
              onCheckedChange={enabled =>
                run("autoUpdate", () => window.electron.vodkaSetAutoUpdate(enabled))
              }
            />
          </div>

          <div className="space-y-3">
            <label className="text-sm font-medium">{t("vodka.console")}</label>
            <OptionSelect
              value={status.console}
              onChange={value =>
                run("console", () => window.electron.vodkaSetConsole(value))
              }
              options={[
                { value: "series-s", label: t("vodka.consoleSeriesS") },
                { value: "series-x", label: t("vodka.consoleSeriesX") },
              ]}
            />
            <p className="text-xs text-muted-foreground">{t("vodka.consoleHint")}</p>
          </div>

          <div className="space-y-3">
            <label className="text-sm font-medium">
              {t("settings.vodka.gameSettings")}
            </label>
            <p className="max-w-2xl text-xs text-muted-foreground">
              {t("vodka.launcherHint")}
            </p>
            <Button
              variant="outline"
              className="gap-2"
              disabled={!status.launcherAvailable}
              onClick={() => run("launcher", () => window.electron.vodkaOpenLauncher())}
            >
              <ExternalLink className="h-4 w-4" />
              {t("vodka.openLauncher")}
            </Button>
            {!status.launcherAvailable && (
              <p className="text-xs text-muted-foreground">
                {t("settings.vodka.launcherAfterSetup")}
              </p>
            )}
          </div>

          {status.installed && (
            <div className="flex items-start justify-between gap-6">
              <div className="space-y-1">
                <label className="text-sm font-medium">
                  {t("settings.vodka.remove")}
                </label>
                <p className="max-w-2xl text-xs text-muted-foreground">
                  {t("settings.vodka.removeHint")}
                </p>
              </div>
              <Button
                variant={confirmRemove ? "destructive" : "outline"}
                className="shrink-0 gap-2"
                disabled={!!busy}
                onBlur={() => setConfirmRemove(false)}
                onClick={() => {
                  if (!confirmRemove) {
                    setConfirmRemove(true);
                    return;
                  }
                  setConfirmRemove(false);
                  run(
                    "remove",
                    () => window.electron.vodkaUninstall(),
                    "settings.vodka.removed"
                  );
                }}
              >
                {spinner("remove") || <Trash2 className="h-4 w-4" />}
                {confirmRemove
                  ? t("settings.vodka.removeConfirm")
                  : t("settings.vodka.remove")}
              </Button>
            </div>
          )}
        </>
      )}

      <p className="text-xs text-muted-foreground">
        {t("vodka.credit")}{" "}
        <button
          type="button"
          className="text-primary hover:underline"
          onClick={() => window.electron.openURL(REPO_URL)}
        >
          {t("settings.vodka.project")}
        </button>
      </p>
    </div>
  );
}
