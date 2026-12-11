import { Button } from "@/components/ui/button";
import { useLanguage } from "@/context/LanguageContext";
import { cn } from "@/lib/utils";
import {
  CheckCircle2,
  ExternalLink,
  Gamepad2,
  HelpCircle,
  Info,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";

// ProtonDB's own tier colors
const TIER_STYLE = {
  platinum: "bg-[#b4c7dc]/20 text-[#7c93ab] dark:text-[#b4c7dc]",
  gold: "bg-[#cfb53b]/20 text-[#a68f1f] dark:text-[#e0c84f]",
  silver: "bg-[#a6a6a6]/20 text-[#7a7a7a] dark:text-[#c4c4c4]",
  bronze: "bg-[#cd7f32]/20 text-[#b5691f] dark:text-[#e0954b]",
  borked: "bg-red-500/15 text-red-600 dark:text-red-400",
  pending: "bg-muted text-muted-foreground",
};

const DECK_STYLE = {
  verified: { Icon: CheckCircle2, className: "text-green-500" },
  playable: { Icon: Info, className: "text-amber-500 dark:text-amber-400" },
  unsupported: { Icon: XCircle, className: "text-muted-foreground" },
};

const CONTROLLER_STYLE = {
  full: { Icon: CheckCircle2, className: "text-green-500" },
  partial: { Icon: Info, className: "text-amber-500 dark:text-amber-400" },
};

function TierBadge({ tier, t }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md px-2 py-0.5 text-xs font-bold uppercase tracking-wide",
        TIER_STYLE[tier]
      )}
    >
      {t(`download.protondb.tiers.${tier}`)}
    </span>
  );
}

export default function ProtonDbCard({ steamAppId, controllerSupport }) {
  const { t } = useLanguage();
  const [rating, setRating] = useState(null);

  useEffect(() => {
    setRating(null);
    if (!steamAppId) return;
    let active = true;
    window.electron
      .getProtonDbRating(steamAppId)
      .then(result => {
        if (active) setRating(result);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [steamAppId]);

  if (!rating && !controllerSupport) return null;
  const { protondb, deck } = rating || {};
  const deckStyle = DECK_STYLE[deck] || { Icon: HelpCircle, className: "" };
  const controllerStyle = CONTROLLER_STYLE[controllerSupport];

  return (
    <section className="rounded-xl bg-card p-5 shadow">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="flex min-w-0 items-center gap-2 text-sm font-semibold text-foreground">
          <Gamepad2 className="h-4 w-4 shrink-0 text-primary" />
          <span className="truncate">{t("download.protondb.title")}</span>
        </h2>
        <Button
          variant="ghost"
          size="sm"
          className="h-8 shrink-0 gap-1.5 rounded-lg bg-primary/10 px-3 text-xs font-medium text-primary hover:bg-primary/20 hover:text-primary"
          onClick={() =>
            window.electron.openURL(`https://www.protondb.com/app/${steamAppId}`)
          }
        >
          {t("download.protondb.viewOnProtonDb")}
          <ExternalLink className="h-3 w-3" />
        </Button>
      </div>
      <dl className="divide-y divide-border/40 text-sm">
        {protondb && (
          <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-baseline gap-x-4 py-2.5 first:pt-0 last:pb-0">
            <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {t("download.protondb.proton")}
            </dt>
            <dd className="space-y-1">
              <TierBadge tier={protondb.tier} t={t} />
              <p className="text-xs text-muted-foreground">
                {t("download.protondb.reports", {
                  number: protondb.total.toLocaleString(),
                })}
                {protondb.trendingTier && protondb.trendingTier !== protondb.tier && (
                  <>
                    {" · "}
                    {t("download.protondb.trending", {
                      tier: t(`download.protondb.tiers.${protondb.trendingTier}`),
                    })}
                  </>
                )}
              </p>
            </dd>
          </div>
        )}
        {deck && (
          <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-baseline gap-x-4 py-2.5 first:pt-0 last:pb-0">
            <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {t("download.protondb.deck")}
            </dt>
            <dd
              className={cn("flex items-center gap-1.5 font-medium", deckStyle.className)}
            >
              <deckStyle.Icon className="h-4 w-4 shrink-0" />
              {t(`download.protondb.deckStatus.${deck}`)}
            </dd>
          </div>
        )}
        {controllerSupport && (
          <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-baseline gap-x-4 py-2.5 first:pt-0 last:pb-0">
            <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {t("download.protondb.controller")}
            </dt>
            <dd
              className={cn(
                "flex items-center gap-1.5 font-medium",
                controllerStyle.className
              )}
            >
              <controllerStyle.Icon className="h-4 w-4 shrink-0" />
              {t(`download.protondb.controllerSupport.${controllerSupport}`)}
            </dd>
          </div>
        )}
      </dl>
      <p className="mt-4 flex items-start gap-1.5 border-t border-border/40 pt-3 text-xs leading-relaxed text-muted-foreground">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
        <span>{t("download.protondb.note")}</span>
      </p>
    </section>
  );
}
