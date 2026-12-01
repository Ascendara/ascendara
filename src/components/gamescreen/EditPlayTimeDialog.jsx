import { useEffect, useState } from "react";
import { Loader } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useLanguage } from "@/context/LanguageContext";
import { displayPlayTime, isPlayTimeEdited } from "@/lib/playTime";

const tracked = game => Math.max(0, Number(game?.playTime) || 0);

const formatTracked = seconds =>
  `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;

/**
 * Sets the playtime this PC shows for a game. The difference from the tracked
 * time is saved as a local adjustment, so Ascend and the leaderboard only ever
 * see the time Ascendara actually tracked.
 */
export default function EditPlayTimeDialog({ open, onOpenChange, game, onSave }) {
  const { t } = useLanguage();
  const [hours, setHours] = useState("");
  const [minutes, setMinutes] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const shown = displayPlayTime(game) || 0;
    setHours(String(Math.floor(shown / 3600)));
    setMinutes(String(Math.floor((shown % 3600) / 60)));
  }, [open, game]);

  const save = async adjustment => {
    setSaving(true);
    try {
      await onSave(adjustment);
      toast.success(t("library.playTimeEdit.saved"));
      onOpenChange(false);
    } catch (error) {
      console.error("Failed to save playtime:", error);
      toast.error(t("library.playTimeEdit.error"));
    } finally {
      setSaving(false);
    }
  };

  const handleSave = () => {
    const total =
      Math.max(0, Math.floor(Number(hours) || 0)) * 3600 +
      Math.max(0, Math.floor(Number(minutes) || 0)) * 60;
    save(total - tracked(game));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="border-border bg-background text-foreground sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("library.playTimeEdit.title")}</DialogTitle>
          <DialogDescription className="leading-relaxed">
            {t("library.playTimeEdit.description")}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="flex gap-3">
            <div className="flex-1 space-y-1.5">
              <Label htmlFor="playtime-hours">{t("library.playTimeEdit.hours")}</Label>
              <Input
                id="playtime-hours"
                type="number"
                min={0}
                value={hours}
                onChange={e => setHours(e.target.value)}
                onKeyDown={e => e.key === "Enter" && !saving && handleSave()}
              />
            </div>
            <div className="flex-1 space-y-1.5">
              <Label htmlFor="playtime-minutes">
                {t("library.playTimeEdit.minutes")}
              </Label>
              <Input
                id="playtime-minutes"
                type="number"
                min={0}
                max={59}
                value={minutes}
                onChange={e => setMinutes(e.target.value)}
                onKeyDown={e => e.key === "Enter" && !saving && handleSave()}
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            {t("library.playTimeEdit.tracked", { time: formatTracked(tracked(game)) })}
          </p>
        </div>

        <DialogFooter className="gap-2 sm:justify-between sm:space-x-0">
          <Button
            variant="outline"
            className="text-primary"
            disabled={saving || !isPlayTimeEdited(game)}
            onClick={() => save(0)}
          >
            {t("library.playTimeEdit.reset")}
          </Button>
          <Button className="text-secondary" disabled={saving} onClick={handleSave}>
            {saving && <Loader className="mr-2 h-4 w-4 animate-spin" />}
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
