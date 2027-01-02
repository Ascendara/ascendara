import { formatSessionTime, useSessionElapsedMs } from "@/hooks/useGameSession";

/**
 * Isolated 1 Hz session timer leaf so parent screens (GameScreen, Big Picture)
 * do not re-render every second while a game is running.
 */
export function SessionElapsedTime({
  startedAt,
  active = true,
  hideWhenZero = false,
  className,
  render,
}) {
  const elapsedMs = useSessionElapsedMs(startedAt, active);
  if (hideWhenZero && elapsedMs <= 0) return null;
  const formatted = formatSessionTime(elapsedMs);
  if (render) return render(formatted, elapsedMs);
  return <span className={className}>{formatted}</span>;
}
