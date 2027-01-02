import { memo, useEffect, useState } from "react";
import { Download, FolderPlus, Gamepad2, RotateCcw, Trash2 } from "lucide-react";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { useLanguage } from "@/context/LanguageContext";
import { loadGameCover } from "@/lib/gameImageCache";
import { cn } from "@/lib/utils";

// A game in the library that isn't installed: saved in Play Later, or kept in History
function CollectionGameCard({
  game,
  viewMode = "grid",
  disabled = false,
  onOpen,
  onMoveToFolder,
  onRemove,
}) {
  const { t } = useLanguage();
  const [image, setImage] = useState(null);
  const name = game.game;

  useEffect(() => {
    let active = true;
    loadGameCover(game).then(cover => {
      if (active) setImage(cover);
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, game.imgID, game.coverUrl]);

  const isHistory = game._collection === "history";
  const open = () => {
    if (!disabled) onOpen?.(game);
  };
  const cardProps = {
    role: "button",
    tabIndex: disabled ? -1 : 0,
    "aria-label": `${name} (${t("library.collection.notInstalled")})`,
    "aria-disabled": disabled,
    onClick: open,
    onKeyDown: event => {
      if (event.target !== event.currentTarget) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        open();
      }
    },
  };
  const cover = image ? (
    <img
      src={image}
      alt=""
      className="h-full w-full object-cover opacity-50 grayscale-[40%] transition-all duration-300 group-hover:opacity-80 group-hover:grayscale-0"
    />
  ) : (
    <div className="flex h-full w-full items-center justify-center bg-muted">
      <Gamepad2 className="h-12 w-12 text-muted-foreground/30" />
    </div>
  );
  const badge = (
    <span className="flex items-center gap-1 rounded bg-black/60 px-2 py-0.5 text-[10px] font-semibold text-white">
      {isHistory ? <RotateCcw className="h-3 w-3" /> : <Download className="h-3 w-3" />}
      {t("library.collection.notInstalled")}
    </span>
  );
  const collection = isHistory
    ? t("library.history.title")
    : t("library.playLater.title");
  const action = (Icon, label, run) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      className="rounded-full bg-black/50 p-1.5 text-white hover:bg-black/70"
      onClick={event => {
        event.stopPropagation();
        run();
      }}
    >
      <Icon className="h-3.5 w-3.5" />
    </button>
  );
  const actions = !disabled && (
    <>
      {onMoveToFolder &&
        action(FolderPlus, t("library.moveToFolder.title"), () => onMoveToFolder(game))}
      {onRemove && action(Trash2, t("library.playLater.remove"), () => onRemove(game))}
    </>
  );

  if (viewMode === "list") {
    return (
      <div
        {...cardProps}
        className={cn(
          "group relative flex items-center gap-4 rounded-xl border border-border/60 bg-card p-2 pr-4 shadow-sm transition-all duration-200",
          "focus:outline-none focus-visible:ring-2 focus-visible:ring-primary",
          !disabled && "cursor-pointer hover:border-primary/30 hover:bg-accent/30"
        )}
      >
        <div className="relative h-[72px] w-56 shrink-0 overflow-hidden rounded-lg md:w-64">
          {cover}
        </div>
        <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
          <h3 className="w-full truncate text-sm font-semibold leading-tight text-muted-foreground">
            {name}
          </h3>
          {badge}
        </div>
        <div className="flex shrink-0 gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
          {actions}
        </div>
      </div>
    );
  }

  return (
    <Card
      {...cardProps}
      className={cn(
        "group relative overflow-hidden rounded-xl border border-border bg-card shadow-md transition-all duration-200",
        "focus:outline-none focus-visible:ring-2 focus-visible:ring-primary",
        !disabled && "press cursor-pointer hover:-translate-y-1 hover:shadow-xl"
      )}
    >
      <CardContent className="p-0">
        <div className="relative aspect-[2/3] overflow-hidden">
          {cover}
          <div className="absolute left-2 top-2">{badge}</div>
          <div className="absolute bottom-2 right-2 flex gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
            {actions}
          </div>
        </div>
      </CardContent>
      <CardFooter className="flex flex-col items-start gap-1 px-3 py-2">
        <h3 className="w-full truncate text-sm font-semibold leading-tight text-muted-foreground">
          {name}
        </h3>
        <p className="text-xs text-muted-foreground">{collection}</p>
      </CardFooter>
    </Card>
  );
}

export default memo(CollectionGameCard);
