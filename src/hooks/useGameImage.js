import { useState, useEffect } from "react";
import { useImageLoader } from "./useImageLoader";
import { headerImageCache, clearGameImageCaches } from "@/lib/gameImageCache";

const pendingGameImages = new Map();

function fetchLocalGameImage(gameName) {
  const cached = headerImageCache.get(gameName);
  if (cached) return Promise.resolve(cached);

  if (pendingGameImages.has(gameName)) {
    return pendingGameImages.get(gameName);
  }

  const request = Promise.resolve()
    .then(() => window.electron?.getGameImage?.(gameName))
    .then(imageBase64 => {
      if (!imageBase64) return null;
      const dataUrl = `data:image/jpeg;base64,${imageBase64}`;
      headerImageCache.set(gameName, dataUrl);
      return dataUrl;
    })
    .catch(error => {
      console.warn("Could not load installed game image:", error);
      return null;
    })
    .finally(() => {
      if (pendingGameImages.get(gameName) === request) {
        pendingGameImages.delete(gameName);
      }
    });

  pendingGameImages.set(gameName, request);
  return request;
}

export function useGameImage(game, options = {}) {
  const { priority = "normal", quality = "high" } = options;

  const gameName = game?.game || game?.name || null;
  const isCustom = Boolean(game?.isCustom);
  const cachedLocal =
    !isCustom && gameName ? headerImageCache.get(gameName) || null : null;

  const [localState, setLocalState] = useState(() => ({
    gameName,
    imageData: cachedLocal,
    loading: Boolean(game && !isCustom && gameName && !cachedLocal),
  }));

  const localImage =
    localState.gameName === gameName ? localState.imageData : cachedLocal;
  const localLoading =
    localState.gameName === gameName
      ? localState.loading
      : Boolean(game && !isCustom && gameName && !cachedLocal);

  // Use the imgID-based loader as fallback for non-installed games
  const { cachedImage: apiImage, loading: apiLoading } = useImageLoader(game?.imgID, {
    quality,
    priority,
    enabled: !!game?.imgID && !isCustom && !localImage,
  });

  useEffect(() => {
    let isMounted = true;

    const loadLocalImage = async ({ forceReload = false } = {}) => {
      if (!gameName || isCustom) {
        if (isMounted) {
          setLocalState({ gameName, imageData: null, loading: false });
        }
        return;
      }

      if (!forceReload) {
        const cached = headerImageCache.get(gameName);
        if (cached) {
          if (isMounted) {
            setLocalState({ gameName, imageData: cached, loading: false });
          }
          return;
        }
      }

      if (isMounted) {
        setLocalState(prev =>
          prev.gameName === gameName && prev.loading
            ? prev
            : { gameName, imageData: null, loading: true }
        );
      }

      const dataUrl = await fetchLocalGameImage(gameName);
      if (isMounted) {
        setLocalState({ gameName, imageData: dataUrl, loading: false });
      }
    };

    void loadLocalImage();

    // Listen for game cover update events
    const handleCoverUpdate = event => {
      const { gameName: updatedGame, dataUrl } = event.detail || {};
      if (updatedGame === gameName && dataUrl && isMounted) {
        console.log(`Received cover update for ${updatedGame}`);
        setLocalState({ gameName, imageData: dataUrl, loading: false });
      }
    };

    // Listen for game assets update events (when grid/logo/hero are changed)
    const handleAssetsUpdate = event => {
      const { gameName: updatedGame } = event.detail || {};
      if (updatedGame === gameName && isMounted) {
        console.log(`Assets updated for ${updatedGame}, reloading`);
        clearGameImageCaches(updatedGame);
        pendingGameImages.delete(updatedGame);
        void loadLocalImage({ forceReload: true });
      }
    };

    window.addEventListener("game-cover-updated", handleCoverUpdate);
    window.addEventListener("game-assets-updated", handleAssetsUpdate);

    return () => {
      isMounted = false;
      window.removeEventListener("game-cover-updated", handleCoverUpdate);
      window.removeEventListener("game-assets-updated", handleAssetsUpdate);
    };
  }, [gameName, isCustom]);

  if (!game) {
    return { imageData: null, loading: false };
  }

  const imageData = localImage || apiImage || game.cover || game.image || null;

  return {
    imageData,
    loading: !imageData && (localLoading || apiLoading),
  };
}
