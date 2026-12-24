/** Sits at the end of a list that loads more as it scrolls into view. */
export default function LoadingDots({ ref }) {
  return (
    <div ref={ref} className="flex justify-center gap-2 py-8" aria-hidden="true">
      <div className="h-2 w-2 animate-bounce rounded-full bg-primary [animation-delay:-0.3s]" />
      <div className="h-2 w-2 animate-bounce rounded-full bg-primary [animation-delay:-0.15s]" />
      <div className="h-2 w-2 animate-bounce rounded-full bg-primary" />
    </div>
  );
}
