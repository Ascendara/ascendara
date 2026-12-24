import { Compass } from "lucide-react";
import { SpringSlider } from "@/components/ui/spring-slider";
import { useLanguage } from "@/context/LanguageContext";

const zoneOf = percent => (percent <= 20 ? "safe" : percent < 70 ? "mixed" : "wild");

/** How far picks may stray from someone's taste, from 0 to 1. */
export default function AdventureSlider({ value, onChange }) {
  const { t } = useLanguage();
  return (
    <SpringSlider
      className="shrink-0 sm:w-64"
      icon={Compass}
      title={t("search.forYou.adventure.title")}
      describe={percent => t(`search.forYou.adventure.${zoneOf(percent)}`)}
      value={Math.round(value * 100)}
      onChange={percent => onChange(percent / 100)}
    />
  );
}
