/**
 * Bounded-concurrency iterative directory size walker.
 *
 * Limits simultaneous libuv filesystem operations so large directory trees
 * do not saturate UV_THREADPOOL_SIZE and stall unrelated main-process I/O,
 * while avoiding deep async recursion stacks.
 */

const fs = require("fs");
const path = require("path");

const DIR_WALK_CONCURRENCY = 8;

/**
 * Walk `directoryPath` iteratively with a hard cap on concurrent FS calls.
 *
 * @param {string} directoryPath
 * @param {object} [options]
 * @param {number} [options.concurrency=8] Max concurrent readdir/lstat calls.
 * @param {boolean} [options.filesOnly=false] Only sum regular files (skips sockets/FIFOs).
 * @param {boolean} [options.throwOnReadDirError=false] Reject on any readdir error.
 * @param {(dirPath: string, error: Error) => void} [options.onReadDirError]
 * @returns {Promise<number>} Total size in bytes.
 */
function calculateDirectorySize(directoryPath, options = {}) {
  const rawConcurrency = options.concurrency ?? DIR_WALK_CONCURRENCY;
  const concurrency = Math.max(
    1,
    Number.isFinite(rawConcurrency) ? Math.floor(rawConcurrency) : DIR_WALK_CONCURRENCY
  );
  const filesOnly = Boolean(options.filesOnly);
  const throwOnReadDirError = Boolean(options.throwOnReadDirError);
  const onReadDirError =
    typeof options.onReadDirError === "function" ? options.onReadDirError : null;

  const pendingDirs = [directoryPath];
  const pendingStats = [];
  let total = 0;
  let active = 0;
  let settled = false;

  return new Promise((resolve, reject) => {
    const finishResolve = () => {
      if (settled) return;
      settled = true;
      resolve(total);
    };

    const finishReject = error => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    const schedule = () => {
      if (settled) return;

      while (
        active < concurrency &&
        (pendingStats.length > 0 || pendingDirs.length > 0)
      ) {
        active++;

        if (pendingStats.length > 0) {
          const entryPath = pendingStats.pop();
          fs.promises
            .lstat(entryPath)
            .then(stats => {
              if (settled || stats.isSymbolicLink()) return;
              if (stats.isDirectory()) {
                pendingDirs.push(entryPath);
              } else if (!filesOnly || stats.isFile()) {
                total += stats.size;
              }
            })
            .catch(() => {})
            .finally(() => {
              active--;
              schedule();
            });
        } else {
          const currentDir = pendingDirs.pop();
          fs.promises
            .readdir(currentDir, { withFileTypes: true })
            .then(entries => {
              if (settled) return;
              for (let i = 0; i < entries.length; i++) {
                const entry = entries[i];
                if (entry.isSymbolicLink()) continue;
                const entryPath = path.join(currentDir, entry.name);
                if (entry.isDirectory()) {
                  pendingDirs.push(entryPath);
                } else if (entry.isFile()) {
                  pendingStats.push(entryPath);
                } else if (!filesOnly) {
                  pendingStats.push(entryPath);
                } else if (
                  !entry.isBlockDevice() &&
                  !entry.isCharacterDevice() &&
                  !entry.isFIFO() &&
                  !entry.isSocket()
                ) {
                  // DT_UNKNOWN on filesystems that omit dirent d_type
                  pendingStats.push(entryPath);
                }
              }
            })
            .catch(error => {
              if (throwOnReadDirError) {
                finishReject(error);
              } else if (onReadDirError) {
                onReadDirError(currentDir, error);
              }
            })
            .finally(() => {
              active--;
              schedule();
            });
        }
      }

      if (
        !settled &&
        active === 0 &&
        pendingStats.length === 0 &&
        pendingDirs.length === 0
      ) {
        finishResolve();
      }
    };

    schedule();
  });
}

module.exports = {
  DIR_WALK_CONCURRENCY,
  calculateDirectorySize,
};
