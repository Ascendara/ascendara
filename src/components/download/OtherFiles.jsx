import { useLanguage } from "@/context/LanguageContext";
import { getProviderDisplayName } from "@/config/providers";
import InstallGuide from "@/components/download/InstallGuide";
import { fileHosts, installGuide, isAddOn } from "@/lib/otherFiles";
import { ArrowLeft, Check, ExternalLink, Files } from "lucide-react";

const chipClass =
  "rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground";

function FileDetails({ file, active }) {
  const { t } = useLanguage();
  const name =
    file.name ||
    (isAddOn(file)
      ? t(`download.otherFiles.kinds.${file.kind}`)
      : file.version || t("download.otherFiles.unnamed"));
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="min-w-0 truncate font-medium" title={name}>
        {name}
      </span>
      {file.version && file.version !== name && (
        <span className="truncate text-xs text-muted-foreground">{file.version}</span>
      )}
      <span className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
        {active && <Check className="h-3 w-3 text-primary" />}
        {file.size}
      </span>
    </div>
  );
}

/** Other downloads from the game's page, next to the main one. */
export default function OtherFiles({ files, selected, onSelect, onOpenLink, disabled }) {
  const { t } = useLanguage();
  if (!files.length) return null;

  return (
    <section className="rounded-xl bg-card p-5 shadow">
      <div className="flex items-center gap-2">
        <Files className="h-4 w-4 text-primary" />
        <h2 className="text-sm font-medium">{t("download.otherFiles.title")}</h2>
      </div>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {t("download.otherFiles.description")}
      </p>
      <ul className="mt-3 space-y-2">
        {files.map((file, index) => {
          const active = file === selected;
          const hosts = fileHosts(file);
          if (isAddOn(file)) {
            return (
              <li key={index} className="rounded-lg border border-border p-3">
                <FileDetails file={file} />
                <div className="mt-2 flex flex-wrap gap-1">
                  {hosts.map(({ host, link }) => (
                    <button
                      key={host}
                      type="button"
                      onClick={() => onOpenLink(link)}
                      className={`${chipClass} inline-flex items-center gap-1 transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
                    >
                      {getProviderDisplayName(host)}
                      <ExternalLink className="h-3 w-3" />
                    </button>
                  ))}
                </div>
                {/* Add-ons are never the picked download, so their guide opens from here */}
                <InstallGuide lines={installGuide(file)} />
              </li>
            );
          }
          return (
            <li key={index}>
              <button
                type="button"
                disabled={disabled || active}
                aria-pressed={active}
                onClick={() => onSelect(file)}
                className={`w-full rounded-lg border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${active ? "border-primary/40 bg-primary/10" : "border-border hover:bg-muted/50"}`}
              >
                <FileDetails file={file} active={active} />
                <div className="mt-2 flex flex-wrap gap-1">
                  {hosts.map(({ host }) => (
                    <span key={host} className={chipClass}>
                      {getProviderDisplayName(host)}
                    </span>
                  ))}
                </div>
              </button>
            </li>
          );
        })}
      </ul>
      {selected && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onSelect(null)}
          className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline disabled:opacity-50"
        >
          <ArrowLeft className="h-3 w-3" />
          {t("download.otherFiles.backToMain")}
        </button>
      )}
    </section>
  );
}
