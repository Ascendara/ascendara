import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { ChevronRight, Folder, FolderOpen, Import, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useState, useEffect } from "react";
import { getFolderByName, deleteFolder, loadFolders } from "@/lib/folderManager";
import { loadGameCover } from "@/lib/gameImageCache";
import { useLanguage } from "@/context/LanguageContext";
import { useNavigate } from "react-router-dom";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";

// Keep covers available synchronously when cards remount after navigation.
const thumbnailCache = new Map();
window.addEventListener("game-cover-updated", ({ detail }) => {
  if (!detail?.gameName) return;
  if (detail.dataUrl) thumbnailCache.set(detail.gameName, detail.dataUrl);
  else thumbnailCache.delete(detail.gameName);
});
const getPreview = items =>
  items.slice(0, 4).map(game => {
    const id = game.game || game.name;
    return { id, name: id, image: thumbnailCache.get(id) || null };
  });

const FolderCard = ({
  name,
  onClick,
  className,
  refreshKey,
  folder: suppliedFolder,
  variant = "grid",
  updateCount = 0,
}) => {
  const { t } = useLanguage();
  const navigate = useNavigate();
  const [isHovered, setIsHovered] = useState(false);
  const folder = suppliedFolder || getFolderByName(name);
  // The library passes in the games to show, including ones that aren't installed
  const folderGames = (folder?.items || []).filter(game => !game._missing);
  const previewKey = JSON.stringify(
    folderGames.slice(0, 4).map(game => game.game || game.name)
  );
  const [gameThumbnails, setGameThumbnails] = useState(() => getPreview(folderGames));
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);

  useEffect(() => {
    let active = true;
    const ids = JSON.parse(previewKey);
    const games = folderGames.slice(0, 4);
    const refresh = async () => {
      const results = await Promise.all(
        ids.map(async (id, index) => {
          let image = thumbnailCache.get(id);
          if (!image) {
            image = await loadGameCover(games[index]);
            if (image) thumbnailCache.set(id, image);
          }
          return { id, name: id, image };
        })
      );
      if (active) setGameThumbnails(results);
    };
    const onCoverUpdate = ({ detail }) => {
      if (ids.includes(detail?.gameName)) refresh();
    };
    refresh();
    window.addEventListener("game-cover-updated", onCoverUpdate);
    return () => {
      active = false;
      window.removeEventListener("game-cover-updated", onCoverUpdate);
    };
  }, [previewKey, refreshKey]);

  useEffect(() => {
    const onRemoveRequested = ({ detail }) => {
      if (detail?.folderName === name) setShowDeleteDialog(true);
    };
    window.addEventListener("ascendara:remove-folder-requested", onRemoveRequested);
    return () =>
      window.removeEventListener("ascendara:remove-folder-requested", onRemoveRequested);
  }, [name]);

  const handleFolderClick = e => {
    e.stopPropagation();
    if (onClick) {
      onClick();
    } else {
      navigate(`/folderview/${encodeURIComponent(name)}`);
    }
  };

  const slots = Array(4)
    .fill(null)
    .map((_, i) => gameThumbnails[i] ?? null);

  const folderSubtitle =
    folderGames.length === 0
      ? t("library.dragGamesHere")
      : `${folderGames.length} ${t("library.gamesInFolder")}`;

  return (
    <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
      {variant === "list" ? (
        <div
          data-library-folder={name}
          className={cn(
            "group relative flex cursor-pointer items-center gap-4 rounded-xl border border-border/60 bg-card p-2 pr-4 shadow-sm transition-all duration-200",
            "hover:border-primary/30 hover:bg-accent/30 hover:shadow-md",
            className
          )}
          onClick={handleFolderClick}
        >
          {/* Cover strip, same footprint as the game row banner so titles line up */}
          <div className="relative grid h-[72px] w-56 shrink-0 grid-cols-4 gap-px overflow-hidden rounded-lg bg-zinc-900 shadow-sm md:w-64">
            {slots.map((slot, index) =>
              slot?.image ? (
                <img
                  key={slot.id}
                  src={slot.image}
                  alt={slot.name}
                  className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                />
              ) : (
                <div
                  key={`empty-${index}`}
                  className="flex items-center justify-center bg-muted/40"
                >
                  <Folder className="h-4 w-4 text-muted-foreground/30" />
                </div>
              )
            )}
            <span className="absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-white">
              <Folder className="h-3 w-3" />
              {folderGames.length}
            </span>
            {updateCount > 0 && (
              <span
                className="absolute right-1.5 top-1.5 flex items-center gap-1 rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-secondary"
                title={t("gameScreen.updateBadge")}
              >
                <Import className="h-3 w-3" />
                {updateCount}
              </span>
            )}
          </div>

          <div className="flex min-w-0 flex-1 flex-col justify-center gap-1">
            <h3 className="flex items-center gap-2 truncate text-sm font-semibold leading-tight text-foreground">
              <Folder className="h-4 w-4 shrink-0 text-primary/70 group-hover:hidden" />
              <FolderOpen className="hidden h-4 w-4 shrink-0 text-primary/70 group-hover:block" />
              <span className="truncate">{name}</span>
            </h3>
            <p className="text-xs text-muted-foreground">{folderSubtitle}</p>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              className="hover:bg-destructive/10 rounded-md p-2 text-muted-foreground opacity-0 transition-all hover:text-red-500 group-hover:opacity-100"
              title={t("library.removeFolder")}
              onClick={e => {
                e.stopPropagation();
                setShowDeleteDialog(true);
              }}
            >
              <Trash2 className="h-4 w-4" />
            </button>
            <ChevronRight className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
          </div>
        </div>
      ) : (
        <Card
          data-library-folder={name}
          className={cn(
            "group relative overflow-hidden rounded-xl border border-border bg-card shadow-md transition-all duration-200",
            "press hover:-translate-y-1 hover:border-primary/30 hover:shadow-xl",
            "cursor-pointer",
            className
          )}
          onClick={handleFolderClick}
          onMouseEnter={() => setIsHovered(true)}
          onMouseLeave={() => setIsHovered(false)}
        >
          <CardContent className="p-0">
            <div className="relative aspect-[2/3] overflow-hidden bg-muted/20">
              {/* 2×2 portrait thumbnail grid */}
              <div className="grid h-full w-full grid-cols-2 grid-rows-2 gap-0.5 p-0.5">
                {slots.map((slot, index) =>
                  slot?.image ? (
                    <div key={slot.id} className="overflow-hidden">
                      <img
                        src={slot.image}
                        alt={slot.name}
                        className="h-full w-full object-cover"
                      />
                    </div>
                  ) : (
                    <div
                      key={`empty-${index}`}
                      className="flex items-center justify-center bg-muted/40"
                    >
                      <Folder className="h-5 w-5 text-muted-foreground/30" />
                    </div>
                  )
                )}
              </div>

              {/* Hover overlay */}
              <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent opacity-0 transition-opacity duration-200 group-hover:opacity-100" />

              {/* Delete button — top-right on hover */}
              <button
                type="button"
                className={cn(
                  "hover:bg-destructive/80 absolute right-2 top-2 z-20 rounded-full bg-black/50 p-1.5 text-white transition-opacity",
                  isHovered ? "opacity-100" : "pointer-events-none opacity-0"
                )}
                title={t("library.removeFolder")}
                onClick={e => {
                  e.stopPropagation();
                  setShowDeleteDialog(true);
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>

              {/* Game count badge — top-left */}
              <span className="absolute left-2 top-2 z-20 flex items-center gap-1 rounded bg-black/50 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                {isHovered ? (
                  <FolderOpen className="h-3 w-3" />
                ) : (
                  <Folder className="h-3 w-3" />
                )}
                {folderGames.length}
              </span>

              {updateCount > 0 && (
                <span className="absolute bottom-2 left-2 z-20 flex items-center gap-1 rounded-full bg-primary px-2 py-0.5 text-[10px] font-semibold text-secondary">
                  <Import className="h-3 w-3" />
                  {updateCount > 1
                    ? `${t("gameScreen.updateBadge")} (${updateCount})`
                    : t("gameScreen.updateBadge")}
                </span>
              )}
            </div>
          </CardContent>
          <CardFooter className="flex flex-col items-start gap-1 px-3 py-2">
            <h3 className="w-full truncate text-sm font-semibold leading-tight text-foreground">
              {name}
            </h3>
            <p className="text-xs text-muted-foreground">{folderSubtitle}</p>
          </CardFooter>
        </Card>
      )}
      {/* Remove Folder Alert Dialog */}
      <AlertDialogContent className="border-border bg-background">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("library.confirmRemoveFolderTitle")}</AlertDialogTitle>
          <AlertDialogDescription className="text-muted-foreground">
            {t("library.confirmRemoveFolderDesc")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel
            className="text-foreground"
            onClick={e => {
              e.stopPropagation();
              setShowDeleteDialog(false);
            }}
          >
            {t("common.cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            className="text-secondary"
            onClick={e => {
              e.stopPropagation();
              // Move games back to main library
              const folders = loadFolders();
              const folder = folders.find(f => f.game === name);
              let updatedGames = [];
              if (folder && folder.items && folder.items.length > 0) {
                // Add all games back to main list
                const mainGames = JSON.parse(localStorage.getItem("games") || "[]");
                updatedGames = [...mainGames, ...folder.items];
                localStorage.setItem("games", JSON.stringify(updatedGames));
              }
              // Remove folder-specific favorites
              const favoritesObj = JSON.parse(localStorage.getItem("favorites") || "{}");
              if (favoritesObj[name]) {
                delete favoritesObj[name];
                localStorage.setItem("favorites", JSON.stringify(favoritesObj));
              }
              // Delete folder
              deleteFolder(name);
              setShowDeleteDialog(false);
              // Optionally trigger a refresh (emit event or callback)
              window.dispatchEvent(new CustomEvent("ascendara:folders-updated"));
            }}
          >
            {t("library.removeFolder")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

export default FolderCard;
