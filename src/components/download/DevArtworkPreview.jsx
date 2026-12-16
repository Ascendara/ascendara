import { useState } from "react";
import { Loader } from "lucide-react";
import { Button } from "@/components/ui/button";

const SOURCE_LABELS = {
  curated: "Curated",
  index: "Local index",
  steamgrid: "SteamGridDB",
};

function ArtworkSlot({ label, url, detail, className }) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-medium text-foreground">{label}</span>
        {detail && <span className="truncate text-muted-foreground">{detail}</span>}
      </div>
      {url ? (
        <img
          src={url}
          alt={label}
          className={`w-full rounded-md bg-black/20 object-contain ${className}`}
        />
      ) : (
        <div
          className={`flex w-full items-center justify-center rounded-md border border-dashed border-border text-xs text-muted-foreground ${className}`}
        >
          None
        </div>
      )}
    </div>
  );
}

/** Development only: the header, grid, hero and logo an install of this game saves. */
export default function DevArtworkPreview({
  gameName,
  gameID,
  imgID,
  browserAssetGameId,
}) {
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setPreview(
        await window.electron.previewInstallArtwork(
          gameName,
          gameID,
          imgID,
          browserAssetGameId
        )
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="space-y-4 rounded-xl bg-card p-5 shadow">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">(DEV) Install artwork</span>
        <Button variant="outline" size="sm" onClick={load} disabled={loading}>
          {loading ? (
            <Loader className="h-4 w-4 animate-spin" />
          ) : preview ? (
            "Reload"
          ) : (
            "Preview"
          )}
        </Button>
      </div>
      {error && <p className="text-xs text-red-500">{error}</p>}
      {preview && (
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">
            SteamGridDB game: {preview.gameId ?? "not found"}
          </p>
          <ArtworkSlot
            label="Header"
            url={preview.header?.url}
            detail={SOURCE_LABELS[preview.header?.source]}
            className="aspect-[460/215]"
          />
          <div className="grid grid-cols-[2fr_3fr] gap-3">
            <ArtworkSlot label="Grid" url={preview.grid} className="aspect-[2/3]" />
            <ArtworkSlot label="Logo" url={preview.logo} className="aspect-[2/3] p-2" />
          </div>
          <ArtworkSlot label="Hero" url={preview.hero} className="aspect-[96/31]" />
        </div>
      )}
    </section>
  );
}
