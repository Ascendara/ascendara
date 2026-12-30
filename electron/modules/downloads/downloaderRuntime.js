/** Keep the Linux downloader independent of a temporary AppImage mount. */
const { createReadStream, constants: fsConstants } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

// Optional helpers that AscendaraDownloader resolves next to its own executable.
const SIBLING_HELPERS = ["AscendaraNotificationHelper", "AscendaraCrashReporter"];
const prepared = new Map();

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", chunk => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

async function ensurePrivateDir(dirPath) {
  await fs.mkdir(dirPath, { recursive: true, mode: 0o700 });
  await fs.chmod(dirPath, 0o700);
}

async function syncExecutable(sourcePath, targetPath, sourceDigest) {
  const digest = sourceDigest || (await hashFile(sourcePath));
  try {
    if ((await hashFile(targetPath)) === digest) {
      await fs.chmod(targetPath, 0o700);
      return digest;
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const temporary = path.join(path.dirname(targetPath), `.${crypto.randomUUID()}.tmp`);
  try {
    await fs.copyFile(sourcePath, temporary, fsConstants.COPYFILE_EXCL);
    await fs.chmod(temporary, 0o700);
    await fs.rename(temporary, targetPath);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  return digest;
}

async function sameInode(pathA, pathB) {
  try {
    const [statA, statB] = await Promise.all([fs.stat(pathA), fs.stat(pathB)]);
    return statA.dev === statB.dev && statA.ino === statB.ino;
  } catch {
    return false;
  }
}

async function linkOrCopyHelper(sourcePath, targetPath, cacheRoot, helperName) {
  const digest = await hashFile(sourcePath);
  const helpersRoot = path.join(cacheRoot, "helpers");
  const sharedDir = path.join(helpersRoot, digest);
  const sharedPath = path.join(sharedDir, helperName);
  await ensurePrivateDir(helpersRoot);
  await ensurePrivateDir(sharedDir);
  await syncExecutable(sourcePath, sharedPath, digest);

  if (await sameInode(sharedPath, targetPath)) {
    return;
  }

  const temporary = path.join(path.dirname(targetPath), `.${crypto.randomUUID()}.tmp`);
  try {
    await fs.link(sharedPath, temporary);
    await fs.rename(temporary, targetPath);
    return;
  } catch (error) {
    // Fall back to a direct copy on filesystems that reject hard links.
    if (
      !["EXDEV", "EPERM", "EOPNOTSUPP", "EMLINK", "ENOTSUP", "ENOSYS"].includes(
        error.code
      )
    ) {
      throw error;
    }
  } finally {
    await fs.rm(temporary, { force: true });
  }

  await syncExecutable(sourcePath, targetPath, digest);
}

async function prepareDownloaderRuntime(source, cacheRoot) {
  const key = JSON.stringify([source, cacheRoot]);
  if (!prepared.has(key)) {
    const preparation = (async () => {
      // Run a copy of the packaged downloader and its sibling helpers from here
      // so none of them refer back to /tmp/.mount_.../resources, which disappears
      // when the AppImage exits.
      const digest = await hashFile(source);
      const directory = path.join(cacheRoot, digest);
      const executable = path.join(directory, "AscendaraDownloader");
      await ensurePrivateDir(cacheRoot);
      await ensurePrivateDir(directory);
      await syncExecutable(source, executable, digest);

      const sourceDir = path.dirname(source);
      for (const helper of SIBLING_HELPERS) {
        const helperSource = path.join(sourceDir, helper);
        try {
          await fs.access(helperSource);
        } catch (error) {
          if (error.code === "ENOENT") continue;
          console.warn(
            `[DownloaderRuntime] Skipping optional helper ${helper}:`,
            error.message
          );
          continue;
        }
        try {
          await linkOrCopyHelper(
            helperSource,
            path.join(directory, helper),
            cacheRoot,
            helper
          );
        } catch (error) {
          // Optional helpers (notifications, crash reporter) must never block a download.
          console.warn(
            `[DownloaderRuntime] Failed to stage optional helper ${helper}:`,
            error.message
          );
        }
      }

      return executable;
    })();
    prepared.set(key, preparation);
    preparation.catch(() => prepared.delete(key));
  }
  return prepared.get(key);
}

module.exports = { SIBLING_HELPERS, prepareDownloaderRuntime };
