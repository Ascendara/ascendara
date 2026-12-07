import { useEffect, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { useSettings } from "@/context/SettingsContext";
import gameService from "@/services/games/gameService";
import { gameSource } from "@/lib/combinedSources";
import { fetchSteamPublicBuild, steamBuildStatus } from "@/lib/steamBuild";
import { Database, GitCompare, Globe, Loader } from "lucide-react";

const knownVersion = version => {
  const text = version == null ? "" : String(version).trim();
  return text && text !== "-1" ? text : null;
};

function Row({ label, children }) {
  return (
    <div>
      <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </h3>
      <div className="mt-1.5 text-sm text-foreground">{children}</div>
    </div>
  );
}

/**
 * The installed version, what each enabled source advertises, and Steam's
 * current build, side by side. Read only: nothing here downloads or changes
 * the install, and the update badge keeps its own rules.
 */
export default function CompareVersionsPanel({ game }) {
  const { t } = useLanguage();
  const { settings } = useSettings();
  const [listings, setListings] = useState(null);
  const [steamBuild, setSteamBuild] = useState({ loading: false, build: null });

  const name = game?.game || game?.name;
  const installed = knownVersion(game?.version);

  useEffect(() => {
    let cancelled = false;
    setListings(null);
    if (!name) return;
    gameService
      .findListings(name)
      .then(entries => !cancelled && setListings(entries))
      .catch(() => !cancelled && setListings([]));
    return () => {
      cancelled = true;
    };
  }, [name]);

  const official = listings?.find(entry => !entry.customSource);
  const steamAppId =
    String(game?.steamAppId || official?.steamAppId || "").trim() || null;

  useEffect(() => {
    let cancelled = false;
    if (!steamAppId) {
      setSteamBuild({ loading: false, build: null });
      return;
    }
    setSteamBuild({ loading: true, build: null });
    fetchSteamPublicBuild(steamAppId).then(build => {
      if (!cancelled) setSteamBuild({ loading: false, build });
    });
    return () => {
      cancelled = true;
    };
  }, [steamAppId]);

  // The catalog's cached build stands in while the live lookup is unavailable
  const latestBuild =
    steamBuild.build ||
    (official && String(official.steamAppId) === steamAppId
      ? official.latestBuildId
      : null);

  const sourceName = entry => {
    const source = gameSource(entry, settings);
    if (source?.official || (!source && !entry.customSource))
      return t("gameCard.official");
    if (source?.name) return source.name;
    return typeof entry.customSource === "string" && entry.customSource.trim()
      ? entry.customSource.trim()
      : t("download.otherSources.unnamed");
  };

  return (
    <section className="space-y-4 rounded-xl bg-card p-5 shadow">
      <div>
        <div className="flex items-center gap-2">
          <GitCompare className="h-4 w-4 text-primary" />
          <h2 className="mb-0 text-sm font-medium">{t("gameScreen.compareVersions.title")}</h2>
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {t("gameScreen.compareVersions.description")}
        </p>
      </div>

      <Row label={t("gameScreen.compareVersions.installed")}>
        {installed ? (
          <span className="font-mono tabular-nums">{installed}</span>
        ) : (
          <span className="text-muted-foreground">
            {t("gameScreen.compareVersions.unknown")}
          </span>
        )}
      </Row>

      <Row label={t("gameScreen.compareVersions.fromSources")}>
        {listings === null ? (
          <Loader className="h-4 w-4 animate-spin text-muted-foreground" />
        ) : listings.length === 0 ? (
          <span className="text-muted-foreground">
            {t("gameScreen.compareVersions.noListings")}
          </span>
        ) : (
          <ul className="space-y-2">
            {listings.map((entry, index) => {
              const version = knownVersion(entry.version);
              // Steam build IDs compare only against the same app's public build
              const sameApp = !!steamAppId && String(entry.steamAppId) === steamAppId;
              const buildStatus = sameApp
                ? steamBuildStatus({
                    sourceBuildId: entry.sourceBuildId,
                    latestBuildId: latestBuild,
                  })
                : null;
              return (
                <li
                  key={`${entry.gameID || ""}-${entry.customSource || ""}-${index}`}
                  className="rounded-lg border border-border p-2.5"
                >
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    {entry.customSource ? (
                      <Globe className="h-3 w-3 shrink-0" />
                    ) : (
                      <Database className="h-3 w-3 shrink-0" />
                    )}
                    <span className="truncate">{sourceName(entry)}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                    {version ? (
                      <span className="font-mono text-sm tabular-nums">{version}</span>
                    ) : (
                      <span className="text-sm text-muted-foreground">
                        {t("gameScreen.compareVersions.unconfirmed")}
                      </span>
                    )}
                    {version && installed && version === installed && (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                        {t("gameScreen.compareVersions.sameAsInstalled")}
                      </span>
                    )}
                  </div>
                  {entry.sourceBuildId && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t("gameScreen.compareVersions.steamBuild", {
                        build: entry.sourceBuildId,
                      })}
                      {buildStatus === "latest" &&
                        ` · ${t("gameScreen.compareVersions.buildCurrent")}`}
                      {buildStatus === "behind" &&
                        ` · ${t("gameScreen.compareVersions.buildBehind")}`}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Row>

      <Row label={t("gameScreen.compareVersions.official")}>
        {!steamAppId ? (
          <span className="text-muted-foreground">
            {t("gameScreen.compareVersions.noSteamAppId")}
          </span>
        ) : steamBuild.loading && !latestBuild ? (
          <Loader className="h-4 w-4 animate-spin text-muted-foreground" />
        ) : latestBuild ? (
          <div>
            <span className="font-mono tabular-nums">
              {t("gameScreen.compareVersions.steamBuild", { build: latestBuild })}
            </span>
            <p className="text-xs text-muted-foreground">
              {t("gameScreen.compareVersions.steamPublicBranch", { id: steamAppId })}
            </p>
          </div>
        ) : (
          <span className="text-muted-foreground">
            {t("gameScreen.compareVersions.steamBuildUnavailable")}
          </span>
        )}
      </Row>

      <p className="text-xs text-muted-foreground">
        {t("gameScreen.compareVersions.disclaimer")}
      </p>
    </section>
  );
}
