import {
  Info,
  Clock,
  Download,
  Wifi,
  Trophy,
  Bolt,
  Loader,
  StopCircle,
  Play,
  FileSearch,
  FolderOpen,
  Settings,
  Image as ImageIcon,
  ChevronDown,
  FolderSync,
  Monitor,
  Gamepad2,
  Pencil,
  AlertTriangle,
  Trash2,
  Heart,
  FolderPlus,
  Award,
  Check,
  ChevronLeft,
  ChevronRight,
  Save,
  RotateCcw,
  Cloud,
  CloudUpload,
  X,
  Terminal,
  ArrowUpFromLine,
} from "lucide-react";
import { useEffect, useRef } from "react";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import GamepadFileBrowser from "@/components/GamepadFileBrowser";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { AnimatePresence } from "framer-motion";
import LaunchOverlay from "@/components/LaunchOverlay";
import { useInstalledGameDetails } from "./useInstalledGameDetails";
import { ExecutableManagerDialog } from "./ExecutableManagerDialog";
import { VirtualKeyboard } from "./VirtualKeyboard";
import { DetailBackButton } from "./DetailBackButton";
import { useMediaSwipe } from "./useMediaSwipe";
import { ScreenshotGallery } from "./ScreenshotGallery";
import { getButtonBadgeClass } from "./controller";
import { SessionElapsedTime } from "@/components/SessionElapsedTime";

