import { toFolderMember } from "./libraryConflicts.js";
import { getGameDisplayName, normalizeGameName } from "./libraryGames.js";

// The change log behind Play Later and folder sync. Each saved game, folder and
// folder member is one entry stamped with when it last changed, and removals are
// kept as tombstones, so devices merge entry by entry with the newest change winning.

export const PLAY_LATER_KEY = "play-later-games";
export const FOLDERS_KEY = "library-folders";

// Given to anything that predates sync on this device, so an explicit change made
// elsewhere wins over it
export const BASELINE_TIMESTAMP = 1;
// Tombstones only need to outlive the longest time a device stays offline
const TOMBSTONE_TTL_MS = 180 * 24 * 60 * 60 * 1000;

// Descriptions and download links are left out: they're large, go stale, and are
// looked up from the game index when the game is opened
const PLAY_LATER_FIELDS = [
  "name",
  "gameID",
  "imgID",
  "version",
  "size",
  "category",
  "dlc",
  "online",
  "storyOnly",
  "packageType",
  "addedAt",
  "coverUrl",
];
const MEMBER_FIELDS = ["name", "gameID", "imgID"];

const playLaterKey = name => `later:${name}`;
const folderKey = name => `folder:${name}`;
const memberKey = (folder, name) =>
  `member:${JSON.stringify([folder, normalizeGameName(name)])}`;

const isPrivate = game =>
  Boolean(game?.privateSource) || String(game?.gameID || "").startsWith("private-");

// Firestore rejects undefined, so build the stored data field by field
const pick = (source, fields) => {
  const data = {};
  for (const field of fields) {
    const value = source?.[field];
    if (value === undefined || value === null) continue;
    if (field === "coverUrl" && !/^https?:/i.test(value)) continue;
    data[field] = value;
  }
  return data;
};

const readList = key => {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
};

// Everything on this device that syncs, by entry key
function collectLocal(playLater, folders) {
  const local = new Map();
  for (const game of playLater || []) {
    if (!game?.game || isPrivate(game)) continue;
    local.set(playLaterKey(game.game), {
      game: game.game,
      ...pick(game, PLAY_LATER_FIELDS),
    });
  }
  for (const folder of folders || []) {
    if (!folder?.game) continue;
    local.set(folderKey(folder.game), {
      folder: folder.game,
      hidden: Boolean(folder.hidden),
    });
    for (const item of folder.items || []) {
      const name = getGameDisplayName(item);
      if (!name || isPrivate(item)) continue;
      const key = memberKey(folder.game, name);
      if (local.has(key)) continue;
      local.set(key, { folder: folder.game, game: name, ...pick(item, MEMBER_FIELDS) });
    }
  }
  return local;
}

/**
 * Fold whatever changed on this device since the last look into the log.
 * @param {Object} previous - The log as last saved, by entry key
 * @param {boolean} isBaseline - True the first time this account syncs here
 */
export function reconcileLog(previous, isBaseline = false, now = Date.now()) {
  const playLater = readList(PLAY_LATER_KEY);
  const folders = readList(FOLDERS_KEY);
  const entries = {};
  let changed = isBaseline;

  // A list that is missing or unreadable was lost, not emptied. Forget what was
  // logged for it so the cloud copy fills it back in.
  for (const [key, entry] of Object.entries(previous)) {
    if (key.startsWith("later:") ? playLater : folders) entries[key] = entry;
    else changed = true;
  }

  const stamp = entry =>
    isBaseline ? BASELINE_TIMESTAMP : Math.max(now, (entry?.updatedAt || 0) + 1);
  const local = collectLocal(playLater, folders);
  for (const [key, data] of local) {
    const entry = entries[key];
    if (entry?.active && entry.data?.hidden === data.hidden) continue;
    entries[key] = { active: true, updatedAt: stamp(entry), data };
    changed = true;
  }
  for (const [key, entry] of Object.entries(entries)) {
    if (!entry.active || local.has(key)) continue;
    entries[key] = { active: false, updatedAt: stamp(entry) };
    changed = true;
  }
  return { entries, changed };
}

