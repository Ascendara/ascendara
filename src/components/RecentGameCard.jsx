import { useState, useEffect } from "react";
import { Card, CardContent } from "./ui/card";
import { cn, imageDataUrlFromBase64, sanitizeText } from "@/lib/utils";
import { Play } from "lucide-react";
import { Button } from "./ui/button";
import { AspectRatio } from "./ui/aspect-ratio";
import { Skeleton } from "./ui/skeleton";
import { useGameRunning } from "@/hooks/useGameRunning";
import { useImageLoader } from "@/hooks/useImageLoader";

const RecentGameCard = ({ game, onPlay }) => {
  const [isHovered, setIsHovered] = useState(false);
  const isRunning = useGameRunning(game.game || game.name);
  const [imageData, setImageData] = useState(null);
  const [loading, setLoading] = useState(true);
  const gameName = game.game || game.name;
  const sanitizedGameName = sanitizeText(gameName);
  const { cachedImage: fallbackImage, loading: fallbackLoading } = useImageLoader(
    game.imgID,
    {
      quality: "high",
      priority: "normal",
      enabled: (!game.isCustom && !!game.imgID) || (!game.imgID && !!gameName),
      fallbackGameName: game.imgID ? null : gameName,
      fallbackSlot: "card",
    }
  );
  const displayImage = imageData || fallbackImage;

  // Load game image via IPC (no localStorage caching - data URLs blow out
  // the per-origin localStorage quota; IPC reads from disk are fast)
  useEffect(() => {
    let isMounted = true;
    const gameId = gameName;

    const loadGameImage = async () => {
      try {
        const imageBase64 = await window.electron.getGameImage(gameId, "grid");
        if (imageBase64 && isMounted) {
          setImageData(imageDataUrlFromBase64(imageBase64));
        }
      } catch (error) {
        console.error("Error loading game image:", error);
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };

    // Listen for game cover update events
    const handleCoverUpdate = event => {
      const { gameName, dataUrl } = event.detail;
      if (gameName === gameId && dataUrl && isMounted) {
        console.log(`[RecentGameCard] Received cover update for ${gameName}`);
        setImageData(dataUrl);
      }
    };

    // Add event listener for cover updates
    window.addEventListener("game-cover-updated", handleCoverUpdate);

    // The cover/assets may not be downloaded to disk yet when this card first
    // mounts (e.g. right after launching the game from Big Picture mode, where
    // asset downloads happen in the background). Reload once they finish.
    const unsubscribeAssetsUpdated = window.electron.onGameAssetsUpdated(
      ({ game: updatedGame, success }) => {
        if (updatedGame === gameId && success && isMounted) {
          loadGameImage();
        }
      }
    );

    // Initial load
    loadGameImage();

    return () => {
      isMounted = false;
      // Clean up event listener
      window.removeEventListener("game-cover-updated", handleCoverUpdate);
      unsubscribeAssetsUpdated();
    };
  }, [gameName]);

  const handlePlay = e => {
    e.stopPropagation();
    onPlay(game);
  };

  const getTimeSinceLastPlayed = () => {
    const lastPlayed = new Date(game.lastPlayed);
    const now = new Date();
    const diffInHours = Math.floor((now - lastPlayed) / (1000 * 60 * 60));

    if (diffInHours < 1) {
      return "Just now";
    } else if (diffInHours < 24) {
      return `${diffInHours}h ago`;
    } else {
      const diffInDays = Math.floor(diffInHours / 24);
      if (diffInDays === 1) {
        return "Yesterday";
      } else {
        return `${diffInDays}d ago`;
      }
    }
  };

  return (
    <Card
      className={cn(
        "group relative overflow-hidden transition-all duration-300",
        "press cursor-pointer border-none hover:shadow-lg",
        isRunning && "ring-2 ring-primary"
      )}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      <CardContent className="p-0">
        <AspectRatio ratio={16 / 9}>
          <div className="relative h-full w-full">
            {(loading || fallbackLoading) && !displayImage && (
              <Skeleton className="absolute inset-0 h-full w-full" />
            )}
            {displayImage && (
              <img
                src={displayImage}
                alt={sanitizedGameName}
                className={cn(
                  "h-full w-full object-cover transition-transform duration-300",
                  isHovered && "scale-110"
                )}
              />
            )}
            <div
              className={cn(
                "absolute inset-0 bg-gradient-to-t from-black/80 via-black/50 to-transparent",
                "transition-opacity duration-300",
                isHovered ? "opacity-100" : "opacity-80"
              )}
            >
              <div className="absolute bottom-0 left-0 right-0 p-4">
                <div className="flex items-center justify-between">
                  <div className="space-y-1">
                    <h3
                      className={cn(
                        "line-clamp-1 text-lg font-semibold text-white",
                        "transition-transform duration-300",
                        isHovered ? "translate-x-2" : "translate-x-0"
                      )}
                    >
                      {sanitizedGameName}
                    </h3>
                    <p
                      className={cn(
                        "text-sm text-white/80",
                        "transition-transform duration-300",
                        isHovered ? "translate-x-2" : "translate-x-0"
                      )}
                    >
                      {getTimeSinceLastPlayed()}
                    </p>
                  </div>
                  <Button
                    size="icon"
                    variant="ghost"
                    className={cn(
                      "text-white hover:bg-white/20 hover:text-primary",
                      "transition-transform duration-300",
                      isHovered ? "translate-x-0 opacity-100" : "translate-x-4 opacity-0"
                    )}
                    onClick={handlePlay}
                  >
                    <Play className="h-5 w-5" />
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </AspectRatio>
      </CardContent>
    </Card>
  );
};

export default RecentGameCard;
