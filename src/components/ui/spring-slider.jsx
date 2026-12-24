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
import { useSettings } from "@/context/SettingsContext";
import { cn } from "@/lib/utils";

// Stiff enough to stay under the pointer, loose enough to settle with a bounce
const FOLLOW = { stiffness: 650, damping: 32, mass: 0.7 };
const POP = { type: "spring", stiffness: 500, damping: 22 };
// What a change sets off can be heavy enough to drop frames, so it waits until
// the handle is let go and has settled
const SETTLE_DELAY = 350;
const KEYS = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 };

const clamp = value => Math.min(100, Math.max(0, value));

/**
 * A slider that is pleasant to drag: the handle springs after the pointer, and
 * `onChange` is only told once it has settled.
 * @param {number} value 0 to 100
 * @param {string} title
 * @param {(percent: number) => string} describe the text for a position
 * @param {React.ElementType} icon turns with the handle, by `turn` degrees
 * @param {number} stops evenly spaced positions to snap to when let go
 */
export function SpringSlider({
  value,
  onChange,
  title,
  describe,
  icon: Icon,
  turn = [-90, 90],
  stops = 0,
  className,
}) {
  const { settings } = useSettings();
  const reducedMotion = useReducedMotion();
  const animate =
    settings?.smoothTransitions !== false && !settings?.reduceEffects && !reducedMotion;

  const [percent, setPercent] = useState(value);
  const [held, setHeld] = useState(false);
  const timer = useRef(null);
  const latest = useRef(null);
  latest.current = { percent, value, onChange };

  const position = useSpring(value, FOLLOW);
  const speed = useVelocity(position);
  const left = useTransform(position, at => `${clamp(at)}%`);
  const rotate = useTransform(position, [0, 100], turn);
  // The handle stretches along the track the faster it moves
  const scaleX = useTransform(speed, [-900, 0, 900], [1.35, 1, 1.35]);
  const scaleY = useTransform(speed, [-900, 0, 900], [0.8, 1, 0.8]);

  useEffect(() => setPercent(value), [value]);
  useEffect(() => {
    if (animate) position.set(percent);
    else position.jump(percent);
  }, [animate, percent, position]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const gap = stops > 1 ? 100 / (stops - 1) : 0;
  const saveSoon = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const now = latest.current;
      if (now.percent !== now.value) now.onChange(now.percent);
    }, SETTLE_DELAY);
  };
  const letGo = () => {
    setHeld(false);
    if (gap) setPercent(current => Math.round(current / gap) * gap);
    saveSoon();
  };

  const text = describe(percent);

  return (
    <div className={cn("w-full space-y-1", className)}>
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="flex items-center gap-1.5 font-medium text-foreground">
          <motion.span style={{ rotate }} className="text-primary">
            <Icon className="h-3.5 w-3.5" />
          </motion.span>
          {title}
        </span>
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={text}
            initial={animate ? { opacity: 0, y: 6 } : false}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: animate ? -6 : 0 }}
            transition={{ duration: animate ? 0.18 : 0 }}
            className="whitespace-nowrap text-muted-foreground"
          >
            {text}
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
          const direction = KEYS[event.key];
          if (!direction) return;
          // Single percents are for dragging; keys take useful steps
          event.preventDefault();
          setPercent(current => clamp(current + direction * (gap || 5)));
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
            {Array.from({ length: stops }, (_, index) => (
              <span
                key={index}
                style={{ left: `${index * gap}%` }}
                className={cn(
                  "absolute top-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full transition-colors",
                  index * gap <= percent ? "bg-background/70" : "bg-primary/50"
                )}
              />
            ))}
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
          aria-valuetext={text}
          className="block h-5 w-5 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        />
      </SliderPrimitive.Root>
    </div>
  );
}
