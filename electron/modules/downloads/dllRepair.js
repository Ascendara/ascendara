/**
 * Restores release-specific DLLs from a caller-supplied source. The source
 * decides where the clean bytes come from (Ascendara Safekeep's local vault);
 * this module owns only the safety: path validation, release matching and
 * atomic, never-overwrite installs. No renderer-provided paths or URLs.
 */
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const MAX_DLL = 32 * 1024 * 1024;
const MAX_TOTAL = 128 * 1024 * 1024;
const sha256 = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
function hasControlChar(part) {
  for (let i = 0; i < part.length; i++) {
    if (part.charCodeAt(i) < 32) return true;
  }
  return false;
}

function relativeName(value) {
  if (typeof value !== "string" || value.length > 500)
    throw new Error("Invalid repair path.");
  const name = value.replace(/\\/g, "/");
  if (
    name
      .split("/")
      .some(
        part =>
          !part ||
          part === "." ||
          part === ".." ||
          /[<>:"|?*]/.test(part) ||
          hasControlChar(part) ||
          /[. ]$/.test(part) ||
          /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part)
      )
  ) {
    throw new Error("Unsafe repair path.");
  }
  return name;
}

const inFlightDirChecks = new WeakMap();
const trustedDirCaches = new WeakMap();

function getTrustedCache(verifiedDirs) {
  if (!(verifiedDirs instanceof Set)) return null;
  let trusted = trustedDirCaches.get(verifiedDirs);
  if (!trusted) {
    trusted = new Set();
    trustedDirCaches.set(verifiedDirs, trusted);
  } else if (verifiedDirs.size < trusted.size) {
    // Caller removed/cleared entries from verifiedDirs: drop stale trust so
    // removed ancestors and their descendants are re-verified via lstat.
    trusted.clear();
  }
  return trusted;
}

function isTrustedDir(dirPath, verifiedDirs, trusted) {
  return Boolean(trusted?.has(dirPath) && verifiedDirs.has(dirPath));
}

async function verifyDirectory(dirPath, verifiedDirs, trusted) {
  if (isTrustedDir(dirPath, verifiedDirs, trusted)) return;
  let inFlight = verifiedDirs instanceof Set ? inFlightDirChecks.get(verifiedDirs) : null;
  if (verifiedDirs instanceof Set && !inFlight) {
    inFlight = new Map();
    inFlightDirChecks.set(verifiedDirs, inFlight);
  }
  const pending = inFlight?.get(dirPath);
  if (pending) return pending;

  const check = (async () => {
    const stat = await fs.lstat(dirPath);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error("Repair does not follow links or junctions.");
    }
    if (verifiedDirs instanceof Set) verifiedDirs.add(dirPath);
    trusted?.add(dirPath);
  })();

  if (inFlight) {
    inFlight.set(dirPath, check);
    try {
      await check;
    } finally {
      if (inFlight.get(dirPath) === check) inFlight.delete(dirPath);
    }
  } else {
    await check;
  }
}

async function safePathWithStat(root, relative, verifiedDirs = null) {
  const absoluteRoot = path.resolve(root);
  const target = path.resolve(absoluteRoot, relativeName(relative));
  if (!target.startsWith(absoluteRoot + path.sep))
    throw new Error("Path escapes game folder.");
  // Check the library ancestors too: junctions must not redirect writes elsewhere.
  const trusted = getTrustedCache(verifiedDirs);
  const parentDir = path.dirname(target);
  if (!isTrustedDir(parentDir, verifiedDirs, trusted)) {
    const parsed = path.parse(target);
    let current = parsed.root;
    const parts = target.slice(parsed.root.length).split(path.sep);
    for (let index = 0; index < parts.length - 1; index++) {
      current = path.join(current, parts[index]);
      if (isTrustedDir(current, verifiedDirs, trusted)) continue;
      await verifyDirectory(current, verifiedDirs, trusted);
    }
  }
  try {
    const stat = await fs.lstat(target);
    if (stat.isSymbolicLink()) {
      throw new Error("Repair does not follow links or junctions.");
    }
    return { path: target, stat };
  } catch (error) {
    if (error.code === "ENOENT") return { path: target, stat: null };
    throw error;
  }
}

