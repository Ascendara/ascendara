// Playtime and achievements Steam keeps on disk for the signed-in account, so
// a Steam import brings them along without a Web API key or a sign-in.
//
//   userdata/<account>/config/localconfig.vdf  playtime (minutes) and last played
//   appcache/stats/UserGameStatsSchema_<app>.bin  the game's achievement list
//   appcache/stats/UserGameStats_<account>_<app>.bin  the account's unlocks

const path = require("node:path");

const STEAM_ID64_BASE = 76561197960265728n;
const MAX_CONFIG_BYTES = 64 * 1024 * 1024;
const MAX_STATS_BYTES = 8 * 1024 * 1024;
const ACHIEVEMENT_STAT_TYPE = 4;

// Binary KeyValues as Steam writes them in appcache. Keys are kept as written.
function parseBinaryKeyValues(buffer) {
  let offset = 0;
  const need = bytes => {
    if (offset + bytes > buffer.length) throw new Error("Truncated KeyValues data");
  };
  const readString = () => {
    const end = buffer.indexOf(0, offset);
    if (end < 0) throw new Error("Unterminated KeyValues string");
    const value = buffer.toString("utf8", offset, end);
    offset = end + 1;
    return value;
  };
  const readWideString = () => {
    let end = offset;
    while (end + 1 < buffer.length && (buffer[end] || buffer[end + 1])) end += 2;
    if (end + 1 >= buffer.length) throw new Error("Unterminated KeyValues string");
    const value = buffer.toString("utf16le", offset, end);
    offset = end + 2;
    return value;
  };
  const readMap = depth => {
    if (depth > 32) throw new Error("KeyValues nesting limit exceeded");
    const map = Object.create(null);
    while (offset < buffer.length) {
      const type = buffer[offset++];
      if (type === 8 || type === 11) return map;
      const key = readString();
      switch (type) {
        case 0:
          map[key] = readMap(depth + 1);
          break;
        case 1:
          map[key] = readString();
          break;
        case 5:
          map[key] = readWideString();
          break;
        case 2:
        case 4:
        case 6:
          need(4);
          map[key] = buffer.readInt32LE(offset);
          offset += 4;
          break;
        case 3:
          need(4);
          map[key] = buffer.readFloatLE(offset);
          offset += 4;
          break;
        case 7:
        case 10:
          need(8);
          map[key] = Number(
            type === 7 ? buffer.readBigUInt64LE(offset) : buffer.readBigInt64LE(offset)
          );
          offset += 8;
          break;
        default:
          throw new Error(`Unknown KeyValues type ${type}`);
      }
    }
    return map;
  };
  return readMap(0);
}

// Case-insensitive child lookup, since Steam isn't consistent about casing
function child(map, key) {
  if (!map || typeof map !== "object") return undefined;
  if (key in map) return map[key];
  const wanted = key.toLowerCase();
  const found = Object.keys(map).find(name => name.toLowerCase() === wanted);
  return found === undefined ? undefined : map[found];
}

function localized(value, language) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  for (const key of [language, "english", "token"]) {
    const text = key && child(value, key);
    if (typeof text === "string" && text) return text;
  }
  return "";
}

