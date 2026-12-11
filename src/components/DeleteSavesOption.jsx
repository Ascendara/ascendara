import { Checkbox } from "@/components/ui/checkbox";
import { useLanguage } from "@/context/LanguageContext";

// Windows games keep their saves in the Proton prefix on Linux and the Highball
// bottle on macOS, which deleting the game only wipes when this is checked
export default function DeleteSavesOption({ checked, onCheckedChange, disabled }) {
  const { t } = useLanguage();
  const platform = window.electron.getPlatform();
  if (platform !== "linux" && platform !== "darwin") return null;

  return (
    <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/60 p-3">
      <Checkbox
        className="mt-0.5"
        checked={checked}
        disabled={disabled}
        onCheckedChange={value => onCheckedChange(value === true)}
      />
      <span className="space-y-0.5">
        <span className="block text-sm font-medium text-foreground">
          {t("library.deleteSaves")}
        </span>
        <span className="block text-xs text-muted-foreground">
          {t("library.deleteSavesDescription")}
        </span>
      </span>
    </label>
  );
}
