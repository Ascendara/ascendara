import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { useLanguage } from "@/context/LanguageContext";
import { useSettings } from "@/context/SettingsContext";
import { sanitizeText } from "@/lib/utils";
import useDebridHosts from "@/hooks/useDebridHosts";
import { canUseForHost } from "@/services/downloads/debridService";
import { blockGamePageNavigation } from "@/lib/gamePageAccess";
import {
  manualDownloadState,
  manualLinkHost,
  suggestManualName,
} from "@/lib/manualDownload";

const AddDownloadDialog = ({ open, onOpenChange, initialName = "" }) => {
  const { t } = useLanguage();
  const { settings } = useSettings();
  const navigate = useNavigate();
  const debridHosts = useDebridHosts(settings);
  const [link, setLink] = useState("");
  const [name, setName] = useState("");
  // The name follows the link until the user types their own
  const [nameEdited, setNameEdited] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setLink("");
    setName(initialName);
    // A name passed in (e.g. the search text) is kept when a link is pasted
    setNameEdited(!!initialName);
    setError("");
  }, [open, initialName]);

  const handleLinkChange = value => {
    setLink(value);
    setError("");
    if (!nameEdited) setName(suggestManualName(value));
  };

  const handleContinue = () => {
    if (!manualLinkHost(link)) {
      setError(t("library.addDownload.invalidLink"));
      return;
    }
    const state = manualDownloadState({
      game: sanitizeText(name.trim()),
      link,
      source: t("library.addDownload.source"),
      debridHost: (host, url) =>
        canUseForHost(settings, host, url, debridHosts) ? host : null,
    });
    if (!state) {
      setError(t("library.addDownload.nameRequired"));
      return;
    }
    onOpenChange(false);
    if (blockGamePageNavigation(settings, t)) return;
    navigate("/download", { state });
  };

  const handleKeyDown = e => {
    if (e.key === "Enter") handleContinue();
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="border-border bg-background">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-foreground">
            {t("library.addDownload.title")}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-muted-foreground">
            {t("library.addDownload.description")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-3">
          <Input
            autoFocus
            className="text-foreground"
            aria-label={t("library.addDownload.linkPlaceholder")}
            placeholder={t("library.addDownload.linkPlaceholder")}
            value={link}
            onChange={e => handleLinkChange(e.target.value)}
            onKeyDown={handleKeyDown}
          />
          <Input
            className="text-foreground"
            aria-label={t("library.addDownload.namePlaceholder")}
            placeholder={t("library.addDownload.namePlaceholder")}
            value={name}
            onChange={e => {
              setName(e.target.value);
              setNameEdited(true);
              setError("");
            }}
            onKeyDown={handleKeyDown}
          />
          {error && <p className="text-destructive text-sm">{error}</p>}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel className="text-foreground">
            {t("common.cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            className="bg-primary text-secondary"
            onClick={e => {
              e.preventDefault();
              handleContinue();
            }}
          >
            {t("library.addDownload.continue")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

export default AddDownloadDialog;
