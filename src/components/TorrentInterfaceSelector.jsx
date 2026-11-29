import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { RefreshCw } from "lucide-react";

const ANY = "__any__";

/**
 * Network adapter the built-in torrent client is bound to, so torrent traffic
 * only goes through a VPN and stops instead of leaking when the VPN drops.
 */
export default function TorrentInterfaceSelector({ settings, onSettingChange }) {
  const { t } = useLanguage();
  const [interfaces, setInterfaces] = useState([]);
  const [loading, setLoading] = useState(false);
  const selected = settings.torrentBindInterface || "";

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setInterfaces((await window.electron.getNetworkInterfaces?.()) || []);
    } catch (error) {
      console.error("Could not list network interfaces:", error);
      setInterfaces([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Adapters that are down (a disconnected VPN) are not listed by the OS, but
  // the saved choice still has to show up.
  const missing = selected && !interfaces.some(nic => nic.name === selected);

  return (
    <div
      id="torrent-bind-interface"
      className="flex flex-col items-start gap-3 xl:flex-row xl:items-center xl:justify-between"
    >
      <div className="space-y-0.5">
        <Label>{t("settings.torrentBindInterface.title")}</Label>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {t("settings.torrentBindInterface.description")}
        </p>
        {missing && (
          <p className="text-sm text-amber-500">
            {t("settings.torrentBindInterface.notConnected", { name: selected })}
          </p>
        )}
      </div>
      <div className="flex w-full items-center gap-2 xl:w-auto">
        <Select
          value={selected || ANY}
          onValueChange={value =>
            onSettingChange("torrentBindInterface", value === ANY ? "" : value)
          }
        >
          <SelectTrigger className="w-full bg-background xl:w-[260px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>{t("settings.torrentBindInterface.any")}</SelectItem>
            {missing && (
              <SelectItem value={selected}>
                {t("settings.torrentBindInterface.disconnectedOption", {
                  name: selected,
                })}
              </SelectItem>
            )}
            {interfaces.map(nic => (
              <SelectItem key={nic.name} value={nic.name}>
                {nic.addresses.length
                  ? `${nic.name} (${nic.addresses.join(", ")})`
                  : nic.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          variant="outline"
          size="icon"
          onClick={refresh}
          disabled={loading}
          title={t("settings.torrentBindInterface.refresh")}
        >
          <RefreshCw size={16} className={loading ? "animate-spin" : ""} />
        </Button>
      </div>
    </div>
  );
}
