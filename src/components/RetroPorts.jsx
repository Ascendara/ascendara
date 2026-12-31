import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import {
  CheckCircle2,
  Download,
  ExternalLink,
  FileSearch,
  FolderOpen,
  Library,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { retroCall } from "@/services/library/retroService";

const megabytes = size => Math.max(1, Math.round(size / 1024 / 1024));

export default function RetroPorts() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [state, setState] = useState(null);
  const [error, setError] = useState(null);
  const [removing, setRemoving] = useState(null);

  const refresh = useCallback(async () => {
    try {
      setState(await retroCall("portsState"));
      setError(null);
    } catch (failure) {
      setError(failure.message);
    }
  }, []);
  const perform = useCallback(async callback => {
    try {
      await callback();
    } catch (failure) {
      toast.error(failure.message);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = window.electron?.retro?.onPortsChanged?.(event => {
      if (event?.job)
        setState(previous => (previous ? { ...previous, job: event.job } : previous));
      else refresh();
    });
    refresh();
    perform(() => retroCall("portsCheck"));
    perform(() => retroCall("portsFindRoms"));
    return unsubscribe;
  }, [refresh, perform]);

  const install = port =>
    perform(async () => {
      const updating = !!port.installed;
      const result = await retroCall("portsInstall", port.id);
      toast.success(
        t(updating ? "retro.ports.updatedToast" : "retro.ports.installedToast", {
          name: port.name,
        })
      );
      if (result.libraryError) toast.warning(result.libraryError);
    });
  const findGame = async port => {
    const games = await window.electron.getCustomGames();
    return games.find(
      game => game.executable?.toLowerCase() === port.installed.executable.toLowerCase()
    );
  };
  const openGame = port =>
    perform(async () => {
      const game = await findGame(port);
      if (!game) return refresh();
      navigate("/gamescreen", {
        state: {
          gameData: { ...game, name: game.game, isCustom: true, custom: true },
          libraryPage: true,
        },
      });
    });
  const uninstall = port =>
    perform(async () => {
      const game = await findGame(port);
      await retroCall("portsUninstall", port.id);
      if (game) await window.electron.removeCustomGame(game.game, game);
      toast.success(t("retro.ports.removedToast", { name: port.name }));
      await refresh();
    });

  if (error)
    return (
      <div className="space-y-3">
        <p className="text-destructive text-sm">{error}</p>
        <Button variant="outline" onClick={refresh}>
          {t("retro.errors.retry")}
        </Button>
      </div>
    );
  if (!state) return <Loader2 className="h-5 w-5 animate-spin" />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
          {t("retro.ports.description")}
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={state.searching}
          onClick={() => perform(() => retroCall("portsFindRoms"))}
        >
          {state.searching ? (
            <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="mr-2 h-3.5 w-3.5" />
          )}
          {t(state.searching ? "retro.ports.searching" : "retro.ports.findRoms")}
        </Button>
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        {state.ports.map(port => {
          const { installed, rom, latest } = port;
          const working = state.job?.id === port.id ? state.job : null;
          const ready = installed && !installed.missing;
          const update = ready && latest && latest.version !== installed.version;
          return (
            <article
              key={port.id}
              className="flex flex-col gap-3 rounded-xl bg-card p-4 shadow"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-semibold">{port.name}</h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">{port.game}</p>
                </div>
                {ready && (
                  <span className="shrink-0 rounded-full bg-primary/10 px-2 py-1 text-xs text-primary">
                    {t("retro.ports.installed", { version: installed.version })}
                  </span>
                )}
              </div>
              <p className="text-sm leading-relaxed text-muted-foreground">
                {t(`retro.ports.about.${port.id}`)}
              </p>
              {!ready && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/40 p-3 text-xs">
                  {rom ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-primary" />
                      <span className="min-w-0 flex-1 truncate" title={rom.path}>
                        {t("retro.ports.romFound", { version: rom.version })}
                      </span>
                    </>
                  ) : (
                    <>
                      <FileSearch className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <span
                        className="min-w-0 flex-1 text-muted-foreground"
                        title={port.romVersions.join(", ")}
                      >
                        {port.romVersions.length > 4
                          ? t("retro.ports.romNeededMost")
                          : t("retro.ports.romNeeded", {
                              versions: port.romVersions.join(", "),
                            })}
                      </span>
                    </>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!!working}
                    onClick={() => perform(() => retroCall("portsChooseRom", port.id))}
                  >
                    {t(rom ? "retro.ports.changeRom" : "retro.ports.chooseRom")}
                  </Button>
                </div>
              )}
              {!working && (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t(`retro.ports.setup.${port.setup}`)}
                </p>
              )}
              {working && (
                <div className="space-y-2" role="status">
                  <p className="text-xs text-muted-foreground">
                    {t(`retro.ports.phases.${working.phase}`)}
                  </p>
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full bg-primary transition-[width]"
                      style={{ width: `${Math.round((working.progress || 0) * 100)}%` }}
                    />
                  </div>
                </div>
              )}
              <div className="mt-auto flex flex-wrap items-center gap-2">
                {!ready && (
                  <Button
                    size="sm"
                    className="text-secondary"
                    disabled={!rom || !!state.job}
                    onClick={() => install(port)}
                  >
                    <Download className="mr-2 h-4 w-4" />
                    {latest
                      ? t("retro.ports.installSize", { size: megabytes(latest.size) })
                      : t("retro.ports.install")}
                  </Button>
                )}
                {ready &&
                  (port.libraryGame ? (
                    <Button
                      size="sm"
                      className="text-secondary"
                      disabled={!!working}
                      onClick={() => openGame(port)}
                    >
                      <Play className="mr-2 h-4 w-4" />
                      {t("retro.ports.open")}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      className="text-secondary"
                      disabled={!!working}
                      onClick={() =>
                        perform(() => retroCall("portsAddToLibrary", port.id))
                      }
                    >
                      <Plus className="mr-2 h-4 w-4" />
                      {t("retro.ports.addToLibrary")}
                    </Button>
                  ))}
                {update && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!!state.job}
                    onClick={() => install(port)}
                  >
                    <RefreshCw className="mr-2 h-4 w-4" />
                    {t("retro.ports.update", { version: latest.version })}
                  </Button>
                )}
                {ready && (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={t("retro.ports.openFolder", { name: port.name })}
                      title={t("retro.ports.openFolder", { name: port.name })}
                      onClick={() => perform(() => retroCall("portsReveal", port.id))}
                    >
                      <FolderOpen className="h-4 w-4" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={!!state.job}
                      aria-label={t("retro.ports.uninstall", { name: port.name })}
                      title={t("retro.ports.uninstall", { name: port.name })}
                      onClick={() => setRemoving(port)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto"
                  onClick={() => window.electron.openURL(port.website)}
                >
                  {t("retro.ports.project")}
                  <ExternalLink className="ml-2 h-3.5 w-3.5" />
                </Button>
              </div>
            </article>
          );
        })}
      </div>
      <p className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
        <Library className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        {t("retro.ports.notice")}
      </p>
      <AlertDialog
        open={!!removing}
        onOpenChange={open => {
          if (!open) setRemoving(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="text-foreground">
              {t("retro.ports.uninstall", { name: removing?.name })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("retro.ports.uninstallDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="text-foreground">
              {t("common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              className="text-secondary"
              onClick={() => uninstall(removing)}
            >
              {t("retro.ports.uninstallConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
