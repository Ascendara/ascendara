const fs = require("fs-extra");
const path = require("path");
const { ipcMain } = require("electron");
const { linuxConfigDir, isLinux } = require("../core/config");
const { getSettingsManager } = require("../core/settings");
const { sanitizeGameName } = require("../core/utils"); // Ajuste le chemin

const UMU_CSV_URL =
  "https://raw.githubusercontent.com/Open-Wine-Components/umu-database/main/umu-database.csv";
const CSV_CACHE_PATH = path.join(linuxConfigDir, "umu-database.csv");
const CSV_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

let csvIndexCache = null; // { mtimeMs: number, size: number, index: object }

// ─── Download / Cache ───────────────────────────────────────────────

async function refreshUmuDatabase() {
  let needsRefresh = true;
  try {
    const stat = await fs.promises.stat(CSV_CACHE_PATH);
    needsRefresh = Date.now() - stat.mtimeMs > CSV_MAX_AGE_MS;
  } catch {
    needsRefresh = true;
  }

  if (!needsRefresh) return { success: true, source: "cache" };

  try {
    const res = await fetch(UMU_CSV_URL, {
      headers: { "User-Agent": "Ascendara-Launcher" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    await fs.ensureDir(linuxConfigDir);
    await fs.writeFile(CSV_CACHE_PATH, text, "utf8");
    csvIndexCache = null;
    console.log("[UMU-DB] Database refreshed from network");
    return { success: true, source: "network" };
  } catch (err) {
    console.error("[UMU-DB] Refresh failed:", err.message);
    return { success: false, error: err.message };
  }
}

async function findGameDataLocation(gameName) {
    const settingsManager = getSettingsManager();
    const settings = settingsManager.getSettings();
    
    const sanitizedGame = sanitizeGameName(gameName);
    const allDirectories = [
        settings.downloadDirectory,
        ...(settings.additionalDirectories || []),
    ];

    if (!settings.downloadDirectory) return null;

    // Search logic
    for (const directory of allDirectories) {
        let testPath = path.join(directory, sanitizedGame, `${sanitizedGame}.ascendara.json`);
        if (fs.existsSync(testPath)) return { type: 'file', path: testPath };

        testPath = path.join(directory, gameName, `${gameName}.ascendara.json`);
        if (fs.existsSync(testPath)) return { type: 'file', path: testPath };
    }

    const gamesFilePath = path.join(settings.downloadDirectory, "games.json");
    if (fs.existsSync(gamesFilePath)) {
        const gamesData = await fs.readJson(gamesFilePath);
        const index = gamesData.games?.findIndex(g => g.game?.toLowerCase() === gameName.toLowerCase());
        if (index !== -1) return { type: 'custom', path: gamesFilePath, index, fullData: gamesData };
    }

    return null;
}

// ─── Parsing CSV ─────────────────────────────────────────────────────────
// Format : TITLE,STORE,CODENAME,UMU_ID,COMMON ACRONYM (Optional),NOTE (Optional),EXE_STRINGS (Optional)

function parseCsvLine(line) {
  if (!line.includes('"')) {
    return line.split(",").map(col => col.trim());
  }
  const cols = [];
  let current = "";
  let inQuotes = false;
  for (const char of line) {
    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (char === "," && !inQuotes) {
      cols.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  cols.push(current.trim());
  return cols;
}

function parseUmuCsv(csvText) {
  const lines = csvText.split("\n");
  const entries = [];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    const cols = parseCsvLine(line);
    if (cols.length < 4) continue;

    entries.push({
      title: cols[0], // TITLE
      store: cols[1]?.toLowerCase(), // STORE
      codename: cols[2], // CODENAME
      umuId: cols[3], // UMU_ID (ex: "umu-20920")
      acronym: cols[4] || "", // COMMON ACRONYM (optional)
      note: cols[5] || "", // NOTE (optional)
      exeStrings: cols[6] || "", // EXE_STRINGS (optional)
    });
  }

  return entries;
}

function normalizeTitle(title) {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function buildUmuIndex(entries) {
  const exactTitleMap = new Map();
  const acronymMap = new Map();
  const normalizedTitleMap = new Map();
  const searchableEntries = [];

  for (const entry of entries) {
    if (entry.title) {
      const titleLower = entry.title.toLowerCase();
      if (!exactTitleMap.has(titleLower)) {
        exactTitleMap.set(titleLower, entry.umuId);
      }
      if (entry.umuId) {
        const norm = normalizeTitle(titleLower);
        if (norm && !normalizedTitleMap.has(norm)) {
          normalizedTitleMap.set(norm, entry.umuId);
        }
        searchableEntries.push({
          titleLower,
          len: titleLower.length,
          umuId: entry.umuId,
        });
      }
    }
    if (entry.acronym) {
      const acronymLower = entry.acronym.toLowerCase();
      if (!acronymMap.has(acronymLower)) {
        acronymMap.set(acronymLower, entry.umuId);
      }
    }
  }

  return {
    exactTitleMap,
    acronymMap,
    normalizedTitleMap,
    searchableEntries,
  };
}

async function getUmuDatabaseIndex() {
  let stat;
  try {
    stat = await fs.promises.stat(CSV_CACHE_PATH);
  } catch {
    const refresh = await refreshUmuDatabase();
    if (!refresh.success) return null;
    try {
      stat = await fs.promises.stat(CSV_CACHE_PATH);
    } catch {
      return null;
    }
  }

  if (
    csvIndexCache &&
    csvIndexCache.mtimeMs === stat.mtimeMs &&
    csvIndexCache.size === stat.size
  ) {
    return csvIndexCache.index;
  }

  const csv = await fs.promises.readFile(CSV_CACHE_PATH, "utf8");
  const index = buildUmuIndex(parseUmuCsv(csv));
  csvIndexCache = { mtimeMs: stat.mtimeMs, size: stat.size, index };
  return index;
}

// ─── Research ────────────────────────────────────────────────────────────

async function findUmuId(gameName) {
  if (typeof gameName !== "string") return null;
  const needle = gameName.toLowerCase().trim();
  if (!needle) return null;

  const index = await getUmuDatabaseIndex();
  if (!index) return null;

  // 1. Exact match on the title
  if (index.exactTitleMap.has(needle)) {
    return index.exactTitleMap.get(needle);
  }

  // 2. Exact match on the acronym
  if (index.acronymMap.has(needle)) {
    return index.acronymMap.get(needle);
  }

  // 3. Normalized title match (punctuation / whitespace insensitive)
  const norm = normalizeTitle(needle);
  if (norm && index.normalizedTitleMap.has(norm)) {
    return index.normalizedTitleMap.get(norm);
  }

  // 4. Partial match on the title (prune entries whose length ratio cannot beat 0.7 or bestScore)
  const needleLen = needle.length;
  let bestMatch = null;
  let bestScore = 0;

  for (const entry of index.searchableEntries) {
    if (entry.len >= needleLen) {
      const potential = needleLen / entry.len;
      if (potential < 0.7 || potential <= bestScore) continue;
      if (entry.titleLower.includes(needle)) {
        bestScore = potential;
        bestMatch = entry.umuId;
      }
    } else {
      const potential = entry.len / needleLen;
      if (potential < 0.7 || potential <= bestScore) continue;
      if (needle.includes(entry.titleLower)) {
        bestScore = potential;
        bestMatch = entry.umuId;
      }
    }
  }

  return bestScore >= 0.7 ? bestMatch : null;
}

// ─── Read / Write in game's json ──────────────────────────────

async function getGameUmuId(gameName) {
    const location = await findGameDataLocation(gameName);
    if (!location) return null;

    try {
        if (location.type === 'file') {
            const data = await fs.readJson(location.path);
            return data.umuId || null;
        } else {
            return location.fullData.games[location.index].umuId || null;
        }
    } catch {
        return null;
    }
}

async function setGameUmuId(gameName, umuId) {
    const location = await findGameDataLocation(gameName);
    if (!location) return { success: false, error: "Game configuration not found" };

    try {
        if (location.type === 'file') {
            // Update game's json
            const data = await fs.readJson(location.path);
            data.umuId = umuId?.trim() || undefined;
            if (!data.umuId) delete data.umuId;
            await fs.writeJson(location.path, data, { spaces: 4 });
        } else {
            // Or update games.json
            const gamesData = location.fullData;
            gamesData.games[location.index].umuId = umuId?.trim() || undefined;
            if (!gamesData.games[location.index].umuId) delete gamesData.games[location.index].umuId;
            await fs.writeJson(location.path, gamesData, { spaces: 4 });
        }
        return { success: true };
    } catch (err) {
        return { success: false, error: err.message };
    }
}

async function autoDetectAndSaveUmuId(gameName,) {
  const found = await findUmuId(gameName);
  if (found) {
    await setGameUmuId(gameName, found);
    console.log(`[UMU-DB] Auto-detected ID for "${gameName}": ${found}`);
  } else {
    console.log(`[UMU-DB] No ID found for "${gameName}"`);
  }
  return found;
}

// ─── IPC Handlers ────────────────────────────────────────────────────────

function registerUmuDatabaseHandlers() {
  if (!isLinux) return;

  ipcMain.handle("umu-refresh-database", async () => refreshUmuDatabase());
  ipcMain.handle("umu-find-id", async (_, gameName) => findUmuId(gameName));
  ipcMain.handle("umu-get-game-id", async (_, gameDir) => getGameUmuId(gameDir));
  ipcMain.handle("umu-set-game-id", async (_, gameDir, umuId) => setGameUmuId(gameDir, umuId));
  ipcMain.handle("umu-auto-detect", async (_, gameName, gameDir) => autoDetectAndSaveUmuId(gameName, gameDir));
}

// ─── Exports ─────────────────────────────────────────────────────────────

module.exports = {
  refreshUmuDatabase,
  findUmuId,
  getGameUmuId,
  setGameUmuId,
  autoDetectAndSaveUmuId,
  registerUmuDatabaseHandlers,
};