async function safePath(root, relative, verifiedDirs = null) {
  const { path: target } = await safePathWithStat(root, relative, verifiedDirs);
  return target;
}

async function readBounded(root, name, limit) {
  const filename = await safePath(root, name);
  const handle = await fs.open(filename, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit)
      throw new Error("Unsafe or oversized repair input.");
    const buffer = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const result = await handle.read(buffer, length, buffer.length - length, null);
      if (!result.bytesRead) break;
      length += result.bytesRead;
    }
    if (length !== stat.size) throw new Error("Repair input changed while reading.");
    return buffer.subarray(0, length);
  } finally {
    await handle.close();
  }
}

function releaseIdentity(info, filemap) {
  if (
    info.privateSource ||
    !info.gameID ||
    !info.version ||
    String(info.version) === "-1"
  ) {
    throw new Error("This game has no supported release identity.");
  }
  const seen = new Set();
  const inventory = Object.entries(filemap)
    .map(([name, entry]) => {
      name = relativeName(name);
      if (
        seen.has(name.toLowerCase()) ||
        !Number.isSafeInteger(entry.size) ||
        entry.size < 0
      ) {
        throw new Error("Invalid game inventory.");
      }
      seen.add(name.toLowerCase());
      return [name, entry.size];
    })
    .sort((a, b) => Buffer.compare(Buffer.from(a[0]), Buffer.from(b[0])));
  const identity = [
    String(info.gameID),
    String(info.version),
    info.online === true || String(info.online).toLowerCase() === "true",
    inventory,
  ];
  return sha256(JSON.stringify(identity));
}

function listedDlls(text, filemap) {
  const list = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean)
    // Online-fix lists also name managed assemblies and config files; only DLLs are shared.
    .filter(name => /\.dll$/i.test(name));
  if (!list.length || list.length > 128) throw new Error("Invalid DLL list.");
  const names = list.map(relativeName);
  return Object.keys(filemap)
    .map(relativeName)
    .filter(
      name =>
        /\.dll$/i.test(name) &&
        names.some(
          item =>
            item.toLowerCase() === name.toLowerCase() ||
            (!item.includes("/") &&
              item.toLowerCase() === path.posix.basename(name).toLowerCase())
        )
    );
}

function validateManifest(manifest, release, allowed, filemap) {
  if (
    manifest?.schema !== 1 ||
    manifest.release !== release ||
    !Array.isArray(manifest.files) ||
    !manifest.files.length ||
    manifest.files.length > 128
  )
    throw new Error("Invalid approved repair manifest.");
  const inventory = new Map(
    Object.entries(filemap).map(([name, value]) => [relativeName(name), value.size])
  );
  const seen = new Set();
  let total = 0;
  for (const file of manifest.files) {
    const name = relativeName(file.path);
    if (
      name !== file.path ||
      !allowed.includes(name) ||
      seen.has(name.toLowerCase()) ||
      !/^[a-f0-9]{64}$/.test(file.sha256) ||
      !Number.isSafeInteger(file.size) ||
      file.size <= 0 ||
      file.size > MAX_DLL ||
      inventory.get(name) !== file.size
    ) {
      throw new Error("Repair manifest does not match this installation.");
    }
    seen.add(name.toLowerCase());
    total += file.size;
  }
  if (total > MAX_TOTAL) throw new Error("Repair manifest is too large.");
  return manifest.files;
}

async function context(directory, metadataName) {
  const info = JSON.parse(await readBounded(directory, metadataName, 4 * 1024 * 1024));
  const filemap = JSON.parse(
    await readBounded(directory, "filemap.ascendara.json", 16 * 1024 * 1024)
  );
  const list = (await readBounded(directory, "dlllist.txt", 64 * 1024)).toString("utf8");
  return {
    info,
    filemap,
    release: releaseIdentity(info, filemap),
    allowed: listedDlls(list, filemap),
  };
}

