const fs = require("fs-extra");
const path = require("path");

const SCAN_PATTERN =
  /^(emp|custom)\.dll$|^win.*\.dll$|^(online|steam).*\.(dll|ini|json)$|^eos.*\.dll$|^epicfix.*\.dll$|^(winmm|dlllist)\.txt$|^launch_data\.of.*$/i;

// Files that only ship with an Online-Fix / SteamFix / FreeTP / Photon fix.
// steam_api*.dll and EOS SDK DLLs are in plenty of regular games, so they
// only contribute overrides once one of these markers is present.
const MARKER_PATTERN =
  /^online.*\.(dll|ini|json)$|^steamfix.*\.ini$|^epicfix.*\.dll$|^launch_data\.of.*$/i;

// Bump when detection rules change so stored results get rescanned
const SCAN_VERSION = 3;

const MAX_SCAN_DIRS = 16;
const UE_SEARCH_DEPTH = 4;
const SCAN_CONCURRENCY = 16;
const SKIP_SCAN_DIR = /^(?:engine|saved|content|node_modules)$/i;

const stripDllExt = n => n.replace(/\.dll$/i, "");

function isInside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

// Unreal games keep the real binary in <Project>/Binaries/<Platform>. The exe
// at the game root is only a bootstrap, so fixes live next to the engine
// binary instead. Walk a bounded part of the tree asynchronously with bounded
// concurrency, skipping Engine/Saved/Content so we never pick up third-party
// Steam DLLs.
async function collectUeBinaryDirs(gameDir) {
  const dirs = [];
  const queue = [{ dir: gameDir, depth: 0 }];
  let head = 0;
  let visited = 0;

  while (head < queue.length && visited < 4000 && dirs.length < MAX_SCAN_DIRS) {
    const batchEnd = Math.min(head + SCAN_CONCURRENCY, queue.length);
    const batch = queue.slice(head, batchEnd);
    head = batchEnd;

    const batchEntries = await Promise.all(
      batch.map(item =>
        fs.promises.readdir(item.dir, { withFileTypes: true }).catch(() => null)
      )
    );

    for (let i = 0; i < batch.length; i++) {
      if (visited >= 4000 || dirs.length >= MAX_SCAN_DIRS) break;
      const entries = batchEntries[i];
      if (!entries) continue;
      const { dir, depth } = batch[i];
      const inBinaries = path.basename(dir).toLowerCase() === "binaries";

      for (const e of entries) {
        if (!e.isDirectory() || e.isSymbolicLink()) continue;
        if (e.name.startsWith(".") || SKIP_SCAN_DIR.test(e.name)) continue;
        const full = path.join(dir, e.name);
        visited += 1;
        if (inBinaries && /^(?:Win64|Win32|WinGDK|Linux|Mac)$/i.test(e.name)) {
          dirs.push(full);
          if (dirs.length >= MAX_SCAN_DIRS) break;
          continue;
        }
        if (depth < UE_SEARCH_DEPTH) queue.push({ dir: full, depth: depth + 1 });
      }
    }
  }
  return dirs;
}

async function collectScanDirs(gameDir, { executable, extraScanDirs } = {}) {
  const candidates = [gameDir];
  if (typeof executable === "string" && executable.trim()) {
    const abs = path.isAbsolute(executable)
      ? executable
      : path.resolve(gameDir, executable);
    candidates.push(path.dirname(abs));
  }
  if (Array.isArray(extraScanDirs)) candidates.push(...extraScanDirs);
  candidates.push(...(await collectUeBinaryDirs(gameDir)));

  const seen = new Set();
  const uniqueCandidates = [];
  for (const candidate of candidates) {
    if (typeof candidate !== "string" || !candidate) continue;
    const resolved = path.resolve(candidate);
    if (!isInside(gameDir, resolved)) continue;
    const key = resolved.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueCandidates.push(resolved);
  }

  const dirs = [];
  for (
    let i = 0;
    i < uniqueCandidates.length && dirs.length < MAX_SCAN_DIRS;
    i += SCAN_CONCURRENCY
  ) {
    const batch = uniqueCandidates.slice(i, i + SCAN_CONCURRENCY);
    const stats = await Promise.all(
      batch.map(dir => fs.promises.stat(dir).catch(() => null))
    );
    for (let j = 0; j < batch.length && dirs.length < MAX_SCAN_DIRS; j++) {
      if (stats[j]?.isDirectory()) dirs.push(batch[j]);
    }
  }
  return dirs;
}

