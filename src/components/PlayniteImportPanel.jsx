import { AlertTriangle, CircleCheck, Clock, Gamepad2, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

const cardClass = "rounded-xl border border-border/60 bg-card/40 p-4";

// What can be moved over from Playnite, or what was, for the state in
// usePlayniteImport. The buttons that start the import belong to the parent.
export default function PlayniteImportPanel({ playnite }) {
  const { t } = useTranslation();
  const { data, checking, counts, choices, toggle, importing, result, detect } = playnite;

  if (data?.running) {
    return (
      <div className={`${cardClass} flex items-start gap-3 text-left`}>
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
        <div className="min-w-0 flex-1 space-y-3">
          <p className="text-sm">{t("playniteImport.running")}</p>
          <Button variant="outline" size="sm" onClick={detect} disabled={checking}>
            <RefreshCw className={`mr-2 h-4 w-4 ${checking ? "animate-spin" : ""}`} />
            {t("playniteImport.checkAgain")}
          </Button>
        </div>
      </div>
    );
  }

  if (result) {
    return (
      <div className={`${cardClass} space-y-2 text-left text-sm`}>
        {result.games && (
          <div className="flex items-start gap-2">
            <CircleCheck className="mt-0.5 h-4 w-4 shrink-0 text-green-500" />
            <p>
              {t("playniteImport.gamesResult", {
                imported: result.games.imported,
                skipped: result.games.skipped,
              })}
            </p>
          </div>
        )}
        {result.playtime && !result.playtime.failed && (
          <div className="flex items-start gap-2">
            <CircleCheck className="mt-0.5 h-4 w-4 shrink-0 text-green-500" />
            <p>
              {t("playniteImport.playtimeResult", {
                count: result.playtime.updated,
                skipped: result.playtime.skipped,
              })}
            </p>
          </div>
        )}
        {(result.failed || result.games?.failed > 0) && (
          <div className="flex items-start gap-2 text-amber-700 dark:text-amber-400">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>{t("playniteImport.partialFailure")}</p>
          </div>
        )}
      </div>
    );
  }

  const options = [
    {
      id: "games",
      icon: Gamepad2,
      title: t("playniteImport.gamesTitle", { count: counts.games }),
      description: data?.notLaunchable
        ? t("playniteImport.gamesDescNotLaunchable", { count: data.notLaunchable })
        : t("playniteImport.gamesDesc"),
    },
    {
      id: "playtime",
      icon: Clock,
      title: t("playniteImport.playtimeTitle", { count: counts.playtime }),
      description: t("playniteImport.playtimeDesc"),
    },
  ].filter(option => counts[option.id] > 0);

  return (
    <div className="space-y-3">
      {options.map(({ id, icon: Icon, title, description }) => (
        <div
          key={id}
          className={`${cardClass} flex cursor-pointer items-center gap-3 text-left`}
          onClick={() => !importing && toggle(id)}
        >
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Icon className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{title}</p>
            <p className="text-sm text-muted-foreground">{description}</p>
          </div>
          <Switch
            checked={choices[id]}
            disabled={importing}
            aria-label={title}
            onClick={event => event.stopPropagation()}
            onCheckedChange={checked => toggle(id, checked)}
          />
        </div>
      ))}
    </div>
  );
}
