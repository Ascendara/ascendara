import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useLanguage } from "@/context/LanguageContext";
import { hasGameFolder } from "@/lib/libraryCollection";
import { cn } from "@/lib/utils";
import { SessionElapsedTime } from "@/components/SessionElapsedTime";
import { getGameActions, subscribeGameActions } from "@/lib/plugins";
import {
  AlertTriangle,
  Bolt,
  ChevronDown,
  Eye,
  EyeOff,
  FileCheck2,
  FileSearch,
  FolderInput,
  FolderOpen,
  FolderSync,
  Heart,
  LayoutGrid,
  Loader,
  Monitor,
  Gamepad2,
  Pencil,
  Play,
  Puzzle,
  Settings2,
  StopCircle,
  TextCursorInput,
  Trash2,
} from "lucide-react";

const isOnMac = window.electron?.getPlatform?.() === "darwin";

const formatBytes = bytes =>
  bytes < 1024 * 1024
    ? `${(bytes / 1024).toFixed(0)} KB`
    : bytes < 1024 * 1024 * 1024
      ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
      : `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;

/** Primary play controls plus a single menu for everything that manages the install. */
export default function GameActions({
  game,
  canLaunchGame,
  executableExists,
  isLaunching,
  isRunning,
  sessionStartedAt = null,
  canStopGame = false,
  isStoppingGame = false,
  onStopGame,
  isUninstalling,
  onPlay,
  onSetExecutable,
  trainerExists,
  launchWithTrainerEnabled,
  onToggleTrainer,
  isFavorite,
  onToggleFavorite,
  rpcEnabled,
  shownOnDiscord,
  onToggleShownOnDiscord,
  onOpenDirectory,
  onMoveInstall,
  onRename,
  backupEnabled,
  onBackupSaves,
  onVerifyFiles,
  onRepairDlls,
  isRepairingDlls,
  onLaunchOptions,
  onCreateShortcut,
  onCreateStartMenuShortcut,
  onAddToSteam,
  isInSteam,
  showEditEntry,
  onEditEntry,
  isOnLinux,
  prefixSize,
  onResetPrefix,
  onDelete,
}) {
  const { t } = useLanguage();
  const pluginActions = useSyncExternalStore(subscribeGameActions, getGameActions).filter(
    action => {
      try {
        return !action.when || action.when(game);
      } catch {
        return false;
      }
    }
  );

  // A game added without an executable has nothing missing
  const executableMissing = Boolean(game.executable) && !executableExists;

  return (
    <TooltipProvider>
      {canLaunchGame ? (
        <Button
          data-tour="game-play"
          size="lg"
          variant={isRunning && !isLaunching ? "destructive" : "default"}
          className={cn(
            "h-12 min-w-[11rem] gap-2 px-8 text-base",
            !(isRunning && !isLaunching) && "text-secondary"
          )}
          onClick={() => (isRunning ? onStopGame?.() : onPlay())}
          disabled={isLaunching || isStoppingGame || (isRunning && !canStopGame)}
        >
          {isLaunching ? (
            <>
              <Loader className="h-5 w-5 animate-spin" />
              {t("library.launching")}
            </>
          ) : isRunning ? (
            <>
              {isStoppingGame ? (
                <Loader className="h-5 w-5 animate-spin" />
              ) : (
                <StopCircle className="h-5 w-5" />
              )}
              {isStoppingGame
                ? t("library.stoppingGame")
                : canStopGame
                  ? t("library.stopGame")
                  : t("library.running")}
              <SessionElapsedTime
                startedAt={sessionStartedAt}
                active={isRunning}
                hideWhenZero
                className="font-mono text-sm tabular-nums opacity-80"
              />
            </>
          ) : (
            <>
              <Play className="h-5 w-5 fill-current" />
              {t("library.play")}
            </>
          )}
        </Button>
      ) : (
        <Button
          data-tour="game-play"
          size="lg"
          className="h-12 gap-2 px-8 text-base text-secondary"
          onClick={onSetExecutable}
        >
          <FileSearch className="h-5 w-5" />
          {t("library.setExecutable")}
        </Button>
      )}

      {canLaunchGame && trainerExists && (
        <Tooltip>
          <TooltipTrigger asChild>
            <label className="flex h-12 cursor-pointer items-center gap-3 rounded-md border border-input px-4 text-sm font-medium">
              <Bolt className="h-4 w-4 text-primary" />
              {t("gameScreen.launchWithTrainer")}
              <Switch
                checked={launchWithTrainerEnabled}
                onCheckedChange={onToggleTrainer}
              />
            </label>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            <p className="max-w-[300px] text-secondary">
              {t("gameScreen.launchWithTrainerDescription")}
            </p>
          </TooltipContent>
        </Tooltip>
      )}

      <div data-tour="game-quick" className="ml-auto flex flex-wrap items-center gap-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              className="h-12 w-12 p-0 text-muted-foreground hover:text-primary"
              onClick={onToggleFavorite}
              aria-pressed={isFavorite}
            >
              <Heart
                className={cn(
                  "h-5 w-5",
                  isFavorite ? "fill-primary text-primary" : "fill-none"
                )}
              />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            <p className="text-secondary">
              {isFavorite
                ? t("library.removeFromFavorites")
                : t("library.addToFavorites")}
            </p>
          </TooltipContent>
        </Tooltip>

        {hasGameFolder(game) && (
          <Button variant="outline" className="h-12 gap-2" onClick={onOpenDirectory}>
            <FolderOpen className="h-4 w-4" />
            {t("library.openGameDirectory")}
          </Button>
        )}

        {/* Non-modal so the dialogs these items open keep working pointer events */}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button data-tour="game-manage" variant="outline" className="h-12 gap-2">
              <Settings2 className="h-4 w-4" />
              {t("library.manage")}
              {executableMissing && <AlertTriangle className="h-4 w-4 text-yellow-500" />}
              <ChevronDown className="h-4 w-4 opacity-60" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72">
            <DropdownMenuItem className="gap-2" onSelect={onLaunchOptions}>
              <Bolt className="h-4 w-4" />
              {t("gameScreen.launchOptions")}
            </DropdownMenuItem>
            {rpcEnabled && onToggleShownOnDiscord && (
              <DropdownMenuItem
                className="gap-2"
                // Stays open so the switch visibly flips
                onSelect={event => {
                  event.preventDefault();
                  onToggleShownOnDiscord();
                }}
              >
                {shownOnDiscord ? (
                  <Eye className="h-4 w-4" />
                ) : (
                  <EyeOff className="h-4 w-4" />
                )}
                {t("gameScreen.showOnDiscord")}
                <Switch
                  checked={shownOnDiscord}
                  className="pointer-events-none ml-auto scale-75"
                  tabIndex={-1}
                  aria-hidden
                />
              </DropdownMenuItem>
            )}
            {isRunning && (
              <>
                <div className="flex items-center gap-2 px-2 py-1.5 text-sm">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-green-500" />
                  <span className="font-medium">{t("library.runningSession")}</span>
                  <SessionElapsedTime
                    startedAt={sessionStartedAt}
                    active={isRunning}
                    className="ml-auto font-mono tabular-nums text-muted-foreground"
                  />
                </div>
                {canStopGame && (
                  <DropdownMenuItem
                    className="gap-2 text-red-500 focus:bg-red-500/10 focus:text-red-500"
                    disabled={isStoppingGame}
                    onSelect={onStopGame}
                  >
                    <StopCircle className="h-4 w-4" />
                    {t("library.stopGame")}
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem
              className="gap-2"
              disabled={isRunning}
              onSelect={onSetExecutable}
            >
              <Pencil className="h-4 w-4" />
              {t("library.changeExecutable")}
              {executableMissing && (
                <AlertTriangle
                  className="ml-auto h-4 w-4 text-yellow-500"
                  title={t("library.executableNotFound")}
                />
              )}
            </DropdownMenuItem>
            {game.isCustom && onRename && (
              <DropdownMenuItem
                className="gap-2"
                disabled={isRunning}
                onSelect={onRename}
              >
                <TextCursorInput className="h-4 w-4" />
                {t("library.renameGame.menuItem")}
              </DropdownMenuItem>
            )}
            {showEditEntry && (
              <DropdownMenuItem className="gap-2" onSelect={onEditEntry}>
                <Settings2 className="h-4 w-4" />
                {t("gameScreen.editGameEntry")}
              </DropdownMenuItem>
            )}

            <DropdownMenuSeparator />

            <DropdownMenuItem
              className="items-start gap-2"
              disabled={!backupEnabled}
              onSelect={onBackupSaves}
            >
              <FolderSync className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                {t("gameScreen.backupSaves")}
                {!backupEnabled && (
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {t("gameScreen.backupSavesDisabledTooltip")}
                  </p>
                )}
              </div>
            </DropdownMenuItem>
            {!game.isCustom && (
              <>
                <DropdownMenuItem
                  className="gap-2"
                  disabled={isRunning}
                  onSelect={onVerifyFiles}
                >
                  <FileCheck2 className="h-4 w-4" />
                  {t("library.verifyGameFiles")}
                </DropdownMenuItem>
                {onMoveInstall && (
                  <DropdownMenuItem
                    className="gap-2"
                    disabled={isRunning || isUninstalling}
                    onSelect={onMoveInstall}
                  >
                    <FolderInput className="h-4 w-4" />
                    {t("library.moveGame.menuItem")}
                  </DropdownMenuItem>
                )}
                {!game.privateSource && game.gameID && (
                  <DropdownMenuItem
                    className="gap-2"
                    onSelect={onRepairDlls}
                    disabled={isRunning || isRepairingDlls}
                  >
                    <FileCheck2 className="h-4 w-4" />
                    {t(
                      isRepairingDlls ? "downloads.dllRepairing" : "downloads.dllRepair"
                    )}
                  </DropdownMenuItem>
                )}
              </>
            )}
            {isOnLinux && (
              <DropdownMenuItem
                className="gap-2"
                disabled={isRunning}
                onSelect={onResetPrefix}
              >
                <FolderSync className="h-4 w-4" />
                {t("gameScreen.resetPrefix")}
                {prefixSize > 0 && (
                  <span className="ml-auto text-xs opacity-60">
                    {formatBytes(prefixSize)}
                  </span>
                )}
              </DropdownMenuItem>
            )}

            {pluginActions.length > 0 && (
              <>
                <DropdownMenuSeparator />
                {pluginActions.map(action => (
                  <DropdownMenuItem
                    key={action.key}
                    className="gap-2"
                    onSelect={() => action.run(game)}
                  >
                    <Puzzle className="h-4 w-4" />
                    {action.label}
                  </DropdownMenuItem>
                ))}
              </>
            )}

            <DropdownMenuSeparator />

            <DropdownMenuItem className="gap-2" onSelect={onCreateShortcut}>
              <Monitor className="h-4 w-4" />
              {t("library.createShortcut")}
            </DropdownMenuItem>
            <DropdownMenuItem className="gap-2" onSelect={onCreateStartMenuShortcut}>
              <LayoutGrid className="h-4 w-4" />
              {isOnMac
                ? t("library.addToApplications")
                : isOnLinux
                  ? t("library.addToApplicationsMenu")
                  : t("library.createStartMenuShortcut")}
            </DropdownMenuItem>
            {onAddToSteam && (
              <DropdownMenuItem
                className="gap-2"
                disabled={isInSteam}
                onSelect={onAddToSteam}
              >
                <Gamepad2 className="h-4 w-4" />
                {t("library.steamShortcuts.addToSteam")}
                {isInSteam && (
                  <span className="ml-auto text-xs opacity-60">
                    {t("library.steamShortcuts.inSteam")}
                  </span>
                )}
              </DropdownMenuItem>
            )}

            <DropdownMenuSeparator />

            <DropdownMenuItem
              className="gap-2 text-red-500 focus:bg-red-500/10 focus:text-red-500"
              disabled={isUninstalling || isRunning}
              onSelect={onDelete}
            >
              <Trash2 className="h-4 w-4" />
              {game.isCustom
                ? t("library.removeGameFromLibrary")
                : t("library.deleteGame")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </TooltipProvider>
  );
}
