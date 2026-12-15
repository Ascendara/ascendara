import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, Loader2, Lock, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/context/AuthContext";
import { useAppIcon } from "@/hooks/useAppIcon";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  buildReplay,
  libraryValueProgress,
  libraryValueSlide,
  loadAscendMembership,
  startLibraryValue,
} from "@/services/replay/replayService";

const STEPS = ["library", "achievements", "playtime", "genres", "covers", "finishing"];
// Each step stays on screen at least this long, so the analysis reads as steps
const STEP_MIN_MS = 520;
const VALUE_PROGRESS_MS = 700;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Invites the user to their year's replay, analyses their data on this PC,
 * then opens the replay window. onClose gets "done", "snoozed" or nothing.
 */
const ReplayDialog = ({ year, onClose }) => {
  const { t, i18n } = useTranslation();
  const { user, userData } = useAuth();
  const icon = useAppIcon();
  const [phase, setPhase] = useState("invite");
  const [doneSteps, setDoneSteps] = useState(0);
  const cancelled = useRef(false);

  // Both start as soon as the invite shows, so they're usually done by the
  // time the replay opens
  const membership = useRef(null);
  useEffect(() => {
    startLibraryValue();
  }, []);
  useEffect(() => {
    membership.current = loadAscendMembership(user, userData);
  }, [user, userData]);

  useEffect(() => {
    cancelled.current = false;
    return () => {
      cancelled.current = true;
    };
  }, []);

  const analyse = async () => {
    setPhase("analysing");
    setDoneSteps(0);
    let shown = 0;
    let reached = 0;
    let lastShown = Date.now();
    // Steps tick over in order, at a readable pace, as the analysis reaches them
    const pacer = setInterval(() => {
      if (shown < reached && Date.now() - lastShown >= STEP_MIN_MS) {
        shown++;
        lastShown = Date.now();
        setDoneSteps(shown);
      }
    }, 60);
    try {
      const name =
        user?.displayName ||
        (await window.electron.getLocalCrackUsername?.().catch(() => "")) ||
        "";
      const payload = await buildReplay({
        t,
        locale: i18n.language || "en",
        name: String(name).trim(),
        year,
        membership: await membership.current,
        onStep: id => (reached = Math.max(reached, STEPS.indexOf(id))),
      });
      reached = STEPS.length;
      while (shown < STEPS.length && !cancelled.current) await wait(80);
      clearInterval(pacer);
      if (cancelled.current) return;
      if (!payload) {
        setPhase("empty");
        return;
      }
      await wait(450);
      await window.electron.replay.open(payload);
      if (payload.libraryValue?.pending) sendLibraryValue();
      onClose("done");
    } catch (error) {
      clearInterval(pacer);
      console.error("[Replay] Analysis failed:", error);
      if (!cancelled.current) setPhase("error");
    }
  };

  // The value is still being priced: keep the window's counter moving and hand
  // it the result. Runs on after this dialog closes.
  const sendLibraryValue = () => {
    const locale = i18n.language || "en";
    const ticker = setInterval(() => {
      const progress = libraryValueProgress();
      if (progress) window.electron.replay.update({ libraryValueProgress: progress });
    }, VALUE_PROGRESS_MS);
    startLibraryValue().then(result => {
      clearInterval(ticker);
      window.electron.replay.update({
        libraryValue: libraryValueSlide(result, t, locale),
      });
    });
  };

  const busy = phase === "analysing";

  return (
    <Dialog
      open
      onOpenChange={open =>
        !open && !busy && onClose(phase === "invite" ? "snoozed" : undefined)
      }
    >
      <DialogContent
        showCloseButton={!busy}
        className="max-w-md gap-0 overflow-hidden border-0 p-0"
        onPointerDownOutside={event => busy && event.preventDefault()}
        onEscapeKeyDown={event => busy && event.preventDefault()}
      >
        <div className="relative h-44 overflow-hidden bg-[#0a0616]">
          <motion.div
            className="absolute -left-16 -top-24 h-64 w-64 rounded-full bg-[#7c5cff] opacity-60 blur-3xl"
            animate={{ x: [0, 40, 0], y: [0, 20, 0] }}
            transition={{ duration: 9, repeat: Infinity, ease: "easeInOut" }}
          />
          <motion.div
            className="absolute -bottom-28 -right-10 h-64 w-64 rounded-full bg-[#ff6ec7] opacity-50 blur-3xl"
            animate={{ x: [0, -40, 0], y: [0, -16, 0] }}
            transition={{ duration: 11, repeat: Infinity, ease: "easeInOut" }}
          />
          <div className="relative flex h-full flex-col items-center justify-center text-white">
            <motion.div
              className="relative"
              animate={busy ? { scale: [1, 1.08, 1] } : { y: [0, -4, 0] }}
              transition={{
                duration: busy ? 1.2 : 4,
                repeat: Infinity,
                ease: "easeInOut",
              }}
            >
              <img
                src={icon}
                alt=""
                className="h-14 w-14 rounded-full shadow-[0_0_40px_rgba(124,92,255,0.7)]"
              />
              <Sparkles className="absolute -right-3 -top-2 h-5 w-5 text-[#ffd56b]" />
            </motion.div>
            <div className="mt-3 text-[11px] font-bold tracking-[0.5em] text-white/70">
              ASCENDARA
            </div>
            <div className="text-4xl font-black tracking-tight">
              {t("replay.page.replay")}{" "}
              <span
                className="text-transparent"
                style={{ WebkitTextStroke: "1.5px rgba(255,255,255,0.85)" }}
              >
                {year}
              </span>
            </div>
          </div>
        </div>

        <div className="p-6">
          <AnimatePresence mode="wait">
            {phase === "invite" && (
              <motion.div
                key="invite"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
              >
                <DialogTitle className="text-xl font-bold">
                  {t("replay.dialog.title", { year })}
                </DialogTitle>
                <DialogDescription className="mt-2 text-sm leading-relaxed text-muted-foreground">
                  {t("replay.dialog.description")}
                </DialogDescription>
                <div className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
                  <Lock className="h-3.5 w-3.5 shrink-0" />
                  {t("replay.dialog.privacy")}
                </div>
                <div className="mt-6 flex justify-end gap-2">
                  <Button variant="ghost" onClick={() => onClose("snoozed")}>
                    {t("replay.dialog.later")}
                  </Button>
                  <Button onClick={analyse} className="gap-2 text-secondary">
                    <Sparkles className="h-4 w-4" />
                    {t("replay.dialog.analyse")}
                  </Button>
                </div>
              </motion.div>
            )}

            {phase === "analysing" && (
              <motion.div
                key="analysing"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
              >
                <DialogTitle className="text-lg font-bold">
                  {t("replay.dialog.analysingTitle")}
                </DialogTitle>
                <DialogDescription className="sr-only">
                  {t("replay.dialog.analysingTitle")}
                </DialogDescription>
                <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-muted">
                  <motion.div
                    className="h-full rounded-full bg-gradient-to-r from-[#7c5cff] to-[#ff6ec7]"
                    animate={{ width: `${(doneSteps / STEPS.length) * 100}%` }}
                    transition={{ duration: 0.45, ease: "easeOut" }}
                  />
                </div>
                <ul className="mt-4 space-y-2.5">
                  {STEPS.map((id, i) => {
                    const done = i < doneSteps;
                    const active = i === doneSteps;
                    return (
                      <motion.li
                        key={id}
                        className="flex items-center gap-3 text-sm"
                        initial={{ opacity: 0, x: -8 }}
                        animate={{ opacity: done || active ? 1 : 0.4, x: 0 }}
                        transition={{ delay: i * 0.05 }}
                      >
                        <span className="flex h-5 w-5 items-center justify-center">
                          {done ? (
                            <motion.span
                              initial={{ scale: 0 }}
                              animate={{ scale: 1 }}
                              className="flex h-5 w-5 items-center justify-center rounded-full bg-primary text-secondary"
                            >
                              <Check className="h-3 w-3" strokeWidth={3} />
                            </motion.span>
                          ) : active ? (
                            <Loader2 className="h-4 w-4 animate-spin text-primary" />
                          ) : (
                            <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/50" />
                          )}
                        </span>
                        <span
                          className={done ? "text-foreground" : "text-muted-foreground"}
                        >
                          {t(`replay.dialog.steps.${id}`)}
                        </span>
                      </motion.li>
                    );
                  })}
                </ul>
              </motion.div>
            )}

            {(phase === "empty" || phase === "error") && (
              <motion.div
                key={phase}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
              >
                <DialogTitle className="text-lg font-bold">
                  {t(`replay.dialog.${phase}Title`)}
                </DialogTitle>
                <DialogDescription className="mt-2 text-sm text-muted-foreground">
                  {t(`replay.dialog.${phase}Description`, { year })}
                </DialogDescription>
                <div className="mt-6 flex justify-end gap-2">
                  {phase === "error" && (
                    <Button variant="ghost" onClick={analyse}>
                      {t("replay.dialog.retry")}
                    </Button>
                  )}
                  <Button
                    className="text-secondary"
                    onClick={() => onClose(phase === "empty" ? "done" : undefined)}
                  >
                    {t("replay.dialog.close")}
                  </Button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default ReplayDialog;