function parseIni(content) {
  const sections = { Main: {} };
  let current = "Main";
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    const sec = line.match(/^\[(.+)\]$/);
    if (sec) {
      current = sec[1];
      sections[current] = sections[current] || {};
      continue;
    }
    const kv = line.match(/^([^=]+)=(.*)$/);
    if (kv) sections[current][kv[1].trim()] = kv[2].trim();
  }
  return sections;
}

function writeIniValue(content, section, key, value) {
  const lines = content.split(/\r?\n/);
  let start = -1,
    end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const sec = lines[i].trim().match(/^\[(.+)\]$/);
    if (!sec) continue;
    if (start !== -1) {
      end = i;
      break;
    }
    if (sec[1] === section) start = i;
  }
  if (start === -1) {
    lines.push("", `[${section}]`, `${key}=${value}`);
    return lines.join("\n");
  }
  for (let i = start + 1; i < end; i++) {
    const m = lines[i].match(/^([^=]+)=/);
    if (m && m[1].trim() === key) {
      lines[i] = `${key}=${value}`;
      return lines.join("\n");
    }
  }
  lines.splice(end, 0, `${key}=${value}`);
  return lines.join("\n");
}

async function findRecursive(dir, name, depth = 6) {
  if (depth < 0) return null;
  let entries;
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const target = name.toLowerCase();
  for (const e of entries) {
    if (e.isFile() && e.name.toLowerCase() === target) return path.join(dir, e.name);
  }
  for (const e of entries) {
    if (
      e.isDirectory() &&
      !e.isSymbolicLink() &&
      !e.name.startsWith(".") &&
      e.name !== "node_modules"
    ) {
      const found = await findRecursive(path.join(dir, e.name), name, depth - 1);
      if (found) return found;
    }
  }
  return null;
}

async function parseOnlineFix(gameDir, options = {}) {
  if (!gameDir || !(await fs.pathExists(gameDir))) return null;

  const scanDirs = await collectScanDirs(gameDir, options);
  const dirListings = await Promise.all(
    scanDirs.map(dir =>
      fs.promises.readdir(dir, { withFileTypes: true }).catch(() => null)
    )
  );
  const entries = [];
  for (let i = 0; i < scanDirs.length; i++) {
    const dirents = dirListings[i];
    if (!dirents) continue;
    const dir = scanDirs[i];
    for (const d of dirents) {
      if (d.isFile() && SCAN_PATTERN.test(d.name)) entries.push({ dir, name: d.name });
    }
  }

  // A marker can sit in the game root while the actual DLLs live next to the
  // real engine binary (e.g. Unreal's Binaries/Win64), so merge every scanned
  // folder before deciding whether this is an Online-Fix install.
  if (!entries.some(e => MARKER_PATTERN.test(e.name))) return null;

  const overrides = [];
  const addOverride = (dll, mode = "n") => {
    const key = dll.toLowerCase();
    if (!overrides.some(o => o.startsWith(key + "="))) overrides.push(`${key}=${mode}`);
  };

  let fakeAppId = null,
    realAppId = null,
    fixType = "steam";

  for (const { dir, name } of entries) {
    const lower = name.toLowerCase();
    const filePath = path.join(dir, name);

    if (/^(winmm|dlllist)\.txt$/i.test(name)) {
      try {
        const text = await fs.promises.readFile(filePath, "utf8");
        for (const raw of text.split("\n")) {
          const t = raw.trim();
          if (!t.toLowerCase().endsWith(".dll")) continue;
          addOverride(stripDllExt(path.basename(t.replace(/\\/g, "/"))), "n");
        }
      } catch {}
      continue;
    }

    if (/^(online|steam)fix\.ini$/i.test(name)) {
      let originalContent;
      try {
        originalContent = await fs.promises.readFile(filePath, "utf8");
      } catch {
        continue;
      }
      let content = originalContent;
      const ini = parseIni(content);
      realAppId = ini["OnlineFix Linux"]?.RealAppId ?? ini.Main?.RealAppId ?? realAppId;
      fakeAppId = ini.Main?.FakeAppId ?? fakeAppId;
      if (lower === "steamfix.ini" && !ini["OnlineFix Linux"] && fakeAppId) {
        const origReal = ini.Main?.RealAppId || null;
        content = writeIniValue(content, "Main", "RealAppId", fakeAppId);
        if (origReal)
          content = writeIniValue(content, "OnlineFix Linux", "RealAppId", origReal);
        fixType = "freetp";
      }
      if (ini.Misc?.ExtraProtection !== undefined) {
        content = writeIniValue(content, "Misc", "ExtraProtection", "false");
      }
      if (content !== originalContent) {
        try {
          await fs.promises.writeFile(filePath, content, "utf8");
        } catch {}
      }
      continue;
    }

    if (/^launch_data\.of|^onlinefix\.json$/i.test(lower)) {
      fixType = "photon";
      const anchor = (await fs.pathExists(path.join(dir, "Launcher.exe")))
        ? dir
        : gameDir;
      const newton = path.join(anchor, "Newtonsoft.Json.dll");
      if (
        (await fs.pathExists(path.join(anchor, "Launcher.exe"))) &&
        !(await fs.pathExists(newton))
      ) {
        const found = await findRecursive(gameDir, "Newtonsoft.Json.dll");
        if (found && found !== newton) {
          try {
            await fs.promises.symlink(found, newton);
          } catch {
            try {
              await fs.promises.copyFile(found, newton);
            } catch {}
          }
        } else {
          console.warn("[OnlineFix] Photon launcher sans Newtonsoft.Json.dll");
        }
      }
      continue;
    }

    if (/^eos.*\.dll$/i.test(name)) {
      fixType = "eos";
      addOverride(stripDllExt(name), "n");
      continue;
    }

    if (lower.endsWith(".dll")) {
      addOverride(stripDllExt(name), /^win.*\.dll$/i.test(name) ? "n,b" : "n");
    }
  }

  if (!overrides.length && !fakeAppId) return null;
  return {
    detected: true,
    fixType,
    overrides: overrides.join(";"),
    fakeAppId: fakeAppId || "480",
    realAppId: realAppId || fakeAppId || "480",
    useProtonDirect: true,
    _lastScan: Date.now(),
    _scanVersion: SCAN_VERSION,
  };
}

