import { toast } from "sonner";

export function gamePagesDisabled(settings) {
  return Boolean(settings?.disableGameDownloadPages || settings?.compatMode);
}

export function blockGamePageNavigation(settings, t) {
  if (!gamePagesDisabled(settings)) return false;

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