function InstalledGameDetailsView({
  game,
  onBack,
  t,
  controllerType,
  keyboardLayout,
  onChangeAssets,
  assetSearchOpen,
  autoLaunch,
  onUpdate,
}) {
  const {
    hasHeroImage,
    bgImage,
    showMedia,
    setShowMedia,
    screenshotIndex,
    setScreenshotIndex,
    screenshotLightboxOpen,
    setScreenshotLightboxOpen,
    screenshots,
    gameName,
    logoSrc,
    playTime,
    formatPlayTime,
    gameDescription,
    loadingMedia,
    achievements,
    setShowAchievements,
    achievementsToggleFocused,
    trainerExists,
    trainerToggleFocused,
    launchWithTrainerEnabled,
    setLaunchWithTrainerEnabled,
    canLaunchGame,
    handlePlayGame,
    isLaunching,
    isRunning,
    gameSession,
    showStopGameDialog,
    setShowStopGameDialog,
    openStopGameDialog,
    handleStopGame,
    stopMenuOffset,
    menuOffset,
    steamOffset,
    updateInfo,
    selectedButton,
    setShowBrowseExeWarning,
    handleOpenDirectory,
    setShowManagementMenu,
    setSelectedMenuItem,
    hasScreenshots,
    showManagementMenu,
    setBackupDialogOpen,
    selectedMenuItem,
    folders,
    isFavorite,
    handleManagementAction,
    setShowExecutableManager,
    showLaunchOptions,
    setShowLaunchOptions,
    launchCommand,
    setLaunchCommand,
    saveLaunchOptions,
    executableExists,
    handleDeleteGame,
    setIsDeleteDialogOpen,
    showAchievements,
    achievementsLoading,
    paginatedAchievements,
    achievementsPage,
    achievementsPerPage,
    totalAchievementsPages,
    setAchievementsPage,
    showDirectoryBrowser,
    setShowDirectoryBrowser,
    directoryBrowserPath,
    buttons,
    handleInput,
    backupDialogOpen,
    backupScreen,
    cloudBackups,
    cloudBackupLoading,
    cloudBackupError,
    selectedCloudBackup,
    cloudRestoreBusy,
    autoCloudBackupEnabled,
    cloudAvailable,
    isSignedIn,
    setDialogButtonIndex,
    handleBackupAction,
    dialogButtonIndex,
    showVrWarning,
    setShowVrWarning,
    showOnlineFixWarning,
    setShowOnlineFixWarning,
    showSteamNotRunningWarning,
    isStartingSteam,
    handleStartSteamAndPlay,
    closeSteamNotRunningWarning,
    showBrowseExeWarning,
    setExecutableExists,
    isDeleteDialogOpen,
    isUninstalling,
    showExecutableSelect,
    setShowExecutableSelect,
    availableExecutables,
    showExecutableManager,
    gridSrc,
  } = useInstalledGameDetails({
    game,
    onBack,
    t,
    controllerType,
    onChangeAssets,
    assetSearchOpen,
    autoLaunch,
    onUpdate,
  });
  const mediaSwipe = useMediaSwipe({
    showMedia,
    // The open lightbox is portaled, but its wheel and drag events still bubble here
    enabled: !screenshotLightboxOpen,
    open: () => {
      setShowMedia(true);
      setScreenshotIndex(0);
    },
    close: () => setShowMedia(false),
  });
  const menuRef = useRef(null);
  useEffect(() => {
    if (showManagementMenu) {
      menuRef.current
        ?.querySelector('[data-menu-selected="true"]')
        ?.scrollIntoView({ block: "nearest" });
    }
  }, [showManagementMenu, selectedMenuItem]);
  return (
    <div className="bp-detail fixed inset-0 z-[9998] flex flex-col overflow-hidden bg-background text-primary">
      <DetailBackButton
        onBack={() => handleInput("BACK")}
        controllerType={controllerType}
        t={t}
      />
      {hasHeroImage ? (
        // New layout: Full-screen hero background
        <>
          <div
            className="bp-detail-bg absolute inset-0 z-0 transition-opacity duration-1000"
            style={{
              backgroundImage: bgImage ? `url(${bgImage})` : "none",
              backgroundColor: bgImage ? "transparent" : "#1e293b",
              backgroundSize: "cover",
              backgroundPosition: "center",
            }}
          />
          <div className="absolute inset-0 z-0 bg-gradient-to-r from-black via-black/70 to-transparent" />
        </>
      ) : (
        // Old layout: Blurred background + card-style image on the right
        <>
          <div
            className="bp-detail-bg absolute inset-0 z-0 opacity-30 transition-opacity duration-1000"
            style={{
              backgroundImage: bgImage ? `url(${bgImage})` : "none",
              backgroundColor: bgImage ? "transparent" : "#1e293b",
              backgroundSize: "cover",
              backgroundPosition: "center",
              filter: "blur(60px) saturate(150%)",
            }}
          />
          <div className="absolute inset-0 z-0 bg-gradient-to-r from-[#0e0e10] via-[#0e0e10]/70 to-transparent" />
          <div
            className={`bp-detail-art absolute right-0 top-0 z-10 flex h-full w-[55%] items-center justify-center p-12 transition-all duration-500 ease-in-out ${
              showMedia
                ? "pointer-events-none translate-y-[-10%] scale-95 opacity-0"
                : "translate-y-0 scale-100 opacity-100"
            }`}
          >
            <div className="group relative">
              <div className="absolute inset-0 -z-10 translate-y-10 scale-90 rounded-full bg-primary/20 blur-3xl transition-colors duration-500 group-hover:bg-primary/40"></div>
              {bgImage ? (
                <img
                  src={bgImage}
                  alt={gameName}
                  className="max-h-[75vh] max-w-full rotate-2 rounded-2xl border-4 border-white/10 object-cover shadow-2xl transition-all duration-500 ease-out group-hover:rotate-0 group-hover:scale-105"
                />
              ) : (
                <div className="flex h-[60vh] w-[40vw] items-center justify-center rounded-2xl border-4 border-white/10 bg-muted">
                  <span className="text-2xl text-muted-foreground">{gameName}</span>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      <div
        {...mediaSwipe}
        className={`relative z-20 h-full w-full transition-transform duration-500 ease-smooth-out ${
          showMedia ? "-translate-y-full" : "translate-y-0"
        }`}
      >
        {/* VIEW 1: DETAILS */}
        <div className="relative h-full w-full flex-shrink-0">
          <div className="bp-detail-hero flex h-full w-[45%] flex-col justify-center p-16 pl-24">
            {logoSrc ? (
              <div className="mb-6">
                <img
                  src={logoSrc}
                  alt={gameName}
                  className="max-h-80 max-w-full object-contain object-left drop-shadow-2xl"
                />
              </div>
            ) : (
              <h1 className="mb-6 text-6xl font-black leading-tight tracking-tight text-white drop-shadow-lg">
                {gameName}
              </h1>
            )}

            {game.category && game.category.length > 0 && (
              <div className="mb-6 flex flex-wrap gap-3">
                {game.category.slice(0, 4).map((cat, idx) => (
                  <span
                    key={idx}
                    className="rounded-lg border border-white/10 bg-white/10 px-4 py-1.5 text-sm font-bold uppercase tracking-wider text-white backdrop-blur-sm"
                  >
                    {cat}
                  </span>
                ))}
              </div>
            )}

            <div className="mb-8 flex flex-wrap gap-x-6 gap-y-2 text-white/80">
              {game.version && (
                <div className="flex items-center gap-2">
                  <Info className="h-5 w-5" />
                  <span className="font-medium">v{game.version}</span>
                </div>
              )}
              {updateInfo && (
                // The update itself is in the game menu, behind the gear button
                <div className="flex items-center gap-2 rounded-full bg-primary px-3 py-0.5 text-sm font-semibold text-secondary">
                  <ArrowUpFromLine className="h-4 w-4" />
                  <span>
                    {t("gameScreen.updateAvailable")} · v{updateInfo.latestVersion}
                  </span>
                </div>
              )}
              {playTime > 0 && (
                <div className="flex items-center gap-2">
                  <Clock className="h-5 w-5" />
                  <span className="font-medium">{formatPlayTime(playTime)}</span>
                </div>
              )}
            </div>

            {gameDescription ? (
              <p className="mb-8 max-w-2xl text-lg leading-relaxed text-white/90">
                {gameDescription}
              </p>
            ) : (
              <p className="mb-8 max-w-2xl text-sm italic text-secondary">
                {loadingMedia
                  ? t("bigPicture.loadingDescription")
                  : t("bigPicture.noDescriptionAvailable")}
              </p>
            )}

            {(game.dlc || game.online) && (
              <div className="mb-8 flex flex-wrap gap-4">
                {game.dlc && (
                  <div className="flex items-center gap-2 rounded-lg border border-purple-500/30 bg-purple-500/20 px-4 py-2 text-sm font-medium text-purple-300">
                    <Download className="h-4 w-4" />
                    <span>{t("bigPicture.includesDlc")}</span>
                  </div>
                )}
                {game.online && (
                  <div className="flex items-center gap-2 rounded-lg border border-green-500/30 bg-green-500/20 px-4 py-2 text-sm font-medium text-green-300">
                    <Wifi className="h-4 w-4" />
                    <span>{t("bigPicture.onlineFix")}</span>
                  </div>
                )}
              </div>
            )}

            {achievements &&
              achievements.achievements &&
              achievements.achievements.length > 0 && (
                <div
                  onClick={() => setShowAchievements(true)}
                  className={`mb-6 cursor-pointer rounded-xl border-2 p-4 backdrop-blur-sm transition-all duration-200 ${
                    achievementsToggleFocused
                      ? "scale-105 border-primary bg-primary/30 shadow-lg shadow-primary/30 ring-4 ring-primary/50"
                      : "border-white/20 bg-white/10 hover:scale-[1.02] hover:border-primary/40 hover:bg-white/15"
                  }`}
                >
                  <div className="mb-3 flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <Trophy className="h-5 w-5 text-primary" />
                      <span className="text-sm font-semibold text-white">
                        {t("gameScreen.achievements")}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xl font-bold text-primary">
                        {achievements.achievements.filter(a => a.achieved).length}
                      </span>
                      <span className="text-sm font-medium text-white/70">
                        / {achievements.achievements.length}
                      </span>
                    </div>
                  </div>
                  <div className="relative h-2.5 overflow-hidden rounded-full bg-black/30">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-primary via-primary to-primary/90 shadow-lg shadow-primary/20 transition-all duration-500"
                      style={{
                        width: `${(achievements.achievements.filter(a => a.achieved).length / achievements.achievements.length) * 100}%`,
                      }}
                    />
                  </div>
                  <div className="mt-2 text-center text-xs font-medium text-white/60">
                    {Math.round(
                      (achievements.achievements.filter(a => a.achieved).length /
                        achievements.achievements.length) *
                        100
                    )}
                    % {t("gameScreen.achievementsUnlocked") || "Complete"}
                  </div>
                </div>
              )}

            {trainerExists && (
              <div
                className={`mb-6 flex items-center justify-between rounded-lg border p-3 backdrop-blur-sm transition-all duration-200 ${
                  trainerToggleFocused
                    ? "scale-105 border-primary bg-primary/20 shadow-lg shadow-primary/30 ring-4 ring-primary/50"
                    : "border-border bg-card/50"
                }`}
              >
                <div className="flex items-center gap-3">
                  <Bolt className="h-5 w-5 text-primary" />
                  <div className="flex flex-col">
                    <span className="text-sm font-medium text-white">
                      {t("gameScreen.launchWithTrainer")}
                    </span>
                    <span className="text-xs text-white/60">
                      {t("gameScreen.launchWithTrainerDescription")}
                    </span>
                  </div>
                </div>
                <Switch
                  checked={launchWithTrainerEnabled}
                  onCheckedChange={enabled => {
                    setLaunchWithTrainerEnabled(enabled);
                    localStorage.setItem(
                      `launch-with-trainer-${gameName}`,
                      enabled.toString()
                    );
                    toast.success(
                      enabled
                        ? t("gameScreen.trainerEnabledToast")
                        : t("gameScreen.trainerDisabledToast")
                    );
                  }}
                />
              </div>
            )}

            <div className="flex flex-wrap items-center gap-6">
              {canLaunchGame ? (
                <button
                  onClick={() => (isRunning ? openStopGameDialog() : handlePlayGame())}
                  disabled={isLaunching || (isRunning && !gameSession.canStop)}
                  className={`group flex items-center gap-4 rounded-2xl px-10 py-5 text-2xl font-black shadow-xl transition-all duration-200 disabled:opacity-50 disabled:hover:scale-100 ${
                    isRunning && !isLaunching
                      ? selectedButton === "play"
                        ? "bg-red-500 text-white shadow-red-500/50 ring-4 ring-red-500/50"
                        : "bg-red-500/80 text-white shadow-black/30 hover:scale-105 hover:bg-red-500"
                      : selectedButton === "play"
                        ? "bg-primary text-secondary shadow-primary/50 ring-4 ring-primary/50"
                        : "bg-white text-primary shadow-black/30 hover:scale-105 hover:bg-primary hover:text-secondary"
                  }`}
                >
                  {isLaunching ? (
                    <>
                      <Loader className="h-7 w-7 animate-spin" />
                      <span>{t("bigPicture.launching")}</span>
                    </>
                  ) : isRunning ? (
                    <>
                      {gameSession.isStopping ? (
                        <Loader className="h-7 w-7 animate-spin" />
                      ) : (
                        <StopCircle className="h-7 w-7" />
                      )}
                      <span>
                        {gameSession.isStopping
                          ? t("bigPicture.stopping")
                          : gameSession.canStop
                            ? t("bigPicture.stopGame")
                            : t("bigPicture.running")}
                      </span>
                      <SessionElapsedTime
                        startedAt={gameSession.startedAt}
                        active={isRunning}
                        hideWhenZero
                        className="font-mono text-lg font-semibold tabular-nums opacity-80"
                      />
                    </>
                  ) : (
                    <>
                      <Play className="h-7 w-7 fill-current" />
                      <span>{t("bigPicture.play")}</span>
                    </>
                  )}
                </button>
              ) : (
                <button
                  onClick={() => setShowBrowseExeWarning(true)}
                  className={`group flex items-center gap-4 rounded-2xl px-10 py-5 text-2xl font-black shadow-xl transition-all duration-200 ${
                    selectedButton === "play"
                      ? "bg-yellow-500 text-secondary shadow-yellow-500/50 ring-4 ring-yellow-500/50"
                      : "bg-yellow-500/80 text-secondary shadow-black/30 hover:scale-105 hover:bg-yellow-500"
                  }`}
                >
                  <FileSearch className="h-7 w-7" />
                  <span>{t("library.setExecutable")}</span>
                </button>
              )}

              <button
                onClick={handleOpenDirectory}
                className={`flex items-center gap-3 rounded-2xl border-2 px-8 py-5 text-xl font-bold backdrop-blur-sm transition-all duration-200 ${
                  selectedButton === "folder"
                    ? "scale-110 border-primary bg-primary/30 text-secondary shadow-lg shadow-primary/30 ring-4 ring-primary/50"
                    : "border-white/20 bg-white/10 text-secondary hover:scale-105 hover:border-white/40 hover:bg-white/20"
                }`}
              >
                <FolderOpen className="h-6 w-6" />
              </button>

              <button
                onClick={() => {
                  setShowManagementMenu(true);
                  setSelectedMenuItem(0);
                }}
                className={`flex items-center gap-3 rounded-2xl border-2 px-8 py-5 text-xl font-bold backdrop-blur-sm transition-all duration-200 ${
                  selectedButton === "manage"
                    ? "scale-110 border-primary bg-primary/30 text-secondary shadow-lg shadow-primary/30 ring-4 ring-primary/50"
                    : "border-white/20 bg-white/10 text-secondary hover:scale-105 hover:border-white/40 hover:bg-white/20"
                }`}
              >
                <Settings className="h-6 w-6" />
              </button>

              <button
                onClick={() => onChangeAssets?.()}
                className={`flex items-center gap-3 rounded-2xl border-2 px-8 py-5 text-xl font-bold backdrop-blur-sm transition-all duration-200 ${
                  selectedButton === "assets"
                    ? "scale-110 border-primary bg-primary/30 text-secondary shadow-lg shadow-primary/30 ring-4 ring-primary/50"
                    : "border-white/20 bg-white/10 text-secondary hover:scale-105 hover:border-white/40 hover:bg-white/20"
                }`}
              >
                <ImageIcon className="h-6 w-6" />
              </button>
              <button
                onClick={() => {
                  setDialogButtonIndex(0);
                  setBackupDialogOpen(true);
                }}
                className={`flex items-center gap-3 rounded-2xl border-2 px-6 py-5 text-base font-medium backdrop-blur-sm transition-colors ${
                  selectedButton === "backups"
                    ? "border-primary bg-primary/30 text-white ring-4 ring-primary/50"
                    : "border-white/20 bg-white/10 text-white hover:bg-white/20"
                }`}
              >
                <FolderSync className="h-6 w-6" />
                <span>{t("gameScreen.backupSaves")}</span>
              </button>
            </div>
          </div>

          {hasScreenshots && (
            <div className="absolute bottom-20 left-1/2 z-20 flex -translate-x-1/2 animate-bounce flex-col items-center gap-2 opacity-60">
              <span className="text-xs font-bold uppercase tracking-widest text-secondary">
                {t("bigPicture.screenshots")}
              </span>
              <ChevronDown className="h-6 w-6 text-secondary" />
            </div>
          )}
        </div>

        {/* VIEW 2: MEDIA */}
        <div className="relative flex h-full w-full flex-shrink-0 flex-col">
          <div className="absolute inset-0 -z-10 bg-background/90 backdrop-blur-md" />
          <div className="z-20 flex flex-wrap items-center gap-4 border-b border-border px-24 pb-10 pt-24">
            <ImageIcon className="h-8 w-8 text-primary" />
            <h2 className="text-4xl font-light tracking-wider text-primary">
              {t("bigPicture.screenshots").toUpperCase()}
            </h2>
            {hasScreenshots && (
              <div className="ml-auto flex flex-wrap items-center gap-x-8 gap-y-2 text-xs font-bold uppercase tracking-widest text-muted-foreground">
                <span>← / → {t("bigPicture.navigate")}</span>
                <span>
                  <span
                    className={`mr-2 ${getButtonBadgeClass(controllerType)} bg-primary px-2.5 py-1 text-secondary`}
                  >
                    {buttons.confirm}
                  </span>
                  {t("bigPicture.openSelect")}
                </span>
                <span>
                  <span
                    className={`mr-2 ${getButtonBadgeClass(controllerType)} border border-border bg-muted px-2.5 py-1 text-muted-foreground`}
                  >
                    {buttons.cancel}
                  </span>
                  {t("bigPicture.cancel")}
                </span>
              </div>
            )}
          </div>

          <div className="no-scrollbar flex-1 overflow-y-auto p-12 px-24 pb-32">
            <ScreenshotGallery
              screenshots={screenshots}
              index={screenshotIndex}
              lightboxOpen={screenshotLightboxOpen}
              focused={showMedia && !screenshotLightboxOpen}
              onFocus={setScreenshotIndex}
              onOpen={() => setScreenshotLightboxOpen(true)}
              onClose={() => setScreenshotLightboxOpen(false)}
              onNavigate={setScreenshotIndex}
              loading={loadingMedia}
              emptyLabel={t("bigPicture.noScreenshotsAvailable")}
              t={t}
              controllerType={controllerType}
              buttons={buttons}
            />
          </div>
        </div>
      </div>

      {/* Management Menu Overlay */}
      {showManagementMenu && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm"
          onClick={event => {
            if (event.target === event.currentTarget) handleInput("BACK");
          }}
        >
          <div
            ref={menuRef}
            className="max-h-[85vh] w-[600px] overflow-y-auto rounded-2xl border-2 border-primary/50 bg-background/95 p-8 shadow-2xl"
          >
            <h2 className="mb-6 text-3xl font-bold text-primary">
              {t("bigPicture.gameManagement") || "Game Management"}
            </h2>
            {isRunning && (
              <div className="mb-4 flex items-center gap-3 rounded-xl border border-green-500/30 bg-green-500/10 px-4 py-3 text-green-300">
                <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-green-400" />
                <span className="font-semibold">{t("library.runningSession")}</span>
                <SessionElapsedTime
                  startedAt={gameSession.startedAt}
                  active={isRunning}
                  className="ml-auto font-mono tabular-nums"
                />
              </div>
            )}
            <div className="space-y-3">
              {stopMenuOffset > 0 && (
                <button
                  onClick={() => handleManagementAction(0)}
                  data-menu-selected={selectedMenuItem === 0}
                  className={`flex w-full items-center gap-4 rounded-xl p-4 text-left transition-all ${
                    selectedMenuItem === 0
                      ? "bg-red-500 text-white shadow-lg"
                      : "bg-red-500/20 text-red-400 hover:bg-red-500/30"
                  }`}
                >
                  <StopCircle className="h-6 w-6" />
                  <span className="text-lg font-semibold">{t("library.stopGame")}</span>
                </button>
              )}
              {menuOffset > stopMenuOffset && (
                <button
                  onClick={() => handleManagementAction(stopMenuOffset)}
                  data-menu-selected={selectedMenuItem === stopMenuOffset}
                  className={`flex w-full items-center gap-4 rounded-xl p-4 text-left transition-all ${
                    selectedMenuItem === stopMenuOffset
                      ? "bg-primary text-secondary shadow-lg"
                      : "bg-primary/15 text-primary hover:bg-primary/25"
                  }`}
                >
                  <ArrowUpFromLine className="h-6 w-6" />
                  <div className="flex flex-col">
                    <span className="text-lg font-semibold">
                      {t("gameScreen.downloadUpdate")}
                    </span>
                    <span className="font-mono text-sm opacity-80">
                      {updateInfo?.localVersion || game.version || "-"} →{" "}
                      {updateInfo?.latestVersion || "-"}
                    </span>
                  </div>
                </button>
              )}
              <button
                onClick={() => handleManagementAction(menuOffset)}
                data-menu-selected={selectedMenuItem === menuOffset}
                className={`flex w-full items-center gap-4 rounded-xl p-4 text-left transition-all ${
                  selectedMenuItem === menuOffset
                    ? "bg-primary text-secondary shadow-lg"
                    : "bg-muted hover:bg-muted/80"
                }`}
              >
                <Monitor className="h-6 w-6" />
                <span className="text-lg font-semibold">
                  {t("library.createShortcut")}
                </span>
              </button>
              {steamOffset > 0 && (
                <button
                  onClick={() => handleManagementAction(1 + menuOffset)}
                  data-menu-selected={selectedMenuItem === 1 + menuOffset}
                  className={`flex w-full items-center gap-4 rounded-xl p-4 text-left transition-all ${
                    selectedMenuItem === 1 + menuOffset
                      ? "bg-primary text-secondary shadow-lg"
                      : "bg-muted hover:bg-muted/80"
                  }`}
                >
                  <Gamepad2 className="h-6 w-6" />
                  <span className="text-lg font-semibold">
                    {t("library.steamShortcuts.addToSteamRestart")}
                  </span>
                </button>
              )}
              <button
                onClick={() => handleManagementAction(1 + menuOffset + steamOffset)}
                data-menu-selected={selectedMenuItem === 1 + menuOffset + steamOffset}
                className={`flex w-full items-center gap-4 rounded-xl p-4 text-left transition-all ${
                  selectedMenuItem === 1 + menuOffset + steamOffset
                    ? "bg-primary text-secondary shadow-lg"
                    : "bg-muted hover:bg-muted/80"
                }`}
              >
                <Pencil className={`h-6 w-6 ${isRunning ? "opacity-40" : ""}`} />
                <div className="flex items-center gap-2">
                  <span className="text-lg font-semibold">
                    {t("library.changeExecutable")}
                  </span>
                  {!executableExists && (
                    <AlertTriangle className="h-5 w-5 text-yellow-500" />
                  )}
                </div>
              </button>
              <button
                onClick={() => handleManagementAction(2 + menuOffset + steamOffset)}
                data-menu-selected={selectedMenuItem === 2 + menuOffset + steamOffset}
                className={`flex w-full items-center gap-4 rounded-xl p-4 text-left transition-all ${
                  selectedMenuItem === 2 + menuOffset + steamOffset
                    ? "bg-primary text-secondary shadow-lg"
                    : "bg-muted hover:bg-muted/80"
                }`}
              >
                <Terminal className="h-6 w-6" />
                <span className="text-lg font-semibold">
                  {t("gameScreen.launchOptions")}
                </span>
              </button>
              <button
                onClick={() => handleManagementAction(3 + menuOffset + steamOffset)}
                data-menu-selected={selectedMenuItem === 3 + menuOffset + steamOffset}
                className={`flex w-full items-center gap-4 rounded-xl p-4 text-left transition-all ${
                  selectedMenuItem === 3 + menuOffset + steamOffset
                    ? "bg-primary text-secondary shadow-lg"
                    : "bg-muted hover:bg-muted/80"
                }`}
              >
                <Heart className="h-6 w-6" fill={isFavorite ? "currentColor" : "none"} />
                <span className="text-lg font-semibold">
                  {isFavorite ? "Remove favorite" : "Add favorite"}
                </span>
              </button>
              {folders.map((folder, index) => {
                const contains = folder.items?.some(
                  item => (item.game || item.name) === gameName
                );
                return (
                  <button
                    key={folder.game}
                    onClick={() =>
                      handleManagementAction(index + 4 + menuOffset + steamOffset)
                    }
                    data-menu-selected={
                      selectedMenuItem === index + 4 + menuOffset + steamOffset
                    }
                    className={`flex w-full items-center gap-4 rounded-xl p-4 text-left transition-all ${
                      selectedMenuItem === index + 4 + menuOffset + steamOffset
                        ? "bg-primary text-secondary shadow-lg"
                        : "bg-muted hover:bg-muted/80"
                    }`}
                  >
                    <FolderPlus className="h-6 w-6 shrink-0" />
                    <span className="text-lg font-semibold">
                      {contains ? "Remove from" : "Add to"} {folder.game}
                    </span>
                  </button>
                );
              })}
              <button
                onClick={() =>
                  handleManagementAction(folders.length + 4 + menuOffset + steamOffset)
                }
                data-menu-selected={
                  selectedMenuItem === folders.length + 4 + menuOffset + steamOffset
                }
                className={`flex w-full items-center gap-4 rounded-xl p-4 text-left transition-all ${isRunning ? "opacity-50" : ""} ${
                  selectedMenuItem === folders.length + 4 + menuOffset + steamOffset
                    ? "bg-red-500 text-white shadow-lg"
                    : "bg-red-500/20 text-red-400 hover:bg-red-500/30"
                }`}
              >
                <Trash2 className="h-6 w-6" />
                <span className="text-lg font-semibold">
                  {game.isCustom
                    ? t("library.removeGameFromLibrary")
                    : t("library.deleteGame")}
                </span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => handleInput("BACK")}
              className="mt-6 w-full text-center text-sm text-muted-foreground hover:text-primary"
            >
              {t("bigPicture.pressBackToClose") || "Press B to close"}
            </button>
          </div>
        </div>
      )}

      {/* Achievements View Overlay */}
      {showAchievements && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/95 backdrop-blur-md">
          <div className="flex h-[92vh] w-[95vw] flex-col rounded-3xl border-2 border-white/10 bg-gradient-to-br from-background via-background to-background/90 p-10 shadow-2xl">
            <div className="mb-8 flex items-center justify-between border-b border-white/10 pb-6">
              <div className="flex items-center gap-4">
                <div className="rounded-2xl border-2 border-primary/30 bg-primary/10 p-3">
                  <Trophy className="h-10 w-10 text-primary" />
                </div>
                <div>
                  <h2 className="text-5xl font-black text-primary">
                    {t("gameScreen.achievements")}
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">{gameName}</p>
                </div>
              </div>
              {achievements && achievements.achievements && (
                <div className="flex flex-col items-end gap-2">
                  <div className="text-3xl">
                    <span className="font-black text-primary">
                      {achievements.achievements.filter(a => a.achieved).length}
                    </span>
                    <span className="mx-2 text-muted-foreground/50">/</span>
                    <span className="font-bold text-muted-foreground">
                      {achievements.achievements.length}
                    </span>
                  </div>
                  <div className="relative h-2 w-48 overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-primary to-primary/80 shadow-lg shadow-primary/30 transition-all duration-500"
                      style={{
                        width: `${(achievements.achievements.filter(a => a.achieved).length / achievements.achievements.length) * 100}%`,
                      }}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="no-scrollbar flex-1 overflow-y-auto px-2">
              {achievementsLoading ? (
                <div className="flex h-full flex-col items-center justify-center gap-6">
                  <div className="rounded-full border-4 border-primary/20 border-t-primary p-4">
                    <Award className="h-20 w-20 animate-pulse text-primary" />
                  </div>
                  <p className="text-2xl font-bold text-primary">
                    {t("gameScreen.loadingAchievements")}
                  </p>
                </div>
              ) : paginatedAchievements.length > 0 ? (
                <div className="grid grid-cols-2 gap-5 lg:grid-cols-3 xl:grid-cols-4">
                  {paginatedAchievements.map((ach, idx) => {
                    const unlocked = ach.achieved;
                    return (
                      <div
                        key={ach.achID || idx + achievementsPage * achievementsPerPage}
                        className={`group relative flex flex-col items-center rounded-2xl border-2 p-6 shadow-xl transition-all duration-300 hover:scale-[1.02] ${
                          unlocked
                            ? "border-primary/40 bg-gradient-to-br from-primary/20 via-primary/10 to-transparent shadow-primary/20"
                            : "border-white/10 bg-white/5 hover:border-white/20"
                        } min-h-[260px]`}
                      >
                        <div
                          className={`mb-5 flex h-28 w-28 items-center justify-center rounded-xl border-2 p-2 ${
                            unlocked
                              ? "border-primary/30 bg-primary/10"
                              : "border-white/10 bg-white/5"
                          }`}
                        >
                          {ach.icon ? (
                            <img
                              src={ach.icon}
                              alt={ach.message}
                              className={`h-full w-full rounded-lg object-cover transition-all duration-300 ${
                                unlocked
                                  ? ""
                                  : "opacity-30 grayscale group-hover:opacity-50"
                              }`}
                            />
                          ) : (
                            <Award
                              className={`h-16 w-16 ${
                                unlocked ? "text-primary" : "text-white/30"
                              }`}
                            />
                          )}
                        </div>
                        <h3
                          className={`mb-2 text-center text-base font-bold leading-tight ${
                            unlocked ? "text-primary" : "text-muted-foreground"
                          }`}
                        >
                          {ach.message || "Achievement"}
                        </h3>
                        {ach.description && (
                          <p
                            className={`text-center text-xs leading-relaxed ${
                              unlocked ? "text-foreground/80" : "text-muted-foreground/70"
                            }`}
                          >
                            {ach.description}
                          </p>
                        )}
                        {unlocked && (
                          <div className="absolute right-4 top-4 rounded-full bg-primary p-1.5 shadow-lg shadow-primary/50">
                            <Check className="h-5 w-5 text-secondary" />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-6">
                  <div className="rounded-full border-2 border-white/10 bg-white/5 p-8">
                    <Trophy className="h-20 w-20 text-white/30" />
                  </div>
                  <p className="text-2xl font-bold text-muted-foreground">
                    {t("gameScreen.noAchievementsFound")}
                  </p>
                </div>
              )}
            </div>

            {totalAchievementsPages > 1 && (
              <div className="mt-8 flex items-center justify-center gap-8 border-t border-white/10 pt-6">
                <button
                  onClick={() => setAchievementsPage(prev => Math.max(0, prev - 1))}
                  disabled={achievementsPage === 0}
                  className="flex h-14 w-14 items-center justify-center rounded-xl border-2 border-primary bg-primary/10 text-primary transition-all hover:scale-110 hover:bg-primary hover:text-secondary hover:shadow-lg hover:shadow-primary/30 disabled:cursor-not-allowed disabled:opacity-20 disabled:hover:scale-100"
                >
                  <ChevronLeft className="h-7 w-7" />
                </button>
                <div className="flex flex-col items-center gap-2 rounded-xl border-2 border-white/10 bg-white/5 px-8 py-3">
                  <span className="text-3xl font-black text-primary">
                    {achievementsPage + 1}
                    <span className="mx-2 text-muted-foreground/50">/</span>
                    {totalAchievementsPages}
                  </span>
                  <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    {t("common.page")}
                  </span>
                </div>
                <button
                  onClick={() =>
                    setAchievementsPage(prev =>
                      Math.min(totalAchievementsPages - 1, prev + 1)
                    )
                  }
                  disabled={achievementsPage === totalAchievementsPages - 1}
                  className="flex h-14 w-14 items-center justify-center rounded-xl border-2 border-primary bg-primary/10 text-primary transition-all hover:scale-110 hover:bg-primary hover:text-secondary hover:shadow-lg hover:shadow-primary/30 disabled:cursor-not-allowed disabled:opacity-20 disabled:hover:scale-100"
                >
                  <ChevronRight className="h-7 w-7" />
                </button>
              </div>
            )}

            <div className="mt-6 text-center text-sm font-semibold uppercase tracking-wider text-muted-foreground">
              {t("bigPicture.pressBackToClose") || "Press B to close"}
            </div>
          </div>
        </div>
      )}

      {/* Directory Browser */}
      {showDirectoryBrowser && (
        <GamepadFileBrowser
          isOpen={showDirectoryBrowser}
          onClose={() => {
            setShowDirectoryBrowser(false);
            window.__bReleasedAt = Date.now();
          }}
          onSelect={undefined}
          initialPath={directoryBrowserPath}
          title={gameName}
          filterExe={false}
          controllerType={controllerType}
          t={t}
        />
      )}

      {/* Warning and Management Dialogs */}
      {/* Save backups and cloud restore */}
      <AlertDialog
        open={backupDialogOpen}
        onOpenChange={open => {
          if (!cloudRestoreBusy && (open || backupScreen === "options"))
            setBackupDialogOpen(open);
        }}
      >
        <AlertDialogContent className="max-h-[85vh] max-w-xl overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              {backupScreen === "cloudList"
                ? t("library.backups.backupsList")
                : t("gameScreen.backupSaves")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {backupScreen === "cloudConfirm"
                ? t("library.backups.confirmSpecificRestore")
                : t("library.backups.bigPictureMessage")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-3 py-4">
            {backupScreen === "options" && (
              <>
                {!cloudAvailable && (
                  <p className="rounded-xl border border-primary/20 bg-primary/5 p-4 text-sm text-muted-foreground">
                    <Cloud className="mr-2 inline h-5 w-5 text-primary" />
                    {t(
                      isSignedIn
                        ? "library.backups.autoCloudBackupUpgradeDesc"
                        : "library.backups.autoCloudBackupSignInDesc"
                    )}
                  </p>
                )}
                {[
                  {
                    icon: Save,
                    label: t("library.backups.backupNow", { game: gameName }),
                  },
                  { icon: RotateCcw, label: t("library.backups.restoreLatest") },
                  {
                    icon: Cloud,
                    label: cloudAvailable
                      ? t("library.backups.restoreFromCloud")
                      : t(
                          isSignedIn
                            ? "library.backups.autoCloudBackupUpgrade"
                            : "library.backups.autoCloudBackupLearnMore"
                        ),
                  },
                  ...(cloudAvailable
                    ? [
                        {
                          icon: CloudUpload,
                          label: t("library.backups.alwaysBackupToCloud"),
                          detail: autoCloudBackupEnabled ? "On" : "Off",
                        },
                      ]
                    : []),
                  { icon: X, label: t("common.close") },
                ].map(({ icon: Icon, label, detail }, index) => (
                  <button
                    key={index}
                    onClick={() => handleBackupAction(index)}
                    aria-pressed={
                      cloudAvailable && index === 3 ? autoCloudBackupEnabled : undefined
                    }
                    className={`flex w-full items-center gap-4 rounded-xl p-4 text-left transition-all duration-200 ${dialogButtonIndex === index ? "bg-primary text-secondary ring-4 ring-primary/50" : "bg-muted hover:bg-muted/80"}`}
                  >
                    <Icon className="h-6 w-6 shrink-0" />
                    <span className="flex-1 text-lg font-semibold">{label}</span>
                    {detail && <span className="text-sm font-semibold">{detail}</span>}
                  </button>
                ))}
              </>
            )}
            {backupScreen === "cloudList" && (
              <>
                {cloudBackupLoading && (
                  <p className="py-4 text-center text-muted-foreground">
                    {t("library.backups.loadingBackups")}
                  </p>
                )}
                {cloudBackupError && (
                  <p className="text-destructive py-4 text-center">{cloudBackupError}</p>
                )}
                {!cloudBackupLoading &&
                  !cloudBackupError &&
                  cloudBackups.length === 0 && (
                    <p className="py-4 text-center text-muted-foreground">
                      {t("library.backups.noBackupsFound")}
                    </p>
                  )}
                {cloudBackups.map((backup, index) => (
                  <button
                    key={backup.backupId}
                    onClick={() => handleBackupAction(index)}
                    className={`flex w-full items-center gap-4 rounded-xl p-4 text-left ${dialogButtonIndex === index ? "bg-primary text-secondary ring-4 ring-primary/50" : "bg-muted hover:bg-muted/80"}`}
                  >
                    <Cloud className="h-6 w-6 shrink-0" />
                    <span className="flex-1 truncate text-lg font-semibold">
                      {backup.backupName}
                    </span>
                    <span className="text-sm">
                      {new Date(backup.createdAt).toLocaleDateString()}
                    </span>
                  </button>
                ))}
                <button
                  onClick={() => handleBackupAction(cloudBackups.length)}
                  className={`flex w-full items-center gap-4 rounded-xl p-4 text-left ${dialogButtonIndex === cloudBackups.length ? "bg-primary text-secondary ring-4 ring-primary/50" : "bg-muted hover:bg-muted/80"}`}
                >
                  <ChevronLeft className="h-6 w-6" />
                  {t("common.back")}
                </button>
              </>
            )}
            {backupScreen === "cloudConfirm" && (
              <>
                <p className="rounded-xl bg-muted p-4 text-sm">
                  {t("library.backups.restoreSpecificWarningDesc", {
                    game: gameName,
                    backup: new Date(selectedCloudBackup?.createdAt).toLocaleString(),
                  })}{" "}
                  {t("library.backups.restoreWarningOverwrite")}
                </p>
                <button
                  disabled={cloudRestoreBusy}
                  onClick={() => handleBackupAction(0)}
                  className={`flex w-full items-center gap-4 rounded-xl p-4 text-left ${dialogButtonIndex === 0 ? "bg-primary text-secondary ring-4 ring-primary/50" : "bg-muted hover:bg-muted/80"}`}
                >
                  {cloudRestoreBusy ? (
                    <Loader className="h-6 w-6 animate-spin" />
                  ) : (
                    <RotateCcw className="h-6 w-6" />
                  )}
                  {t("library.backups.restoreButton")}
                </button>
                <button
                  disabled={cloudRestoreBusy}
                  onClick={() => handleBackupAction(1)}
                  className={`flex w-full items-center gap-4 rounded-xl p-4 text-left ${dialogButtonIndex === 1 ? "bg-primary text-secondary ring-4 ring-primary/50" : "bg-muted hover:bg-muted/80"}`}
                >
                  <X className="h-6 w-6" />
                  {t("common.cancel")}
                </button>
              </>
            )}
          </div>
        </AlertDialogContent>
      </AlertDialog>

      {/* VR Warning Dialog */}
      <AlertDialog open={showVrWarning} onOpenChange={setShowVrWarning}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("library.vrWarning.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("library.vrWarning.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="outline" onClick={() => setShowVrWarning(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              onClick={() => {
                setShowVrWarning(false);
                handlePlayGame(true);
              }}
            >
              {t("library.vrWarning.confirm")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Online Fix Warning Dialog */}
      <AlertDialog open={showOnlineFixWarning} onOpenChange={setShowOnlineFixWarning}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("download.onlineFixWarningTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("download.onlineFixWarningDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              onClick={() => {
                setShowOnlineFixWarning(false);
                handlePlayGame(true);
              }}
            >
              {t("common.ok")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Steam Not Running Dialog */}
      <AlertDialog
        open={showSteamNotRunningWarning}
        onOpenChange={open => {
          if (!open) closeSteamNotRunningWarning();
        }}
      >
        <AlertDialogContent className="max-w-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-2xl">
              {t("library.steamNotRunning")}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-base">
              {t("library.steamNotRunningMessage")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex gap-4 py-4">
            <button
              onClick={handleStartSteamAndPlay}
              disabled={isStartingSteam}
              className={`flex flex-1 items-center justify-center gap-3 rounded-xl p-4 text-lg font-semibold transition-all duration-200 ${
                dialogButtonIndex === 0
                  ? "scale-105 bg-primary text-secondary shadow-lg shadow-primary/30 ring-4 ring-primary/50"
                  : "bg-muted hover:bg-muted/80"
              } ${isStartingSteam ? "cursor-not-allowed opacity-80" : ""}`}
            >
              {isStartingSteam ? (
                <>
                  <Loader className="h-6 w-6 animate-spin" />
                  <span>{t("gameScreen.startingSteam")}</span>
                </>
              ) : (
                <>
                  <Play className="h-6 w-6" />
                  <span>{t("gameScreen.startSteam")}</span>
                </>
              )}
            </button>
            <button
              onClick={closeSteamNotRunningWarning}
              className={`flex flex-1 items-center justify-center gap-3 rounded-xl p-4 text-lg font-semibold transition-all duration-200 ${
                dialogButtonIndex === 1
                  ? "scale-105 bg-primary text-secondary shadow-lg shadow-primary/30 ring-4 ring-primary/50"
                  : "bg-muted hover:bg-muted/80"
              }`}
            >
              <X className="h-6 w-6" />
              <span>{t("common.cancel")}</span>
            </button>
          </div>
        </AlertDialogContent>
      </AlertDialog>

      {/* Browse Executable - GamepadFileBrowser direct */}
      <ExecutableManagerDialog
        open={showBrowseExeWarning}
        onClose={() => {
          setShowBrowseExeWarning(false);
          window.__bReleasedAt = Date.now();
        }}
        gameName={gameName}
        isCustom={game.isCustom}
        t={t}
        bigPictureMode={true}
        onSave={exeList => {
          if (exeList && exeList.length > 0) {
            setExecutableExists(true);
            toast.success(
              t("library.executableUpdated") || "Executable updated successfully"
            );
          }
        }}
      />

      {/* Delete Confirmation Dialog - BigPicture Style */}
      <AlertDialog
        open={showStopGameDialog}
        onOpenChange={open => {
          if (!open && !gameSession.isStopping) setShowStopGameDialog(false);
        }}
      >
        <AlertDialogContent className="max-w-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-2xl">
              {t("library.stopGameConfirm", { game: gameName })}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-base">
              <SessionElapsedTime
                startedAt={gameSession.startedAt}
                active={showStopGameDialog}
                render={time => t("library.stopGameDescription", { time })}
              />
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex gap-4 py-4">
            <button
              onClick={() => setShowStopGameDialog(false)}
              disabled={gameSession.isStopping}
              className={`flex flex-1 items-center justify-center gap-3 rounded-xl p-4 text-lg font-semibold transition-all duration-200 ${
                dialogButtonIndex === 0
                  ? "scale-105 bg-primary text-secondary shadow-lg shadow-primary/30 ring-4 ring-primary/50"
                  : "bg-muted hover:bg-muted/80"
              }`}
            >
              <X className="h-6 w-6" />
              <span>{t("common.cancel")}</span>
            </button>
            <button
              onClick={handleStopGame}
              disabled={gameSession.isStopping}
              className={`flex flex-1 items-center justify-center gap-3 rounded-xl p-4 text-lg font-semibold transition-all duration-200 ${
                dialogButtonIndex === 1
                  ? "scale-105 bg-red-500 text-white shadow-lg shadow-red-500/30 ring-4 ring-red-500/50"
                  : "bg-red-500/80 text-white hover:bg-red-500"
              } ${gameSession.isStopping ? "cursor-not-allowed opacity-50" : ""}`}
            >
              {gameSession.isStopping ? (
                <Loader className="h-6 w-6 animate-spin" />
              ) : (
                <StopCircle className="h-6 w-6" />
              )}
              <span>
                {gameSession.isStopping
                  ? t("bigPicture.stopping")
                  : t("library.stopGame")}
              </span>
            </button>
          </div>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
        <AlertDialogContent className="max-w-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-2xl">
              {t("library.deleteGameConfirm", { game: gameName })}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-base">
              {t("library.deleteGameDescription", { game: gameName })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex gap-4 py-4">
            <button
              onClick={undefined}
              disabled={isUninstalling}
              className={`flex flex-1 items-center justify-center gap-3 rounded-xl p-4 text-lg font-semibold transition-all duration-200 ${
                dialogButtonIndex === 0
                  ? "scale-105 bg-primary text-secondary shadow-lg shadow-primary/30 ring-4 ring-primary/50"
                  : "bg-muted hover:bg-muted/80"
              } ${isUninstalling ? "cursor-not-allowed opacity-50" : ""}`}
            >
              <X className="h-6 w-6" />
              <span>{t("common.cancel")}</span>
            </button>
            <button
              onClick={undefined}
              disabled={isUninstalling}
              className={`flex flex-1 items-center justify-center gap-3 rounded-xl p-4 text-lg font-semibold transition-all duration-200 ${
                dialogButtonIndex === 1
                  ? "scale-105 bg-red-500 text-white shadow-lg shadow-red-500/30 ring-4 ring-red-500/50"
                  : "bg-red-500/80 text-white hover:bg-red-500"
              } ${isUninstalling ? "cursor-not-allowed opacity-50" : ""}`}
            >
              {isUninstalling ? (
                <>
                  <Loader className="h-6 w-6 animate-spin" />
                  <span>{t("library.deleting")}</span>
                </>
              ) : (
                <>
                  <Trash2 className="h-6 w-6" />
                  <span>{t("library.delete")}</span>
                </>
              )}
            </button>
          </div>
        </AlertDialogContent>
      </AlertDialog>

      {/* Executable Selection Dialog - BigPicture Style */}
      <AlertDialog open={showExecutableSelect} onOpenChange={setShowExecutableSelect}>
        <AlertDialogContent className="max-w-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-2xl">
              {t("library.selectExecutable")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("library.selectExecutableDescription") ||
                "Multiple executables found. Please select which one to launch."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-3 py-4">
            {availableExecutables.map((exe, index) => (
              <button
                key={index}
                onClick={undefined}
                className={`flex w-full items-center gap-4 rounded-xl p-4 text-left transition-all duration-200 ${
                  dialogButtonIndex === index
                    ? "scale-105 bg-primary text-secondary shadow-lg shadow-primary/30 ring-4 ring-primary/50"
                    : "bg-muted hover:bg-muted/80"
                }`}
              >
                <FileSearch className="h-6 w-6" />
                <div className="flex-1">
                  <div className="text-lg font-semibold">{exe.split(/[/\\]/).pop()}</div>
                  <div className="truncate text-sm text-muted-foreground">{exe}</div>
                </div>
                {index === 0 && (
                  <span className="shrink-0 rounded bg-primary/20 px-2 py-1 text-xs font-medium">
                    {t("library.executableManager.primary")}
                  </span>
                )}
              </button>
            ))}
            <button
              onClick={undefined}
              className={`flex w-full items-center gap-4 rounded-xl p-4 text-left transition-all duration-200 ${
                dialogButtonIndex === availableExecutables.length
                  ? "scale-105 bg-primary text-secondary shadow-lg shadow-primary/30 ring-4 ring-primary/50"
                  : "bg-muted hover:bg-muted/80"
              }`}
            >
              <X className="h-6 w-6" />
              <span className="text-lg font-semibold">{t("common.cancel")}</span>
            </button>
          </div>
        </AlertDialogContent>
      </AlertDialog>

      {showLaunchOptions && (
        <VirtualKeyboard
          value={launchCommand}
          onChange={setLaunchCommand}
          onClose={() => setShowLaunchOptions(false)}
          onConfirm={saveLaunchOptions}
          suggestions={[]}
          layout={keyboardLayout}
          placeholder={t("gameScreen.launchCommandPlaceholder")}
          symbols
          t={t}
          controllerType={controllerType}
        />
      )}

      {/* Executable Manager Dialog */}
      <ExecutableManagerDialog
        open={showExecutableManager}
        onClose={() => setShowExecutableManager(false)}
        gameName={gameName}
        isCustom={game.isCustom}
        t={t}
        bigPictureMode={true}
        onSave={async executables => {
          // Update executable existence check
          if (executables && executables.length > 0) {
            const exists = await window.electron.checkFileExists(executables[0]);
            setExecutableExists(exists);
          }
        }}
      />

      <AnimatePresence>
        {isLaunching && (
          <LaunchOverlay
            isVisible={true}
            gameName={gameName}
            logoSrc={logoSrc}
            gridSrc={gridSrc}
            bgSrc={bgImage}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

export { InstalledGameDetailsView };
