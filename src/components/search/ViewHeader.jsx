/** The title row both search views share: what is shown, and the view's actions. */
export default function ViewHeader({ title, subtitle, children }) {
  return (
    <div className="flex min-h-12 flex-wrap items-center justify-between gap-x-6 gap-y-3">
      <div className="min-w-0 flex-1 basis-72">
        <h2 className="mb-0 text-2xl font-bold leading-tight tracking-tight text-foreground">
          {title}
        </h2>
        <p className="mb-0 mt-1 text-sm text-muted-foreground" aria-live="polite">
          {subtitle || "\u00a0"}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}
