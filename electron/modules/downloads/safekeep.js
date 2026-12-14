/**
 * Ascendara Safekeep.
 *
 * Online-fix and Steam-emulator DLLs are part of a game, but antivirus often
 * quarantines them after install, which leaves the game crashing on launch
 * with no obvious cause. Safekeep keeps a spare, plaintext copy of exactly
 * those files in a folder the user excludes from their own antivirus, so
 * Ascendara can put them back without re-downloading the whole game.
 *
 * Nothing here is hidden from a scanner: the vault holds the files in the
 * clear, and the only reason they survive is that the user chose to trust the
 * folder in their antivirus. Safekeep never encrypts, disguises or shields a
 * file from a scan. It copies DLLs the install's own dlllist.txt names and no
 * others, and restores only files whose size and SHA-256 still match the
 * installed release.
 */
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const dllRepair = require("./dllRepair");

const MANIFEST_LIMIT = 256 * 1024;
const VAULT_FOLDER = "safekeep";

// The vault lives under userData by default; a user-chosen folder wins. The
// path is Ascendara's own, never one the renderer supplies.
function vaultRoot(settings = {}) {
  const chosen =
    typeof settings.safekeepDirectory === "string" && settings.safekeepDirectory.trim()
      ? settings.safekeepDirectory.trim()
      : null;
  if (chosen) return path.resolve(chosen);
  const { app } = require("electron");
  return path.join(app.getPath("userData"), VAULT_FOLDER);
}

async function writeAtomic(filename, bytes) {
  const temporary = `${filename}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, bytes);
    await fs.rename(temporary, filename);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

// filemap sizes keyed by the same normalized names listedDlls returns.
function sizeByName(filemap) {
  return new Map(
    Object.entries(filemap).map(([name, value]) => [
      dllRepair.relativeName(name),
      value.size,
    ])
  );
}

/**
 * Copy the DLLs this install's dlllist.txt names from the game folder into the
 * vault, under a subfolder keyed by the release identity, with a manifest of
 * their sizes and hashes. Safe to call repeatedly: a file already stored with
 * the right hash is left alone. Returns { stashed } (files now held). Any file
 * that is missing or does not match its filemap size is simply skipped.
 */
async function stash(directory, metadataName, root) {
  const ctx = await dllRepair.context(directory, metadataName);
  if (!ctx.allowed.length) return { stashed: 0, release: ctx.release };
  const sizes = sizeByName(ctx.filemap);
  const releaseDir = path.join(root, ctx.release);
  await fs.mkdir(releaseDir, { recursive: true });
  const files = [];
  for (const name of ctx.allowed) {
    const expected = sizes.get(name);
    if (!Number.isSafeInteger(expected) || expected <= 0 || expected > dllRepair.MAX_DLL)
      continue;
    let bytes;
    try {
      bytes = await dllRepair.readBounded(directory, name, dllRepair.MAX_DLL);
    } catch {
      // Already removed, unreadable or oversized: nothing safe to keep.
      continue;
    }
    if (bytes.length !== expected) continue;
    const digest = dllRepair.sha256(bytes);
    const blob = await dllRepair.safePath(releaseDir, digest);
    try {
      await fs.lstat(blob);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await writeAtomic(blob, bytes);
    }
    files.push({ path: name, sha256: digest, size: bytes.length });
  }
  if (!files.length) return { stashed: 0, release: ctx.release };
  await writeAtomic(
    path.join(releaseDir, "manifest.json"),
    JSON.stringify({ schema: 1, release: ctx.release, files })
  );
  return { stashed: files.length, release: ctx.release };
}

// A dllRepair restore source backed by the local vault.
function vaultSource(root) {
  return {
    async getManifest(release) {
      const releaseDir = path.join(root, release);
      try {
        const raw = await dllRepair.readBounded(
          releaseDir,
          "manifest.json",
          MANIFEST_LIMIT
        );
        return JSON.parse(raw);
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    },
    async getFile(release, file) {
      const releaseDir = path.join(root, release);
      return dllRepair.readBounded(releaseDir, file.sha256, file.size);
    },
  };
}

// Put back any safekept DLLs the release is now missing. Returns { restored }.
async function restore(directory, metadataName, root) {
  return dllRepair.restore(directory, metadataName, vaultSource(root));
}

module.exports = { vaultRoot, stash, restore, vaultSource, VAULT_FOLDER };
