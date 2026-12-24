import { useEffect, useRef, useState } from "react";

function batchSize() {
  const width = window.innerWidth;
  if (width >= 1400) return 20;
  if (width >= 1024) return 16;
  if (width >= 768) return 12;
  return 8;
}

/**
 * Shows a long list a batch at a time as its end scrolls into view.
 * @param {Array} items
 * @param {unknown} resetKey starts over from the first batch when it changes
 * @returns {{ shown: Array, hasMore: boolean, endRef: Function }}
 */
export default function useIncrementalList(items, resetKey, active = true) {
  const [count, setCount] = useState(batchSize);
  const [end, setEnd] = useState(null);
  const lastKey = useRef(resetKey);

  useEffect(() => {
    if (lastKey.current === resetKey) return;
    lastKey.current = resetKey;
    setCount(batchSize());
  }, [resetKey]);

  const hasMore = count < items.length;
  // `count` is a dependency so a screen taller than one batch keeps filling:
  // a new observer reports the end again if it is still in view
  useEffect(() => {
    if (!active || !hasMore || !end) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setCount(current => current + batchSize());
      },
      { rootMargin: "600px" }
    );
    observer.observe(end);
    return () => observer.disconnect();
  }, [active, hasMore, end, count]);

  return { shown: items.slice(0, count), hasMore, endRef: setEnd };
}
