import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useLanguage } from "@/context/LanguageContext";

const MB = 1048576;

/**
 * VODKA's install status and setup progress, plus `run` for its actions:
 * `run(key, action, successKey)` marks `key` busy, shows a toast with the
 * outcome and refreshes the status.
 */
export default function useVodka() {
  const { t } = useLanguage();
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(null);
  const [progress, setProgress] = useState(null);

  const refresh = useCallback(async () => {
    try {
      setStatus((await window.electron?.vodkaGetStatus?.()) || null);
    } catch {
      setStatus(null);
    }
  }, []);

  useEffect(() => {
    refresh();
    return window.electron?.onVodkaSetupProgress?.(update => {
      setProgress(update?.stage === "done" ? null : update);
      if (update?.stage === "done") refresh();
    });
  }, [refresh]);

  const run = async (key, action, successKey) => {
    setBusy(key);
    try {
      const result = await action();
      if (result?.success === false) throw new Error(result.error);
      if (result?.status) setStatus(result.status);
      if (successKey) toast.success(t(successKey));
    } catch (error) {
      toast.error(t("vodka.setupFailed"), { description: error.message });
    } finally {
      setBusy(null);
      setProgress(null);
      refresh();
    }
  };

  const progressText = progress
    ? `${progress.message}${
        progress.totalBytes
          ? ` (${Math.round(progress.receivedBytes / MB)} / ${Math.round(progress.totalBytes / MB)} MB)`
          : ""
      }`
    : null;

  return { status, busy, progressText, run };
}
