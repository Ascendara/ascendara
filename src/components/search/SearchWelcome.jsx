import { useEffect, useState } from "react";
import {
  Compass,
  Dices,
  LayoutGrid,
  SlidersHorizontal,
  Smile,
  Sparkles,
  ThumbsUp,
} from "lucide-react";
import { isPageTourPending } from "@/components/PageTours";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { useLanguage } from "@/context/LanguageContext";
import { useGatedPrompt } from "@/lib/promptGate";
import { isSearchWelcomeSeen, markSearchWelcomeSeen } from "@/lib/searchWelcome";
import { useCatalogArt } from "./TasteCard";

const FEATURES = [
  ["picks", Sparkles],
  ["moods", Smile],
  ["feedback", ThumbsUp],
  ["adventure", Compass],
  ["surprise", Dices],
  ["taste", SlidersHorizontal],
];
const COVERS = 3;

function Cover({ game }) {
  const { image } = useCatalogArt(game);
  return (
    <div className="h-full flex-1 bg-muted">
      {image && <img src={image} alt="" className="h-full w-full object-cover" />}
    </div>
  );
}

/**
 * Introduces the redesigned Search page, once, to people who used the old one.
 * New users get the page tour instead, which covers the same things.
 */
export default function SearchWelcome({ ready, feed, onForYou, onBrowse }) {
  const { t } = useLanguage();
  const [wanted, setWanted] = useState(false);
  const open = useGatedPrompt("searchWelcome", wanted && ready);

  useEffect(() => {
    if (!ready || isSearchWelcomeSeen()) return;
    if (isPageTourPending("search")) markSearchWelcomeSeen();
    else setWanted(true);
  }, [ready]);

  const close = next => {
    markSearchWelcomeSeen();
    setWanted(false);
    next?.();
  };

  return (
    <Dialog open={open} onOpenChange={value => !value && close()}>
      <DialogContent
        // Focus on the dialog, so no button looks pre-selected
        onOpenAutoFocus={event => {
          event.preventDefault();
          event.currentTarget.focus();
        }}
        className="max-h-[90vh] max-w-2xl gap-0 overflow-y-auto p-0 focus:outline-none [&>button]:rounded-full [&>button]:bg-background/80 [&>button]:p-1.5 [&>button]:opacity-100"
      >
        {feed.length >= COVERS && (
          <div className="relative flex h-40 gap-1 overflow-hidden" aria-hidden="true">
            {feed.slice(0, COVERS).map(({ key, game }) => (
              <Cover key={key} game={game} />
            ))}
            <div className="absolute inset-0 bg-gradient-to-t from-background to-transparent" />
          </div>
        )}
        <div className="space-y-6 p-6">
          <div className="space-y-2 pr-8">
            <DialogTitle className="text-2xl font-bold text-foreground">
              {t("search.welcome.title")}
            </DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              {t("search.welcome.description")}
            </DialogDescription>
          </div>
          <ul className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
            {FEATURES.map(([id, Icon]) => (
              <li key={id} className="flex gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Icon className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <p className="mb-0 text-sm font-semibold text-foreground">
                    {t(`search.welcome.${id}.title`)}
                  </p>
                  <p className="mb-0 mt-0.5 text-sm text-muted-foreground">
                    {t(`search.welcome.${id}.description`)}
                  </p>
                </div>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" className="gap-2" onClick={() => close(onBrowse)}>
              <LayoutGrid className="h-4 w-4" />
              {t("search.welcome.browse")}
            </Button>
            <Button className="gap-2 text-secondary" onClick={() => close(onForYou)}>
              <Sparkles className="h-4 w-4" />
              {t("search.welcome.start")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