// Modding entrypoints are proxy DLLs (ASI loaders, BepInEx, ...) that Wine
// would otherwise replace with its builtin. Unlike Online-Fix files these need
// no marker, and the scan is side-effect free so it runs on every launch and
// picks up mods added since the last one.
const MOD_LOADER_PATTERN =
  /^win.*\.dll$|^(?:dinput8|version)\.dll$|^(winmm|dlllist)\.txt$/i;

function modLoaderMode(dll) {
  return /^win/i.test(dll) || /^(?:dinput8|version)$/i.test(dll) ? "n,b" : "n";
}

async function scanModLoaderOverrides(gameDir, options = {}) {
  if (!gameDir || !(await fs.pathExists(gameDir))) return "";
  const overrides = [];
  const add = dll => {
    const key = dll.toLowerCase();
    if (!key || overrides.some(o => o.startsWith(key + "="))) return;
    overrides.push(`${key}=${modLoaderMode(key)}`);
  };

  const scanDirs = await collectScanDirs(gameDir, options);
  const dirListings = await Promise.all(
    scanDirs.map(dir =>
      fs.promises.readdir(dir, { withFileTypes: true }).catch(() => null)
    )
  );

  for (let i = 0; i < scanDirs.length; i++) {
    const dirents = dirListings[i];
    if (!dirents) continue;
    const dir = scanDirs[i];
    for (const d of dirents) {
      if (!d.isFile() || !MOD_LOADER_PATTERN.test(d.name)) continue;
      if (!/\.txt$/i.test(d.name)) {
        add(stripDllExt(d.name));
        continue;
      }
      try {
        const text = await fs.promises.readFile(path.join(dir, d.name), "utf8");
        for (const raw of text.split("\n")) {
          const t = raw.trim();
          if (t.toLowerCase().endsWith(".dll"))
            add(stripDllExt(path.basename(t.replace(/\\/g, "/"))));
        }
      } catch {}
    }
  }
  return overrides.join(";");
}

// Joins WINEDLLOVERRIDES strings; the first entry for a DLL wins
function mergeDllOverrides(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const entry of String(list || "").split(";")) {
      const t = entry.trim();
      if (!t) continue;
      const key = t.split("=")[0].trim().toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(t);
    }
  }
  return out.join(";");
}

module.exports = {
  parseOnlineFix,
  scanModLoaderOverrides,
  mergeDllOverrides,
  SCAN_VERSION,
};