export const toEntryList = entries =>
  Object.keys(entries)
    .sort()
    .map(key => {
      const { active, updatedAt, data } = entries[key];
      return { key, active, updatedAt, ...(active && { data }) };
    });

// Newest change wins. Ties go to the kept side, so two devices that never synced
// end up with everything from both.
export function mergeEntryLists(cloudList, localList, now = Date.now()) {
  const merged = {};
  for (const entry of [...cloudList, ...localList]) {
    if (typeof entry?.key !== "string") continue;
    const active = Boolean(entry.active && entry.data);
    const updatedAt = Number(entry.updatedAt) || BASELINE_TIMESTAMP;
    const current = merged[entry.key];
    if (
      !current ||
      updatedAt > current.updatedAt ||
      (updatedAt === current.updatedAt && active && !current.active)
    )
      merged[entry.key] = { active, updatedAt, ...(active && { data: entry.data }) };
  }
  for (const [key, entry] of Object.entries(merged)) {
    if (!entry.active && entry.updatedAt < now - TOMBSTONE_TTL_MS) delete merged[key];
  }
  return merged;
}

// Same content whatever order Firestore returned the fields in
const stable = value =>
  JSON.stringify(value, (_, inner) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1)))
      : inner
  );

export const sameEntries = (a, b) => stable(toEntryList(a)) === stable(toEntryList(b));

const writeIfChanged = (key, current, next) => {
  if (JSON.stringify(current) === JSON.stringify(next)) return false;
  localStorage.setItem(key, JSON.stringify(next));
  return true;
};

/**
 * Make this device match a merged log. What is already here keeps its order and its
 * full records, and private-source games are left alone. Throws when storage is full,
 * so the caller never saves a log describing games that weren't written.
 */
export function applyEntries(entries) {
  const active = Object.entries(entries).filter(([, entry]) => entry.active);
  const isActive = key => Boolean(entries[key]?.active);

  const savedLater = readList(PLAY_LATER_KEY) || [];
  const later = savedLater.filter(
    game => game?.game && (isPrivate(game) || isActive(playLaterKey(game.game)))
  );
  const laterNames = new Set(later.map(game => game.game));
  const addedLater = active
    .filter(([key, { data }]) => key.startsWith("later:") && !laterNames.has(data.game))
    .map(([, { data }]) => ({ ...data }))
    .sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));

  const savedFolders = readList(FOLDERS_KEY) || [];
  const folders = savedFolders
    .filter(folder => folder?.game && isActive(folderKey(folder.game)))
    .map(folder => {
      const next = {
        ...folder,
        items: (folder.items || []).filter(
          item =>
            isPrivate(item) || isActive(memberKey(folder.game, getGameDisplayName(item)))
        ),
      };
      const { hidden } = entries[folderKey(folder.game)].data;
      if (Boolean(folder.hidden) !== Boolean(hidden)) next.hidden = Boolean(hidden);
      return next;
    });
  const byName = new Map(folders.map(folder => [folder.game, folder]));
  for (const [key, { data }] of active) {
    if (!key.startsWith("folder:") || byName.has(data.folder)) continue;
    const folder = {
      game: data.folder,
      isFolder: true,
      isCustom: true,
      items: [],
      ...(data.hidden && { hidden: true }),
    };
    folders.push(folder);
    byName.set(data.folder, folder);
  }
  const present = new Set(
    folders.flatMap(folder =>
      folder.items.map(item => memberKey(folder.game, getGameDisplayName(item)))
    )
  );
  for (const [key, { data }] of active) {
    if (!key.startsWith("member:") || present.has(key)) continue;
    // Marked missing until the library matches it to an install
    byName.get(data.folder)?.items.push(toFolderMember(data));
  }

  return {
    playLater: writeIfChanged(PLAY_LATER_KEY, savedLater, [...later, ...addedLater]),
    folders: writeIfChanged(FOLDERS_KEY, savedFolders, folders),
  };
}
