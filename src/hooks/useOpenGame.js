import { useCallback, useRef, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { useSettings } from "@/context/SettingsContext";
import useStableNavigate from "@/hooks/useStableNavigate";
import { blockGamePageNavigation } from "@/lib/gamePageAccess";
import gamePagePreparer from "@/services/games/gamePagePreparer";

/**
 * Opens a game's download page once its artwork and details are ready.
 * @returns {[(game: object) => Promise<void>, string|null]} opener and the title
 * being opened
 */
export default function useOpenGame() {
  const navigate = useStableNavigate();
  const { settings } = useSettings();
  const { t } = useLanguage();
  const [opening, setOpening] = useState(null);
  const busy = useRef(false);

  const open = useCallback(
    async game => {
      if (busy.current || blockGamePageNavigation(settings, t)) return;
      busy.current = true;
      setOpening(game.game);
      try {
        await gamePagePreparer.prepare(game);
      } catch (error) {
        console.error("Error preparing game page:", error);
      } finally {
        busy.current = false;
        setOpening(null);
      }
      navigate("/download", {
        state: { gameData: { ...game, download_links: game.download_links || {} } },
      });
    },
    [navigate, settings, t]
  );
  return [open, opening];
}
