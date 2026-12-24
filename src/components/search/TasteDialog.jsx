import { useState } from "react";
import { RotateCcw, ShieldCheck, X } from "lucide-react";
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
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useLanguage } from "@/context/LanguageContext";
import { isMatureCategory } from "@/lib/matureContent";
import { genresOf, titleOf } from "@/lib/tasteEngine";
import { sanitizeText } from "@/lib/utils";
import { startFresh, withFeedback } from "@/services/games/tasteService";
import GenreChoice from "./GenreChoice";

const SOURCES = ["installed", "saved", "stores"];
const FEEDBACK = ["likes", "dislikes", "hidden"];

function Row({ title, detail, level, action, onAction, icon: Icon = X }) {
  return (
    <li className="flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-accent/50">
      <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
        {sanitizeText(title)}
      </span>
      {detail && <span className="shrink-0 text-xs text-muted-foreground">{detail}</span>}
      {level !== undefined && (
        <span className="h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-muted">
          <span
            className="block h-full rounded-full bg-primary"
            style={{ width: `${Math.max(6, Math.round(level * 100))}%` }}
          />
        </span>
      )}
      <button
        type="button"
        onClick={onAction}
        aria-label={`${action}: ${title}`}
        title={action}
        className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <Icon className="h-4 w-4" />
      </button>
    </li>
  );
}

const Empty = ({ children }) => (
  <p className="py-8 text-center text-sm text-muted-foreground">{children}</p>
);

