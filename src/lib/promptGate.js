// Keeps the app's self-opening prompts (startup dialogs, the controller
// prompt, the trial reminder, page tour offers...) from stacking on top of
// each other. A prompt that is showing, or the startup queue while it still
// has dialogs to show, holds the gate; every other prompt waits until nobody
// else holds it. Waiting never holds, so two prompts can't block each other.
//
// Dialogs the person opens themselves don't use this.

import { useEffect, useState, useSyncExternalStore } from "react";

const holders = new Set();
const listeners = new Set();

const emit = () => listeners.forEach(listener => listener());

const subscribe = listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const isBlocked = id => [...holders].some(holder => holder !== id);

const hold = id => {
  if (holders.has(id)) return;
  holders.add(id);
  emit();
};

const release = id => {
  if (holders.delete(id)) emit();
};

// Hold the gate while `active` is true, under a name unique to the caller
export const useHoldPrompts = (id, active) => {
  useEffect(() => {
    if (!active) return;
    hold(id);
    return () => release(id);
  }, [id, active]);
};

// True while anyone other than `id` holds the gate
export const usePromptsBlocked = id =>
  useSyncExternalStore(subscribe, () => isBlocked(id));

// For a single prompt: returns whether to show it. It opens once `wanted` and
// the gate is free, claiming the gate in the same step so two waiting prompts
// can't open together, then stays open until `wanted` goes false.
export const useGatedPrompt = (id, wanted) => {
  const blocked = usePromptsBlocked(id);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (!wanted) {
      setShown(false);
      release(id);
    } else if (!shown && !isBlocked(id)) {
      hold(id);
      setShown(true);
    }
  }, [id, wanted, shown, blocked]);

  useEffect(() => () => release(id), [id]);

  return wanted && shown;
};
