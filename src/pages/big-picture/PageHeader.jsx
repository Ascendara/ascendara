import { createContext, useContext } from "react";
import {
  Home,
  Library,
  Compass,
  Download,
  Gamepad2,
  UserRound,
  Settings,
  Search,
  Cloud,
} from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { useSettings } from "@/context/SettingsContext";
import { gamePagesDisabled } from "@/lib/gamePageAccess";

export const PageNavigationContext = createContext(null);
export const pageLinks = [
  ["carousel", "Home", Home],
  ["library", "Library", Library],
  ["store", "Browse", Compass],
  ["downloads", "Downloads", Download],
  ["retro", "Retro", Gamepad2],
  ["cloud", "Cloud", Cloud],
];
export const pageFocusIds = [
  ...pageLinks.map(([id]) => `page-${id}`),
  "page-search",
  "page-profile",
  "page-preferences",
];

// Browse, Downloads and game search go away while game pages are disabled. Home
// stays, since it is where Big Picture opens and the way to the library.
export const restrictedViews = new Set(["store", "downloads", "details"]);
const restrictedFocusIds = new Set(["page-store", "page-downloads", "page-search"]);
export const availablePageLinks = restricted =>
  restricted ? pageLinks.filter(([id]) => !restrictedViews.has(id)) : pageLinks;
export const availablePageFocusIds = restricted =>
  restricted ? pageFocusIds.filter(id => !restrictedFocusIds.has(id)) : pageFocusIds;

export function PageNavigation({ focus = () => ({}), fallback }) {
  const context = useContext(PageNavigationContext);
  const navigation = context || fallback;
  const { user, userData } = useAuth();
  const { settings } = useSettings();
  const restricted = gamePagesDisabled(settings);
  if (!navigation || navigation.hideChrome) return null;
  return (
    <nav className="bp-navigation" aria-label="Big Picture pages">
      <div className="bp-navigation-tabs">
        {availablePageLinks(restricted).map(([id, label, Icon]) => (
          <button
            type="button"
            key={id}
            {...focus(`page-${id}`)}
            className="bp-action"
            aria-current={navigation.view === id ? "page" : undefined}
            onClick={() => navigation.changeView(id)}
          >
            <Icon aria-hidden="true" />
            <span>{label}</span>
            {id === "downloads" && navigation.downloadCount > 0 && (
              <span className="bp-count">{navigation.downloadCount}</span>
            )}
          </button>
        ))}
      </div>
      <div className="bp-navigation-tools">
        {!restricted && (
          <button
            type="button"
            {...focus("page-search")}
            className="bp-action"
            aria-label="Search games"
            onClick={navigation.search}
          >
            <Search />
          </button>
        )}
        <button
          type="button"
          {...focus("page-profile")}
          className="bp-action"
          aria-label="Profile"
          aria-current={navigation.view === "profile" ? "page" : undefined}
          onClick={() => navigation.changeView("profile")}
        >
          <UserRound />
          <span>{userData?.username || user?.displayName || "Profile"}</span>
        </button>
        <button
          type="button"
          {...focus("page-preferences")}
          className="bp-action"
          aria-label="Settings"
          aria-current={navigation.view === "preferences" ? "page" : undefined}
          onClick={() => navigation.changeView("preferences")}
        >
          <Settings />
        </button>
      </div>
    </nav>
  );
}

export function PageFooter({ fallback }) {
  const context = useContext(PageNavigationContext);
  const navigation = context || fallback;
  const { settings } = useSettings();
  const buttons = navigation?.buttons;
  if (!buttons || navigation.hideChrome) return null;
  return (
    <footer className="bp-home-footer">
      <span>
        <kbd>{buttons.previousPage}</kbd><kbd>{buttons.nextPage}</kbd>Switch page
      </span>
      <span>
        <kbd>{buttons.confirm}</kbd>Select
      </span>
      <span>
        <kbd>{buttons.cancel}</kbd>Back
      </span>
      {!gamePagesDisabled(settings) && (
        <span>
          <kbd>{buttons.space}</kbd>Search
        </span>
      )}
      <span>
        <kbd>{buttons.menu}</kbd>Menu
      </span>
    </footer>
  );
}
