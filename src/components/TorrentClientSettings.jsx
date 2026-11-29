import { useEffect, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CheckCircle2, Eye, EyeOff, Loader2, XCircle } from "lucide-react";
import TorrentInterfaceSelector from "@/components/TorrentInterfaceSelector";

const CLIENTS = ["builtin", "qbittorrent"];

// Text settings saved when the field loses focus
const FIELDS = [
  "torrentHost",
  "torrentPort",
  "torrentUsername",
  "torrentPassword",
  "torrentRemotePath",
  "torrentLocalPath",
];

/** Which client downloads torrents: the built-in one or the user's qBittorrent. */
export default function TorrentClientSettings({ settings, onSettingChange }) {
  const { t } = useLanguage();
  const read = () =>
    Object.fromEntries(FIELDS.map(key => [key, String(settings[key] ?? "")]));
  const [draft, setDraft] = useState(read);
  const [showPassword, setShowPassword] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(
    () => {
      setDraft(read());
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    FIELDS.map(key => settings[key])
  );

  const client = settings.torrentClient === "qbittorrent" ? "qbittorrent" : "builtin";

  const save = async () => {
    for (const key of FIELDS) {
      let value = String(draft[key] || "").trim();
      if (key === "torrentPort") value = parseInt(value, 10) || 8080;
      if (value !== settings[key]) await onSettingChange(key, value);
    }
  };

  const field = key => ({
    value: draft[key],
    onChange: e => {
      setDraft(prev => ({ ...prev, [key]: e.target.value }));
      setResult(null);
    },
    onBlur: save,
  });

  const runTest = async () => {
    setTesting(true);
    setResult(null);
    try {
      await save();
      setResult(await window.electron.qbittorrent.test());
    } catch {
      setResult({ error: "badResponse" });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        <Label>{t("settings.torrentClient.title")}</Label>
        <div className="flex gap-2">
          {CLIENTS.map(id => (
            <Button
              key={id}
              type="button"
              variant={id === client ? "default" : "outline"}
              className={id === client ? "text-secondary" : ""}
              onClick={() => {
                setResult(null);
                onSettingChange("torrentClient", id);
              }}
            >
              {t(`settings.torrentClient.${id}`)}
            </Button>
          ))}
        </div>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {t(`settings.torrentClient.${client}Description`)}
        </p>
      </div>

      {client === "builtin" ? (
        <TorrentInterfaceSelector settings={settings} onSettingChange={onSettingChange} />
      ) : (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
            <div className="space-y-1.5">
              <Label htmlFor="qbit-host">{t("settings.torrentClient.host")}</Label>
              <Input
                id="qbit-host"
                placeholder="localhost"
                spellCheck={false}
                {...field("torrentHost")}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="qbit-port">{t("settings.torrentClient.port")}</Label>
              <Input
                id="qbit-port"
                inputMode="numeric"
                placeholder="8080"
                {...field("torrentPort")}
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="qbit-user">{t("settings.torrentClient.username")}</Label>
              <Input
                id="qbit-user"
                spellCheck={false}
                autoComplete="off"
                {...field("torrentUsername")}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="qbit-password">{t("settings.torrentClient.password")}</Label>
              <div className="flex gap-2">
                <Input
                  id="qbit-password"
                  type={showPassword ? "text" : "password"}
                  spellCheck={false}
                  autoComplete="off"
                  {...field("torrentPassword")}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => setShowPassword(v => !v)}
                  aria-label={t(
                    showPassword ? "settings.torznab.hideKey" : "settings.torznab.showKey"
                  )}
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </Button>
              </div>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            {t("settings.torrentClient.webUiHint")}
          </p>

          <div className="space-y-1.5">
            <Label>{t("settings.torrentClient.pathMapping")}</Label>
            <div className="grid gap-2 sm:grid-cols-2">
              <Input
                aria-label={t("settings.torrentClient.remotePath")}
                placeholder={t("settings.torrentClient.remotePath")}
                spellCheck={false}
                {...field("torrentRemotePath")}
              />
              <Input
                aria-label={t("settings.torrentClient.localPath")}
                placeholder={t("settings.torrentClient.localPath")}
                spellCheck={false}
                {...field("torrentLocalPath")}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              {t("settings.torrentClient.pathMappingHint")}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="outline"
              disabled={testing}
              onClick={runTest}
              className="text-primary"
            >
              {testing && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {t("settings.torznab.test")}
            </Button>
            {result && !result.error && (
              <span className="flex items-center gap-1.5 text-sm text-green-500">
                <CheckCircle2 className="h-4 w-4" />
                {t("settings.torrentClient.connected", { version: result.version || "" })}
              </span>
            )}
            {result?.error && (
              <span className="text-destructive flex items-center gap-1.5 text-sm">
                <XCircle className="h-4 w-4" />
                {t(`settings.torrentClient.errors.${result.error}`)}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
