// Remembers whether someone has been introduced to the redesigned Search page
const SEEN_KEY = "ascendara:searchWelcomeSeen";

export function isSearchWelcomeSeen() {
  try {
    return localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    // Without storage it would come back on every visit
    return true;
  }
}

export function markSearchWelcomeSeen() {
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    // Nothing to remember it with
  }
}