function createSteamStats({ fs, parseVdf }) {
  async function readFile(file, limit, encoding) {
    try {
      const info = await fs.stat(file);
      if (!info.isFile() || info.size > limit) return null;
      return await fs.readFile(file, encoding);
    } catch {
      return null;
    }
  }

  // The account that signed in last, as a 32-bit account ID
  async function steamAccountId(root) {
    const text = await readFile(
      path.join(root, "config", "loginusers.vdf"),
      MAX_CONFIG_BYTES,
      "utf8"
    );
    if (text) {
      try {
        const users = Object.entries(parseVdf(text).users || {}).filter(([id]) =>
          /^\d{17}$/.test(id)
        );
        const recent =
          users.find(([, user]) => user?.mostrecent === "1") ||
          (users.length === 1 ? users[0] : null);
        if (recent) return String(BigInt(recent[0]) - STEAM_ID64_BASE);
      } catch {
        // Fall back to the userdata folders
      }
    }
    try {
      const accounts = (await fs.readdir(path.join(root, "userdata"))).filter(
        name => /^\d+$/.test(name) && name !== "0"
      );
      return accounts.length === 1 ? accounts[0] : null;
    } catch {
      return null;
    }
  }

  // appid -> { seconds, lastPlayed } for the account's played games
  async function readPlaytimes(root, accountId) {
    const playtimes = new Map();
    const text = await readFile(
      path.join(root, "userdata", accountId, "config", "localconfig.vdf"),
      MAX_CONFIG_BYTES,
      "utf8"
    );
    if (!text) return playtimes;
    let apps;
    try {
      apps = parseVdf(text.replace(/^\uFEFF/, "")).userlocalconfigstore?.software?.valve
        ?.steam?.apps;
    } catch {
      return playtimes;
    }
    for (const [appid, app] of Object.entries(apps || {})) {
      if (!/^\d+$/.test(appid) || !app || typeof app !== "object") continue;
      const minutes = Number(app.playtime);
      const lastPlayed = Number(app.lastplayed);
      playtimes.set(appid, {
        seconds: Number.isFinite(minutes) && minutes > 0 ? Math.floor(minutes) * 60 : 0,
        lastPlayed:
          Number.isFinite(lastPlayed) && lastPlayed > 0
            ? new Date(lastPlayed * 1000).toISOString()
            : null,
      });
    }
    return playtimes;
  }

  async function readKeyValues(file) {
    const buffer = await readFile(file, MAX_STATS_BYTES);
    if (!buffer) return null;
    try {
      return parseBinaryKeyValues(buffer);
    } catch {
      return null;
    }
  }

  // The game's achievements with the account's unlocks, in the form the
  // achievement watcher writes, or null when Steam has no schema for it
  async function readAchievements(root, accountId, appid, language = "english") {
    const stats = path.join(root, "appcache", "stats");
    const schemaFile = await readKeyValues(
      path.join(stats, `UserGameStatsSchema_${appid}.bin`)
    );
    const schema = child(child(schemaFile, String(appid)), "stats");
    if (!schema || typeof schema !== "object") return null;
    const saves = await readKeyValues(
      path.join(stats, `UserGameStats_${accountId}_${appid}.bin`)
    );
    const progress = child(saves, "cache") || {};
    const achievements = [];
    for (const [statId, stat] of Object.entries(schema)) {
      if (!stat || typeof stat !== "object") continue;
      const type = Number(child(stat, "type_int") ?? child(stat, "type"));
      const bits = child(stat, "bits");
      if (type !== ACHIEVEMENT_STAT_TYPE || !bits || typeof bits !== "object") continue;
      const saved = child(progress, statId);
      const data = Number(child(saved, "data")) | 0;
      const times = child(saved, "AchievementTimes") || {};
      for (const [bitKey, bit] of Object.entries(bits)) {
        const name = child(bit, "name");
        if (!bit || typeof bit !== "object" || typeof name !== "string" || !name)
          continue;
        const index = Number(child(bit, "bit") ?? bitKey);
        if (!Number.isInteger(index) || index < 0 || index > 31) continue;
        const display = child(bit, "display") || {};
        const achieved = ((data >>> index) & 1) === 1;
        const unlocked = Number(child(times, String(index)));
        achievements.push({
          message: localized(child(display, "name"), language) || name,
          achieved,
          unlockTime: achieved && unlocked > 0 ? String(unlocked) : null,
          achID: name,
          icon: child(display, "icon") || null,
          description: localized(child(display, "desc"), language),
        });
      }
    }
    if (!achievements.length) return null;
    return {
      identityVersion: 1,
      appid: String(appid),
      achievements,
      lastUpdated: new Date().toISOString(),
      source: "steam",
    };
  }

  // Playtime, last played and achievements for each Steam game, by appid
  async function forRoot(root) {
    const accountId = await steamAccountId(root);
    if (!accountId) return null;
    const playtimes = await readPlaytimes(root, accountId);
    return {
      accountId,
      async game(appid) {
        const played = playtimes.get(String(appid));
        const achievementWatcher = await readAchievements(root, accountId, appid);
        return {
          ...(played?.seconds ? { playTimeAdjustment: played.seconds } : {}),
          ...(played?.lastPlayed ? { lastPlayed: played.lastPlayed } : {}),
          ...(achievementWatcher ? { achievementWatcher } : {}),
        };
      },
    };
  }

  return { steamAccountId, readPlaytimes, readAchievements, forRoot };
}

module.exports = { parseBinaryKeyValues, createSteamStats };
