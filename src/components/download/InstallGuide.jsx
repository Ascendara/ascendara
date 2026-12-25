import { useState } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useLanguage } from "@/context/LanguageContext";
import { BookOpen, ChevronRight } from "lucide-react";

/** Opens the install steps posted with a download. Renders nothing without any. */
export default function InstallGuide({ lines }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  if (!lines.length) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-3 rounded-xl bg-card p-4 text-left shadow transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <BookOpen className="h-4 w-4 shrink-0 text-primary" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">
            {t("download.installGuide.title")}
          </span>
          <span className="block text-xs text-muted-foreground">
            {t("download.installGuide.description")}
          </span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
      </button>

      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent className="sm:max-w-[560px]">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("download.installGuide.title")}</AlertDialogTitle>
            <AlertDialogDescription className="text-muted-foreground">
              {t("download.installGuide.source")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="max-h-[55vh] select-text space-y-2 overflow-y-auto rounded-lg bg-muted/40 p-4 text-sm leading-relaxed text-foreground">
            {lines.map((line, index) => (
              <p key={index} className="break-words">
                {line}
              </p>
            ))}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel className="text-primary">
              {t("common.close")}
            </AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
