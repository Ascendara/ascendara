import { memo, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { PageNavigationContext, availablePageFocusIds, pageFocusIds } from "./PageHeader";
import { Database, Gamepad2, Globe } from "lucide-react";
import { useImageLoader } from "@/hooks/useImageLoader";
import { useLanguage } from "@/context/LanguageContext";
import { useSettings } from "@/context/SettingsContext";
import { gamePagesDisabled } from "@/lib/gamePageAccess";
import { gameSource } from "@/lib/combinedSources";
import { gameImageCache } from "@/lib/gameImageCache";
import { moveFocus, gameName } from "./surfaceNavigation";
import { scrollSurfaceFocus, cancelSurfaceScroll } from "./controllerNavigation";
import { CrossfadeImage } from "./CrossfadeImage";

const surfaceVisibilityCallbacks = new WeakMap();
let sharedSurfaceObserver = null;

function getSharedSurfaceObserver() {
  if (typeof IntersectionObserver === "undefined") return null;
  if (!sharedSurfaceObserver) {
    sharedSurfaceObserver = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const callback = surfaceVisibilityCallbacks.get(entry.target);
          sharedSurfaceObserver.unobserve(entry.target);
          surfaceVisibilityCallbacks.delete(entry.target);
          callback?.();
        }
      },
      { rootMargin: "300px" }
    );
  }
  return sharedSurfaceObserver;
}

function observeSurfaceVisibility(element, onVisible) {
  if (!element) return () => {};
  const observer = getSharedSurfaceObserver();
  if (!observer) {
    onVisible();
    return () => {};
  }
  surfaceVisibilityCallbacks.set(element, onVisible);
  observer.observe(element);
  return () => {
    surfaceVisibilityCallbacks.delete(element);
    observer.unobserve(element);
  };
}

export function useSurface(
  navigation,
  rows,
  onBack,
  active = true,
  initialFocus = null,
) {
  const pageNavigation = useContext(PageNavigationContext);
  const { settings } = useSettings();
  if (pageNavigation && initialFocus !== "hero")
    rows = [availablePageFocusIds(gamePagesDisabled(settings)), ...rows];
  const firstSurfaceFocus = rows
    .flat()
    .find((id) => id && !pageFocusIds.includes(id));
  const defaultFocus =
    (pageNavigation?.pageFocusRequest?.current ? `page-${pageNavigation.view}` : initialFocus) ??
    firstSurfaceFocus ??
    (pageNavigation ? `page-${pageNavigation.view}` : null);
  const [selected, setSelected] = useState(defaultFocus);
  const root = useRef(null);
  useLayoutEffect(() => {
    const element = root.current;
    return () => cancelSurfaceScroll(element);
  }, []);
  const ids = rows.flat();
  const focusProps = useRef(new Map());
  const current = ids.includes(selected)
    ? selected
    : ids.includes(defaultFocus) ? defaultFocus : ids[0];
  useLayoutEffect(() => {
    if (!active) return;
    if (pageNavigation?.pageFocusRequest) pageNavigation.pageFocusRequest.current = false;
    const element = Array.from(
      root.current?.querySelectorAll("[data-focus-id]") || [],
    ).find((item) => item.dataset.focusId === current);
    element?.focus({ preventScroll: true });
    scrollSurfaceFocus(root.current, element);
  }, [current, active, pageNavigation?.pageFocusRequest]);
  useLayoutEffect(() => {
    if (!active) return;
    navigation.current = (action) => {
      if (["UP", "DOWN", "LEFT", "RIGHT"].includes(action)) {
        setSelected(previous => moveFocus(rows, ids.includes(previous) ? previous : current, action));
      } else if (action === "CONFIRM") {
        Array.from(root.current?.querySelectorAll("[data-focus-id]") || [])
          .find((item) => item.dataset.focusId === current)
          ?.click();
      } else if (action === "BACK") onBack?.();
    };
    return () => {
      navigation.current = null;
    };
  }, [navigation, rows, ids, current, onBack, active]);
  useLayoutEffect(() => {
    const valid = new Set(ids);
    for (const id of focusProps.current.keys()) {
      if (!valid.has(id)) focusProps.current.delete(id);
    }
  });
  const focus = id => {
    const tabIndex = current === id ? 0 : -1;
    const selected = active && current === id;
    const cached = focusProps.current.get(id);
    if (cached && cached.tabIndex === tabIndex && cached["data-selected"] === selected) return cached;
    const props = {
      "data-focus-id": id, tabIndex,
      onFocus: cached?.onFocus || (() => setSelected(id)),
      "data-selected": selected,
    };
    focusProps.current.set(id, props);
    return props;
  };
  return { root, focus, current, selectFocus: setSelected };
}

