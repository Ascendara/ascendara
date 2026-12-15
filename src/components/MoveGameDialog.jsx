import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Check, FolderPlus, HardDrive, Loader } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import { useSettings } from "@/context/SettingsContext";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

// Room the main process keeps free on the target drive
const SPACE_MARGIN = 256 * 1024 * 1024;
const KNOWN_ERRORS = ["busy", "exists", "noSpace", "targetMissing", "notFound"];

const formatBytes = bytes => {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(unit >= 3 ? 2 : unit === 0 ? 0 : 1)} ${units[unit]}`;
};

const tooSmall = (target, size) => {
  const free = target.freeSpace || 0;
  return free > 0 && size + SPACE_MARGIN > free;
};

const isUsable = (target, size) =>
  !target.current && target.available && !target.exists && !tooSmall(target, size);

const normalize = value =>
  value
    .replace(/[\\/]+$/, "")
    .replace(/\//g, "\\")
    .toLowerCase();

/**
 * Moves an installed game to another library folder, like Steam's
 * "Move install folder". The dialog stays open until the move finishes.
 */
export default function MoveGameDialog({ open, onClose, game, onMoved }) {
  const { t } = useLanguage();
  const { settings, setSettingsLocal } = useSettings();
  const gameName = game?.game || game?.name;

  const [loading, setLoading] = useState(false);
  const [size, setSize] = useState(0);
  const [targets, setTargets] = useState([]);
  const [selected, setSelected] = useState(null);
  const [progress, setProgress] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const moving = !!progress;

  const loadTargets = useCallback(async () => {
    if (!gameName) return;
    setLoading(true);
    try {
      const result = await window.electron.getGameMoveTargets(gameName, game);
      if (!result?.success) throw new Error(result?.error);
      const bytes = result.size || 0;
      setSize(bytes);
      setTargets(result.targets || []);
      setSelected(
        current =>
          result.targets.find(
            target => target.path === current && isUsable(target, bytes)
          )?.path ??
          result.targets.find(target => isUsable(target, bytes))?.path ??
          null
      );
    } catch (error) {
      console.error("Error loading move targets:", error);
      toast.error(t("library.moveGame.errors.failed"));
      onClose();
    } finally {
      setLoading(false);
    }
  }, [gameName, game, t, onClose]);

  // Reset only when the dialog opens; the parent can re-render mid-move
  const loadTargetsRef = useRef(loadTargets);
  loadTargetsRef.current = loadTargets;
  useEffect(() => {
    if (open) {
      setProgress(null);
      setCancelling(false);
      setSelected(null);
      loadTargetsRef.current();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    return window.electron.onGameMoveProgress(data => {
      if (data?.game !== gameName) return;
      if (data.phase === "done" || data.phase === "failed") return;
      setProgress(data);
    });
  }, [open, gameName]);

  const handleAddFolder = async () => {
    try {
      const directory = await window.electron.openDirectoryDialog();
      if (!directory) return;
      const existing = [
        settings.downloadDirectory,
        ...(settings.additionalDirectories || []),
      ].filter(Boolean);
      if (existing.some(path => normalize(path) === normalize(directory))) {
        toast.error(t("settings.locationCheck.duplicate"));
        return;
      }
      if (!(await window.electron.canCreateFiles(directory))) {
        toast.error(t("settings.locationCheck.noPermission"));
        return;
      }
      const newPaths = [...(settings.additionalDirectories || []), directory];
      if (!(await window.electron.updateSetting("additionalDirectories", newPaths))) {
        toast.error(t("settings.locationCheck.saveFailed"));
        return;
      }
      setSettingsLocal({ additionalDirectories: newPaths });
      setSelected(directory);
      await loadTargets();
    } catch (error) {
      console.error("Error adding library folder:", error);
      toast.error(t("settings.errors.directorySelect"));
    }
  };

  const handleMove = async () => {
    if (!selected) return;
    setProgress({ phase: "preparing", copied: 0, total: 0 });
    try {
      const result = await window.electron.moveGame(gameName, game, selected);
      if (result?.success) {
        toast.success(t("library.moveGame.success", { name: gameName, path: selected }));
        onMoved(result);
        onClose();
        return;
      }
      if (result?.error === "cancelled") {
        toast.info(t("library.moveGame.cancelled", { name: gameName }));
      } else {
        const reason = KNOWN_ERRORS.includes(result?.error) ? result.error : "failed";
        toast.error(t(`library.moveGame.errors.${reason}`));
        loadTargets();
      }
    } catch (error) {
      console.error("Error moving game:", error);
      toast.error(t("library.moveGame.errors.failed"));
    }
    setProgress(null);
    setCancelling(false);
  };

  const handleCancelMove = async () => {
    setCancelling(true);
    await window.electron.cancelGameMove(gameName, game);
  };

  const otherTargets = targets.filter(target => !target.current);
  const currentTarget = targets.find(target => target.current);
  const percent =
    progress?.phase === "copying" && progress.total
      ? Math.min(100, (progress.copied / progress.total) * 100)
      : progress?.phase === "finishing"
        ? 100
        : 0;

  return (
    <Dialog open={open} onOpenChange={value => !value && !moving && onClose()}>
      <DialogContent
        className="max-w-lg"
        onInteractOutside={event => moving && event.preventDefault()}
        onEscapeKeyDown={event => moving && event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="text-foreground">
            {moving
              ? t("library.moveGame.moving", { name: gameName })
              : t("library.moveGame.title")}
          </DialogTitle>
          <DialogDescription>
            {moving
              ? t("library.moveGame.movingDescription")
              : t("library.moveGame.description", { name: gameName })}
          </DialogDescription>
        </DialogHeader>

        {moving ? (
          <div className="space-y-3 py-2">
            <Progress value={percent} />
            <p className="text-sm text-muted-foreground">
              {progress.phase === "copying" && progress.total
                ? t("library.moveGame.copying", {
                    copied: formatBytes(progress.copied),
                    total: formatBytes(progress.total),
                  })
                : progress.phase === "finishing"
                  ? t("library.moveGame.finishing")
                  : t("library.moveGame.preparing")}
            </p>
          </div>
        ) : loading && !targets.length ? (
          <div className="flex justify-center py-8">
            <Loader className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="space-y-4">
            {currentTarget && (
              <div className="rounded-md border border-border bg-muted/40 p-3 text-sm">
                <p className="text-xs uppercase text-muted-foreground">
                  {t("library.moveGame.currentLocation")}
                </p>
                <p className="break-all font-medium text-foreground">
                  {currentTarget.path}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {t("library.moveGame.size", { size: formatBytes(size) })}
                </p>
              </div>
            )}

            {otherTargets.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("library.moveGame.noOtherLibraries")}
              </p>
            ) : (
              <div className="max-h-64 space-y-2 overflow-y-auto" role="radiogroup">
                {otherTargets.map(target => {
                  const usable = isUsable(target, size);
                  const reason = !target.available
                    ? t("library.moveGame.unavailable")
                    : target.exists
                      ? t("library.moveGame.alreadyThere")
                      : tooSmall(target, size)
                        ? t("library.moveGame.notEnoughSpace")
                        : null;
                  return (
                    <button
                      key={target.path}
                      type="button"
                      role="radio"
                      aria-checked={selected === target.path}
                      disabled={!usable}
                      onClick={() => setSelected(target.path)}
                      className={cn(
                        "flex w-full items-center gap-3 rounded-md border p-3 text-left transition-colors",
                        selected === target.path
                          ? "border-primary bg-primary/10"
                          : "border-border hover:bg-muted/50",
                        !usable && "cursor-not-allowed opacity-50"
                      )}
                    >
                      <HardDrive className="h-5 w-5 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <p className="break-all text-sm font-medium text-foreground">
                          {target.path}
                        </p>
                        <p
                          className={cn(
                            "text-xs",
                            reason ? "text-red-500" : "text-muted-foreground"
                          )}
                        >
                          {reason ||
                            (target.totalSpace
                              ? t("library.moveGame.free", {
                                  free: formatBytes(target.freeSpace),
                                  total: formatBytes(target.totalSpace),
                                })
                              : null)}
                        </p>
                      </div>
                      {selected === target.path && (
                        <Check className="h-4 w-4 shrink-0 text-primary" />
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            <Button
              variant="outline"
              className="w-full gap-2 text-primary"
              onClick={handleAddFolder}
            >
              <FolderPlus className="h-4 w-4" />
              {t("library.moveGame.addFolder")}
            </Button>
          </div>
        )}

        <DialogFooter className="gap-2">
          {moving ? (
            <Button
              variant="outline"
              className="text-primary"
              onClick={handleCancelMove}
              disabled={cancelling || progress?.phase === "finishing"}
            >
              {cancelling && <Loader className="mr-2 h-4 w-4 animate-spin" />}
              {cancelling
                ? t("library.moveGame.cancelling")
                : t("library.moveGame.cancelMove")}
            </Button>
          ) : (
            <>
              <Button variant="outline" className="text-primary" onClick={onClose}>
                {t("common.cancel")}
              </Button>
              <Button
                className="text-secondary"
                onClick={handleMove}
                disabled={!selected || loading}
              >
                {t("library.moveGame.move")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