function idle(info) {
  const data = info.downloadingData;
  return (
    !info.isRunning &&
    (!data ||
      (data.verifyError?.length &&
        !data.downloading &&
        !data.extracting &&
        !data.verifying &&
        !data.updating &&
        !data.awaitingRecoveryAction &&
        !data.pendingManualInstall))
  );
}

/**
 * Restore the release's missing DLLs from `source`, which supplies the clean
 * bytes. `source.getManifest(release)` returns the stored repair manifest (or
 * null when nothing is kept for this release); `source.getFile(release, file)`
 * returns the Buffer for one manifest entry. This module never reaches the
 * network: the only trust is in the hashes, which are re-checked here.
 */
async function restore(directory, metadataName, source) {
  const ctx = await context(directory, metadataName);
  if (!idle(ctx.info))
    throw new Error("Wait for this game to finish downloading or running.");
  const manifest = await source.getManifest(ctx.release);
  if (!manifest) {
    const missing = new Error(
      "Ascendara has no safekept copy of this game's files to restore."
    );
    missing.code = "NO_MANIFEST";
    throw missing;
  }
  const files = validateManifest(manifest, ctx.release, ctx.allowed, ctx.filemap);
  let restored = 0;
  for (const file of files) {
    const latest = await context(directory, metadataName);
    if (latest.release !== ctx.release || !idle(latest.info))
      throw new Error("Installation changed during repair.");
    const target = await safePath(directory, file.path);
    try {
      await fs.lstat(target);
      continue;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const bytes = await source.getFile(ctx.release, file);
    if (!Buffer.isBuffer(bytes) || bytes.length !== file.size || sha256(bytes) !== file.sha256)
      throw new Error("Repair integrity check failed. No file was installed.");
    const fresh = await context(directory, metadataName);
    if (fresh.release !== ctx.release || !idle(fresh.info))
      throw new Error("Installation changed during repair.");
    await safePath(directory, file.path);
    const temporary = await fs.mkdtemp(
      path.join(path.dirname(target), ".ascendara-repair-")
    );
    const staged = path.join(temporary, "verified.dll");
    try {
      await fs.writeFile(staged, bytes, { flag: "wx" });
      await safePath(directory, file.path);
      // Atomic create-without-overwrite, including on Windows. Never replace an existing DLL.
      await fs.link(staged, target);
      await fs.unlink(staged);
      const installed = await readBounded(directory, file.path, MAX_DLL);
      if (installed.length !== file.size || sha256(installed) !== file.sha256) {
        throw new Error("The restored DLL was removed or changed during installation.");
      }
      restored++;
    } finally {
      await fs.rm(staged, { force: true });
      await fs.rmdir(temporary);
    }
  }
  return { success: true, restored };
}

async function resolveTarget(settings, game, libraryDirectory) {
  if (typeof game !== "string" || game.includes("/") || game.includes("\\")) {
    throw new Error("Invalid game name.");
  }
  relativeName(game);
  const libraries = [
    ...new Set(
      [settings.downloadDirectory, ...(settings.additionalDirectories || [])].filter(
        Boolean
      )
    ),
  ];
  const matches = [];
  for (const library of libraries) {
    if (libraryDirectory && path.resolve(libraryDirectory) !== path.resolve(library))
      continue;
    const directory = path.join(library, game);
    const metadataName = `${game}.ascendara.json`;
    try {
      const filename = await safePath(directory, metadataName);
      if ((await fs.lstat(filename)).isFile()) matches.push({ directory, metadataName });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  if (matches.length !== 1)
    throw new Error("Select an unambiguous installed game in a configured library.");
  return matches[0];
}

module.exports = {
  restore,
  resolveTarget,
  relativeName,
  safePath,
  safePathWithStat,
  readBounded,
  releaseIdentity,
  listedDlls,
  validateManifest,
  context,
  idle,
  sha256,
  MAX_DLL,
};