export function SurfaceButton({
  children,
  className = "",
  variant = "secondary",
  ...props
}) {
  return (
    <button
      type="button"
      {...props}
      className={`bp-action bp-action--${variant} ${className}`}
    >
      {children}
    </button>
  );
}

export const SurfaceGame = memo(function SurfaceGame({
  game,
  onClick,
  onOpen,
  focus,
  subtitle,
  artworkOnly = false,
  landscapeArtwork = null,
  showSource = false,
}) {
  const { t } = useLanguage();
  const { settings } = useSettings();
  const source = showSource ? gameSource(game, settings) : null;
  const name = gameName(game);
  const [image, setImage] = useState(
    () =>
      (!game.platform && name ? gameImageCache.get(name) : null) ||
      game.cover ||
      game.image ||
      null
  );
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState(null);
  const { cachedImage } = useImageLoader(game.imgID, {
    enabled: visible && !!game.imgID && !image,
    quality: "high",
    priority: "normal",
  });
  const ref = useRef(null);
  useEffect(() => {
    let live = true;
    const initialCached = !game.platform && name ? gameImageCache.get(name) || null : null;
    setImage(initialCached || game.cover || game.image || null);
    const stopObserving = observeSurfaceVisibility(ref.current, () => {
      if (!live) return;
      setVisible(true);
      if (game.platform || !name) return;
      const cached = gameImageCache.get(name);
      if (cached) {
        setImage(cached);
        return;
      }
      window.electron
        ?.getGameImage(name, "grid")
        .then(data => {
          if (!data) return;
          const dataUrl = `data:image/jpeg;base64,${data}`;
          gameImageCache.set(name, dataUrl);
          if (live) setImage(dataUrl);
        })
        .catch(() => {});
    });
    return () => {
      live = false;
      stopObserving();
    };
  }, [name, game.cover, game.image, game.imgID, game.platform]);
  const artwork = image || cachedImage;
  return (
    <button
      ref={ref}
      {...focus}
      onClick={onOpen ? () => onOpen(game) : onClick}
      aria-label={name}
      className={`bp-game${artworkOnly ? " bp-game--artwork" : ""}`}
      data-missing-art={!artwork || artwork === failed}
    >
      <div className="bp-cover">
        {artwork && artwork !== failed ? (
          <img
            src={artwork}
            alt=""
            loading="lazy"
            onError={() => setFailed(artwork)}
          />
        ) : (
          <Gamepad2 aria-hidden="true" />
        )}
        {artworkOnly && (
          <CrossfadeImage src={landscapeArtwork} className="bp-cover-landscape" />
        )}
        {source && (
          <span
            className="bp-cover-source"
            title={
              source.official
                ? t("gameCard.officialTooltip")
                : t("gameCard.sourceTooltip", { source: source.name })
            }
          >
            {source.official ? <Database aria-hidden="true" /> : <Globe aria-hidden="true" />}
            <span>{source.official ? t("gameCard.official") : source.name}</span>
          </span>
        )}
      </div>
      <strong>{name}</strong>
      {subtitle && <span>{subtitle}</span>}
    </button>
  );
});
