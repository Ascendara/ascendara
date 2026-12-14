import { useEffect, useRef, useState } from "react";
import { Cpu, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { saveReviewSpecs } from "@/services/firebase/firebaseService";
import {
  REVIEW_SPEC_FIELDS,
  REVIEW_SPEC_MAX_LENGTH,
  announceReviewSpecs,
  hasAnyReviewSpec,
  readLocalReviewSpecs,
  tidyReviewSpecs,
} from "@/lib/reviewSpecs";

// Asks a member who has reviewed games whether to show their PC specs on their
// reviews (mode "ask"), or lets them correct or stop sharing them from their
// Profile (mode "edit"). The specs are prefilled from this PC and editable in
// both. onSaved gets { consented, specs } once the server has the answer.
const ReviewSpecsDialog = ({ open, mode = "ask", current, onOpenChange, onSaved }) => {
  const { t } = useTranslation();
  const [specs, setSpecs] = useState(() => tidyReviewSpecs(current));
  const [detecting, setDetecting] = useState(false);
  // What this PC reports, sent along so moderators can see what was changed
  const [detected, setDetected] = useState(null);
  const [saving, setSaving] = useState(null);
  const [error, setError] = useState(null);
  const detectRun = useRef(0);
  const asking = mode === "ask";
  const sharing = !!current && hasAnyReviewSpec(current);

  // fill puts the result in the fields; otherwise it's only read quietly
  const detect = async (fill = true) => {
    const run = ++detectRun.current;
    if (fill) setDetecting(true);
    const result = await readLocalReviewSpecs().catch(() => null);
    if (run !== detectRun.current) return;
    if (result) {
      setDetected(result);
      if (fill) setSpecs(result);
    }
    setDetecting(false);
  };

  // Drops a read still in flight, so it can't fill in a closed dialog
  const cancelDetect = () => {
    detectRun.current++;
    setDetecting(false);
  };

  // Start from the shared specs when editing them, otherwise from this PC
  useEffect(() => {
    if (!open) return;
    setError(null);
    if (sharing) {
      setSpecs(tidyReviewSpecs(current));
      detect(false);
    } else {
      detect();
    }
    return cancelDetect;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const answer = async consent => {
    const tidy = tidyReviewSpecs(specs);
    if (consent && !hasAnyReviewSpec(tidy)) {
      setError(t("profile.reviewSpecs.emptyError"));
      return;
    }
    setSaving(consent ? "share" : "stop");
    setError(null);
    const result = await saveReviewSpecs(
      consent,
      consent ? tidy : undefined,
      consent && detected ? tidyReviewSpecs(detected) : undefined
    );
    setSaving(null);
    if (result.error) {
      // Saying no shouldn't trap anyone in the dialog; it asks again next time
      if (asking && !consent) {
        onOpenChange(false);
        return;
      }
      setError(
        t(
          result.code === "inappropriate_language"
            ? "profile.reviewSpecs.inappropriate"
            : "profile.reviewSpecs.error"
        )
      );
      return;
    }
    if (!asking) {
      toast.success(
        t(consent ? "profile.reviewSpecs.saved" : "profile.reviewSpecs.stopped")
      );
    }
    announceReviewSpecs(result);
    onSaved?.(result);
    onOpenChange(false);
  };

  const busy = detecting || !!saving;

  return (
    <AlertDialog open={open} onOpenChange={value => !saving && onOpenChange(value)}>
      <AlertDialogContent className="border-border sm:max-w-lg">
        <AlertDialogHeader>
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Cpu className="h-5 w-5" />
            </div>
            <AlertDialogTitle className="mb-0 text-2xl font-bold leading-tight text-foreground">
              {t(
                asking ? "profile.reviewSpecs.askTitle" : "profile.reviewSpecs.editTitle"
              )}
            </AlertDialogTitle>
          </div>
          <AlertDialogDescription asChild>
            <div className="space-y-3">
              <p className="text-foreground">
                {t(
                  asking
                    ? "profile.reviewSpecs.askDescription"
                    : "profile.reviewSpecs.editDescription"
                )}
              </p>
              {asking && (
                <p className="rounded-md bg-muted/50 p-3 text-sm text-muted-foreground">
                  {t("profile.reviewSpecs.privacy")}
                </p>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              {detecting
                ? t("profile.reviewSpecs.detecting")
                : asking
                  ? t("profile.reviewSpecs.checkPrompt")
                  : null}
            </p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 shrink-0 gap-1.5 text-xs"
              onClick={() => detect()}
              disabled={busy}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${detecting ? "animate-spin" : ""}`} />
              {t("profile.reviewSpecs.detectAgain")}
            </Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {REVIEW_SPEC_FIELDS.map(field => (
              <div key={field} className="space-y-1.5">
                <Label htmlFor={`review-spec-${field}`}>{t(`profile.${field}`)}</Label>
                <Input
                  id={`review-spec-${field}`}
                  value={specs[field] || ""}
                  maxLength={REVIEW_SPEC_MAX_LENGTH}
                  placeholder={t("profile.reviewSpecs.notDetected")}
                  disabled={busy}
                  onChange={event => {
                    const value = event.target.value;
                    setSpecs(previous => ({ ...previous, [field]: value }));
                  }}
                />
              </div>
            ))}
          </div>
          {error && (
            <p role="alert" className="text-sm text-red-500">
              {error}
            </p>
          )}
        </div>

        <AlertDialogFooter className="gap-3 sm:justify-end">
          {asking ? (
            <Button
              variant="outline"
              className="text-foreground"
              disabled={!!saving}
              onClick={() => answer(false)}
            >
              {saving === "stop" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {t("profile.reviewSpecs.decline")}
            </Button>
          ) : (
            <>
              {sharing && (
                <Button
                  variant="ghost"
                  className="text-muted-foreground sm:mr-auto"
                  disabled={!!saving}
                  onClick={() => answer(false)}
                >
                  {saving === "stop" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {t("profile.reviewSpecs.stopSharing")}
                </Button>
              )}
              <Button
                variant="outline"
                className="text-foreground"
                disabled={!!saving}
                onClick={() => onOpenChange(false)}
              >
                {t("profile.reviewSpecs.cancel")}
              </Button>
            </>
          )}
          <Button className="text-secondary" disabled={busy} onClick={() => answer(true)}>
            {saving === "share" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t(asking ? "profile.reviewSpecs.accept" : "profile.reviewSpecs.save")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

export default ReviewSpecsDialog;
