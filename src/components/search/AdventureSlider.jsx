import { useEffect, useRef, useState } from "react";
import * as SliderPrimitive from "@radix-ui/react-slider";
import {
  AnimatePresence,
  motion,
  useReducedMotion,
  useSpring,
  useTransform,
  useVelocity,
} from "framer-motion";
import { Compass } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import { useSettings } from "@/context/SettingsContext";
import { cn } from "@/lib/utils";

// Stiff enough to stay under the pointer, loose enough to settle with a bounce
const FOLLOW = { stiffness: 650, damping: 32, mass: 0.7 };
const POP = { type: "spring", stiffness: 500, damping: 22 };
// Re-ranking the games is heavy enough to drop frames, so it waits until the
// handle is let go and has settled
const SETTLE_DELAY = 350;
const KEY_STEPS = {
  ArrowRight: 5,
  ArrowUp: 5,
  ArrowLeft: -5,
  ArrowDown: -5,
};

const clamp = value => Math.min(100, Math.max(0, value));
const zoneOf = percent => (percent <= 20 ? "safe" : percent < 70 ? "mixed" : "wild");

/** How far picks may stray from someone's taste, from 0 to 1. */
export default function AdventureSlider({ value, onChange }) {
  const { t } = useLanguage();
  const { settings } = useSettings();
  const reducedMotion = useReducedMotion();
  const animate =
    settings?.smoothTransitions !== false && !settings?.reduceEffects && !reducedMotion;

  const saved = Math.round(value * 100);
  const [percent, setPercent] = useState(saved);
  const [held, setHeld] = useState(false);
  const timer = useRef(null);
  const latest = useRef(null);
  latest.current = { percent, saved, onChange };

  const position = useSpring(saved, FOLLOW);
  const speed = useVelocity(position);
  const left = useTransform(position, at => `${clamp(at)}%`);
  const needle = useTransform(position, [0, 100], [-90, 90]);
  // The handle stretches along the track the faster it moves
  const scaleX = useTransform(speed, [-900, 0, 900], [1.35, 1, 1.35]);
  const scaleY = useTransform(speed, [-900, 0, 900], [0.8, 1, 0.8]);

  useEffect(() => setPercent(saved), [saved]);
  useEffect(() => {
    if (animate) position.set(percent);
    else position.jump(percent);
  }, [animate, percent, position]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const saveSoon = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const now = latest.current;
      if (now.percent !== now.saved) now.onChange(now.percent / 100);
    }, SETTLE_DELAY);
  };
  const letGo = () => {
    setHeld(false);
    saveSoon();
  };

  const title = t("search.forYou.adventure.title");
  const zone = zoneOf(percent);
  const zoneText = t(`search.forYou.adventure.${zone}`);

  return (
    <div className="w-full shrink-0 space-y-1 sm:w-64">
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="flex items-center gap-1.5 font-medium text-foreground">
          <motion.span style={{ rotate: needle }} className="text-primary">
            <Compass className="h-3.5 w-3.5" />
          </motion.span>
          {title}
        </span>
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={zone}
            initial={animate ? { opacity: 0, y: 6 } : false}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: animate ? -6 : 0 }}
            transition={{ duration: animate ? 0.18 : 0 }}
            className="whitespace-nowrap text-muted-foreground"
          >
            {zoneText}
          </motion.span>
        </AnimatePresence>
      </div>

      <SliderPrimitive.Root
        min={0}
        max={100}
        step={1}
        value={[percent]}
        onValueChange={([next]) => setPercent(next)}
        onValueCommit={saveSoon}
        onPointerDown={() => {
          clearTimeout(timer.current);
          setHeld(true);
        }}
        onPointerUp={letGo}
        onLostPointerCapture={letGo}
        onKeyDown={event => {
          const step = KEY_STEPS[event.key];
          if (!step) return;
          // Single percents are for dragging; keys take useful steps
          event.preventDefault();
          setPercent(current => clamp(current + step));
          saveSoon();
        }}
        className={cn(
          "group relative flex h-7 w-full touch-none select-none items-center",
          held ? "cursor-grabbing" : "cursor-grab"
        )}
      >
        <SliderPrimitive.Track className="relative h-full w-full">
          <span
            className={cn(
              "absolute inset-x-0 top-1/2 -translate-y-1/2 overflow-hidden rounded-full bg-primary/20 transition-[height] duration-200 ease-out",
              held ? "h-3" : "h-2 group-hover:h-2.5"
            )}
          >
            <span className="absolute inset-x-2.5 inset-y-0">
              <motion.span
                style={{ width: left }}
                className="absolute inset-y-0 left-0 bg-primary before:absolute before:inset-y-0 before:right-full before:w-2.5 before:bg-primary"
              />
            </span>
          </span>
          <span className="pointer-events-none absolute inset-x-2.5 inset-y-0">
            <motion.span
              style={{ left, x: "-50%", y: "-50%", scaleX, scaleY }}
              className="absolute top-1/2 block"
            >
              <motion.span
                animate={{ scale: held ? 1.25 : 1 }}
                transition={animate ? POP : { duration: 0 }}
                className={cn(
                  "block h-5 w-5 rounded-full border-2 border-primary bg-background shadow-md transition-shadow duration-200",
                  held
                    ? "ring-8 ring-primary/20"
                    : "ring-0 ring-primary/15 group-hover:ring-4"
                )}
              />
            </motion.span>
          </span>
        </SliderPrimitive.Track>
        {/* Carries focus and the accessible value; the handle above is drawn */}
        <SliderPrimitive.Thumb
          aria-label={title}
          aria-valuetext={zoneText}
          className="block h-5 w-5 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        />
      </SliderPrimitive.Root>
    </div>
  );
}