/** What For You knows, where it got it from, and how to change it. */
export default function TasteDialog({
  open,
  onOpenChange,
  profile,
  genres,
  signals,
  taste,
  onChange,
  showMature,
}) {
  const { t } = useLanguage();
  const [confirming, setConfirming] = useState(false);
  const top = profile.topGenres
    .filter(({ genre }) => showMature || !isMatureCategory(genre))
    .slice(0, 6);
  const excludedKeys = new Set(taste.excluded);
  const excluded = signals.filter(signal => excludedKeys.has(signal.key));
  // A game with no known genres can't shape anything
  const hasUseful = excluded.some(
    signal => genresOf(signal).length || signal.gameID || signal.steamAppId
  );
  const feedbackCount = FEEDBACK.reduce((sum, key) => sum + taste[key].length, 0);

  const removeSeed = seed => {
    // A liked game is only here because of that feedback
    if (seed.kind === "liked") {
      const liked = taste.likes.find(item => titleOf(item) === seed.name);
      onChange(withFeedback(taste, liked || { game: seed.name }, "clear"));
      return;
    }
    const keys = signals
      .filter(signal => signal.key === seed.key || signal.game === seed.name)
      .map(signal => signal.key);
    onChange({ ...taste, excluded: [...new Set([...taste.excluded, ...keys])] });
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[85vh] max-w-2xl flex-col">
          <DialogHeader>
            <DialogTitle>{t("search.forYou.taste.title")}</DialogTitle>
            <DialogDescription className="flex items-start gap-2">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              {t("search.forYou.taste.privacy")}
            </DialogDescription>
          </DialogHeader>

          <Tabs defaultValue="genres" className="flex min-h-0 flex-1 flex-col">
            <TabsList className="self-start">
              <TabsTrigger value="genres">{t("search.forYou.taste.genres")}</TabsTrigger>
              <TabsTrigger value="games">{t("search.forYou.taste.games")}</TabsTrigger>
              <TabsTrigger value="feedback">
                {t("search.forYou.taste.feedback")}
                {feedbackCount > 0 && ` (${feedbackCount})`}
              </TabsTrigger>
            </TabsList>

            <div className="mt-2 h-[46vh] overflow-y-auto pr-1">
              <TabsContent value="genres" className="space-y-6">
                {top.length > 0 && (
                  <dl className="space-y-2.5">
                    {top.map(({ genre, share, level }) => (
                      <div
                        key={genre}
                        className="grid grid-cols-[10rem_1fr_3rem] items-center gap-3 text-sm"
                      >
                        <dt className="truncate font-medium text-foreground">{genre}</dt>
                        <dd className="h-2 overflow-hidden rounded-full bg-muted">
                          <div
                            className="h-full rounded-full bg-primary"
                            style={{ width: `${Math.round(level * 100)}%` }}
                          />
                        </dd>
                        <dd className="text-right text-xs tabular-nums text-muted-foreground">
                          {Math.round(share * 100)}%
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
                <div className="space-y-3">
                  <p className="text-sm text-muted-foreground">
                    {t("search.forYou.genre.hint")}
                  </p>
                  <GenreChoice
                    genres={genres}
                    liked={taste.likedGenres}
                    avoided={taste.avoidedGenres}
                    onChange={patch => onChange({ ...taste, ...patch })}
                  />
                </div>
              </TabsContent>

              <TabsContent value="games" className="space-y-5">
                <div className="space-y-3 rounded-xl bg-muted/40 p-4">
                  {SOURCES.map(source => (
                    <label
                      key={source}
                      className="flex cursor-pointer items-center gap-4 text-sm"
                    >
                      <span className="flex-1">
                        <span className="block font-medium text-foreground">
                          {t(`search.forYou.sources.${source}.title`)}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {t(`search.forYou.sources.${source}.description`)}
                        </span>
                      </span>
                      <Switch
                        checked={taste.sources[source]}
                        onCheckedChange={value =>
                          onChange({
                            ...taste,
                            sources: { ...taste.sources, [source]: value },
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
                {profile.seeds.length ? (
                  <ul>
                    {profile.seeds.map(seed => (
                      <Row
                        key={seed.key}
                        title={seed.name}
                        detail={t(`search.forYou.kind.${seed.kind}`)}
                        level={seed.strength / profile.maxStrength}
                        action={t("search.forYou.taste.ignore")}
                        onAction={() => removeSeed(seed)}
                      />
                    ))}
                  </ul>
                ) : (
                  <Empty>{t("search.forYou.taste.noGames")}</Empty>
                )}
                {hasUseful && (
                  <div>
                    <div className="flex items-center justify-between">
                      <h4 className="text-sm font-semibold text-foreground">
                        {t("search.forYou.taste.ignored")}
                      </h4>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => onChange({ ...taste, excluded: [] })}
                      >
                        {t("search.forYou.taste.useAll")}
                      </Button>
                    </div>
                    <ul>
                      {excluded.slice(0, 100).map(signal => (
                        <Row
                          key={signal.key}
                          title={signal.game}
                          icon={RotateCcw}
                          action={t("search.forYou.taste.useAgain")}
                          onAction={() =>
                            onChange({
                              ...taste,
                              excluded: taste.excluded.filter(key => key !== signal.key),
                            })
                          }
                        />
                      ))}
                    </ul>
                  </div>
                )}
              </TabsContent>

              <TabsContent value="feedback" className="space-y-5">
                {feedbackCount === 0 && (
                  <Empty>{t("search.forYou.taste.noFeedback")}</Empty>
                )}
                {FEEDBACK.filter(key => taste[key].length).map(key => (
                  <div key={key}>
                    <h4 className="text-sm font-semibold text-foreground">
                      {t(`search.forYou.taste.${key}`)}
                    </h4>
                    <ul>
                      {taste[key].map(game => (
                        <Row
                          key={game.game}
                          title={game.game}
                          action={t("search.forYou.taste.remove")}
                          onAction={() => onChange(withFeedback(taste, game, "clear"))}
                        />
                      ))}
                    </ul>
                  </div>
                ))}
              </TabsContent>
            </div>
          </Tabs>

          <div className="flex items-center justify-between gap-4 border-t border-border/60 pt-4">
            <p className="text-xs text-muted-foreground">
              {t("search.forYou.taste.freshHint")}
            </p>
            <Button
              variant="outline"
              className="shrink-0 gap-2"
              onClick={() => setConfirming(true)}
            >
              <RotateCcw className="h-4 w-4" />
              {t("search.forYou.taste.fresh")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("search.forYou.taste.freshTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("search.forYou.taste.freshDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="text-secondary"
              onClick={() => {
                onChange(startFresh(taste, signals));
                onOpenChange(false);
              }}
            >
              {t("search.forYou.taste.fresh")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
