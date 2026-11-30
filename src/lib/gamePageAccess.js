import { toast } from "sonner";

export function blockGamePageNavigation(settings, t) {
  if (!settings?.disableGameDownloadPages && !settings?.compatMode) return false;

  toast.info(
    settings.compatMode
      ? t("settings.gamePagesDisabledInCompactMode", {
          defaultValue: "Game download pages are disabled in Compact Mode.",
        })
      : t("settings.gamePagesDisabledNotice", {
          defaultValue: "Game download pages are disabled in Options.",
        })
  );
  return true;
}
