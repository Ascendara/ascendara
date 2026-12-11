import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useLanguage } from "@/context/LanguageContext";
import { checkInstallSpace } from "@/lib/installSpace";
import { cn } from "@/lib/utils";
import { formatBytes } from "@/services/app/systemHealthService";
import {
  Check,
  ChevronRight,
  FolderIcon,
  FolderSync,
  Library,
  Loader,
  Star,
  Trash2,
  TriangleAlert,
  Trophy,
} from "lucide-react";
import { useEffect, useState } from "react";

function ChoiceCard({ selected, disabled, onSelect, children, className }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "flex w-full items-start gap-3 rounded-lg border px-3 py-2 text-left transition-colors disabled:opacity-50",
        selected
          ? "border-primary bg-primary/10"
          : "border-border hover:border-primary/50 hover:bg-muted/50",
        className
      )}
    >
      {children}
    </button>
  );
}

// One screen for redownloading a game that is already installed or whose
// folder already exists: where to install, what to do with the old copy,
// and whether to keep its stats, instead of a chain of separate prompts.
export function ExistingInstallDialog({
  prompt,
  directories,
  busy,
  gameName,
  onDirChange,
  onConfirm,
  onGoToLibrary,
  onDismiss,
}) {
  const { t } = useLanguage();
  const [action, setAction] = useState("delete");
  const [keepData, setKeepData] = useState(true);
  const open = !!prompt;

  useEffect(() => {
    if (open) {
      setAction("delete");
      setKeepData(true);
    }
  }, [open]);

  const conflict = prompt?.conflicts[prompt.dir];
  const hasFolder = !!conflict?.exists;

  const options = [
    {
      id: "delete",
      icon: Trash2,
      title: t("download.existingInstall.replace"),
      description: t("download.existingInstall.replaceDesc"),
    },
    {
      id: "rename",
      icon: FolderSync,
      title: t("download.directoryConflict.rename"),
      description: t("download.directoryConflict.renameDesc"),
    },
    {
      id: "merge",
      icon: TriangleAlert,
      title: t("download.directoryConflict.merge"),
      description: t("download.directoryConflict.mergeDesc"),
    },
  ];

  return (
    <AlertDialog
      open={open}
      onOpenChange={next => {
        if (!next && !busy) onDismiss();
      }}
    >
      <AlertDialogContent className="sm:max-w-[480px]">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {prompt?.installed
              ? t("download.reinstallWarning.title")
              : t("download.directoryConflict.title")}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-muted-foreground">
            {prompt?.installed
              ? t("download.existingInstall.descInstalled", { game: gameName })
              : t("download.directoryConflict.desc", {
                  folder: conflict?.sanitizedName,
                })}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="flex flex-col gap-4 text-foreground">
          {directories.length > 1 && (
            <div className="flex flex-col gap-2">
              <span className="text-sm font-medium text-muted-foreground">
                {t("download.existingInstall.installTo")}
              </span>
              <div role="radiogroup" className="flex flex-col gap-1.5">
                {directories.map(({ index, path }) => (
                  <ChoiceCard
                    key={index}
                    selected={prompt?.dir === index}
                    disabled={busy}
                    onSelect={() => onDirChange(index)}
                    className="items-center py-1.5"
                  >
                    <FolderIcon className="h-4 w-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate text-sm">{path}</span>
                    {prompt?.conflicts[index]?.exists && (
                      <span className="shrink-0 rounded-full bg-primary/20 px-2 py-0.5 text-xs font-medium text-primary">
                        {t("download.existingInstall.existingCopy")}
                      </span>
                    )}
                  </ChoiceCard>
                ))}
              </div>
            </div>
          )}

          {hasFolder ? (
            <div role="radiogroup" className="flex flex-col gap-1.5">
              {options.map(({ id, icon: Icon, title, description }) => (
                <ChoiceCard
                  key={id}
                  selected={action === id}
                  disabled={busy}
                  onSelect={() => setAction(id)}
                >
                  <Icon
                    className={cn(
                      "mt-0.5 h-4 w-4 shrink-0",
                      id === "merge" && "text-yellow-500"
                    )}
                  />
                  <span className="flex flex-col gap-0.5">
                    <span className="text-sm font-medium">{title}</span>
                    <span className="text-xs text-muted-foreground">{description}</span>
                  </span>
                </ChoiceCard>
              ))}
              {action === "delete" && (
                <div className="mt-1 flex items-center gap-2 px-1 text-sm">
                  <Checkbox
                    checked={keepData}
                    disabled={busy}
                    onCheckedChange={setKeepData}
                  />
                  <span
                    className="cursor-pointer select-none"
                    onClick={() => !busy && setKeepData(!keepData)}
                  >
                    {t("download.existingInstall.keepData")}
                  </span>
                </div>
              )}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t("download.existingInstall.noFolderHere")}
            </p>
          )}
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy} onClick={onDismiss}>
            {t("common.cancel")}
          </AlertDialogCancel>
          {prompt?.installed && (
            <Button
              variant="outline"
              className="text-primary"
              disabled={busy}
              onClick={onGoToLibrary}
            >
              <Library className="mr-2 h-4 w-4" />
              {t("download.goToLibrary")}
            </Button>
          )}
          <Button
            variant={hasFolder && action !== "rename" ? "destructive" : "default"}
            className={
              hasFolder && action !== "rename" ? "text-foreground" : "text-secondary"
            }
            disabled={busy}
            onClick={() =>
              onConfirm(hasFolder ? action : null, {
                saveData: action === "delete" && keepData,
              })
            }
          >
            {busy && <Loader className="mr-2 h-4 w-4 animate-spin" />}
            {prompt?.installed
              ? t("download.existingInstall.reinstall")
              : t("download.existingInstall.continue")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function ProviderBlockedDialog({ open, onOpenChange }) {
  const { t } = useLanguage();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            {t("download.providerBlocked.title")}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-muted-foreground">
            {t("download.providerBlocked.desc")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => onOpenChange(false)}>
            {t("download.providerBlocked.gotIt")}
          </AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function NoDownloadPathDialog({ open, onOpenChange, onGoToSettings }) {
  const { t } = useLanguage();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("download.noDownloadPath.title")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("download.noDownloadPath.desc")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </AlertDialogCancel>
          <Button onClick={onGoToSettings}>
            <FolderIcon className="mr-2 h-4 w-4" />
            {t("download.noDownloadPath.goToSettings")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function UpdateDialog({ open, onOpenChange, gameName, onConfirm }) {
  const { t } = useLanguage();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="text-2xl font-bold text-foreground">
            {t("download.update.title", { game: gameName })}
          </AlertDialogTitle>
          <AlertDialogDescription className="space-y-4 text-muted-foreground">
            {t("download.update.description")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button
            variant="outline"
            className="text-primary"
            onClick={() => onOpenChange(false)}
          >
            {t("common.cancel")}
          </Button>
          <Button className="text-secondary" onClick={onConfirm}>
            {t("common.ok")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function QueueDialog({
  open,
  onOpenChange,
  isAuthenticated,
  behindPaused = false,
  onCancel,
  onAddToQueue,
  onStartNow,
}) {
  const { t } = useLanguage();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="text-2xl font-bold text-foreground">
            {behindPaused
              ? t("download.queue.pausedTitle")
              : t("download.queue.title", "Download in Progress")}
          </AlertDialogTitle>
          <AlertDialogDescription className="space-y-4 text-muted-foreground">
            {behindPaused
              ? t("download.queue.pausedDescription")
              : isAuthenticated
              ? t(
                  "download.queue.description",
                  "Another download is currently in progress. Would you like to add this game to the queue or start it now?"
                )
              : t(
                  "download.queue.descriptionFree",
                  "Another download is currently in progress. You can queue 1 download to start automatically when the current one finishes."
                )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="flex-col gap-2 sm:flex-row">
          <Button variant="outline" className="text-primary" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button variant="outline" className="text-primary" onClick={onAddToQueue}>
            {t("download.queue.addToQueue", "Add to Queue")}
          </Button>
          {(isAuthenticated || behindPaused) && (
            <Button className="text-secondary" onClick={onStartNow}>
              {t("download.queue.startNow", "Start Now")}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function SelectPathDialog({
  open,
  onOpenChange,
  defaultDirectory,
  additionalDirectories,
  game,
  onSelect,
}) {
  const { t } = useLanguage();
  const [space, setSpace] = useState({});

  useEffect(() => {
    if (!open || !defaultDirectory) return;
    let active = true;
    window.electron
      .getDriveSpace(defaultDirectory)
      .then(result => {
        if (!active) return;
        const byPath = {};
        for (const entry of result?.directories || []) {
          if (!entry.error && entry.totalSpace > 0) byPath[entry.path] = entry;
        }
        setSpace(byPath);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open, defaultDirectory, additionalDirectories]);

  const directories = [
    defaultDirectory || t("download.selectPath.defaultDirectory"),
    ...(additionalDirectories || []),
  ];

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="sm:max-w-[480px]">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-2xl font-bold text-foreground">
            {t("download.selectPath.title")}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-muted-foreground">
            {t("download.selectPath.description")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="-mx-1 flex max-h-[50vh] flex-col gap-2 overflow-y-auto px-1 py-1 text-foreground">
          {directories.map((dir, index) => {
            const info = space[dir];
            const fit = info ? checkInstallSpace(game, info.freeSpace) : { status: "ok" };
            const usedPercent = info
              ? Math.min(100, ((info.totalSpace - info.freeSpace) / info.totalSpace) * 100)
              : 0;
            const drive = dir.match(/^[a-zA-Z]:/)?.[0];
            return (
              <button
                key={`${index}-${dir}`}
                type="button"
                onClick={() => onSelect(index)}
                className="group flex w-full items-center gap-3 rounded-xl border border-border bg-card/50 p-3 text-left transition-all hover:border-primary/60 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground transition-colors group-hover:bg-primary/15 group-hover:text-primary">
                  {drive ? (
                    <span className="text-sm font-semibold">{drive}</span>
                  ) : (
                    <FolderIcon className="h-5 w-5" />
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium" title={dir}>
                      {dir}
                    </span>
                    {index === 0 && (
                      <span className="shrink-0 rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-primary">
                        {t("download.selectPath.default")}
                      </span>
                    )}
                  </div>
                  {info ? (
                    <>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className={cn(
                            "h-full rounded-full transition-all",
                            fit.status === "blocked"
                              ? "bg-red-500"
                              : fit.status === "low"
                                ? "bg-amber-500"
                                : "bg-primary"
                          )}
                          style={{ width: `${usedPercent}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-muted-foreground">
                          {t("download.selectPath.freeOf", {
                            free: formatBytes(info.freeSpace),
                            total: formatBytes(info.totalSpace),
                          })}
                        </span>
                        {fit.status !== "ok" && (
                          <span
                            className={cn(
                              "flex shrink-0 items-center gap-1 font-medium",
                              fit.status === "blocked"
                                ? "text-red-500 dark:text-red-400"
                                : "text-amber-500 dark:text-amber-400"
                            )}
                          >
                            <TriangleAlert className="h-3 w-3" />
                            {fit.status === "blocked"
                              ? t("download.selectPath.notEnoughSpace")
                              : t("download.selectPath.lowSpace")}
                          </span>
                        )}
                      </div>
                    </>
                  ) : (
                    <div className="h-1.5 w-full animate-pulse rounded-full bg-muted" />
                  )}
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
              </button>
            );
          })}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel className="text-primary">{t("common.cancel")}</AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function VerifiedDialog({ open, onOpenChange }) {
  const { t } = useLanguage();
  const description = t("gameCard.verified.dialogDescription");
  const highlight = "verified by the Ascendara community";
  const [before, after] = description.split(highlight);
  const points = [
    { icon: Trophy, key: "highlyRated" },
    { icon: Star, key: "mostPopular" },
    { icon: Check, key: "alwaysWorking" },
  ];
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="max-w-md border-primary/20">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-2xl font-bold">
            {t("gameCard.verified.dialogTitle")}
          </AlertDialogTitle>
          <AlertDialogDescription className="space-y-4 pt-4 text-left">
            <p className="text-base leading-relaxed">
              {before}
              {description.includes(highlight) && (
                <span className="font-semibold text-primary">{highlight}</span>
              )}
              {after}
            </p>

            <div className="space-y-3 rounded-lg border border-primary/20 bg-primary/5 p-4">
              {points.map(({ icon: Icon, key }) => (
                <div key={key} className="flex items-start gap-3">
                  <Icon className="mt-0.5 h-5 w-5 flex-shrink-0 text-primary" />
                  <div>
                    <h4 className="font-semibold text-foreground">
                      {t(`gameCard.verified.${key}`)}
                    </h4>
                    <p className="text-sm text-muted-foreground">
                      {t(`gameCard.verified.${key}Desc`)}
                    </p>
                  </div>
                </div>
              ))}
            </div>

            <p className="text-sm text-muted-foreground">
              {t("gameCard.verified.selectionCriteria")}
            </p>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex justify-end pt-2">
          <AlertDialogCancel className="border-primary/20 hover:bg-primary/10">
            {t("gameCard.verified.gotIt")}
          </AlertDialogCancel>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
