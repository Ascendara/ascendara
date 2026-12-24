import { cn } from "@/lib/utils";

/** A rounded toggle used for moods, genres and other quick filters. */
export default function FilterPill({
  active,
  icon: Icon,
  className,
  children,
  ...props
}) {
  return (
    <button
      type="button"
      aria-pressed={Boolean(active)}
      className={cn(
        "press-sm inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
        active
          ? "border-primary bg-primary text-secondary"
          : "border-border/60 bg-card text-muted-foreground hover:border-primary/40 hover:text-foreground",
        className
      )}
      {...props}
    >
      {Icon && <Icon className="h-3.5 w-3.5 shrink-0" />}
      {children}
    </button>
  );
}
