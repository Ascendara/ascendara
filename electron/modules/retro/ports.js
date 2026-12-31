/**
 * PC ports: native PC versions of console games, made by their developers from
 * the original game. A port ships without any game data, so the player's own
 * ROM is checked against the versions the port supports and copied beside it.
 * Ascendara never downloads ROMs.
 */
const fs = require("fs-extra");
const path = require("path");
const crypto = require("crypto");
const { pipeline } = require("stream/promises");
const { Transform } = require("stream");
const unzipper = require("unzipper");

const ROM_TYPES = new Set([".z64", ".n64", ".v64"]);
const MIN_ROM = 8 * 1024 * 1024;
const MAX_ROM = 64 * 1024 * 1024;
const MAX_DOWNLOAD = 1024 * 1024 * 1024;
const MAX_EXTRACTED = 4 * 1024 * 1024 * 1024;
const RELEASE_TTL = 60 * 60 * 1000;

/** Puts an N64 ROM in .z64 byte order, in place. Returns null if it isn't one. */
function normalizeRom(buffer) {
  if (buffer.length < 64 || buffer.length % 4) return null;
  const magic = buffer.readUInt32BE(0);
  if (magic === 0x80371240) return buffer;
  if (magic === 0x37804012) return buffer.swap16();
  if (magic === 0x40123780) return buffer.swap32();
  return null;
}

async function readHead(stream) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= 64) break;
  }
  return Buffer.concat(chunks).subarray(0, 64);
}

async function zipRoms(file) {
  const archive = await unzipper.Open.file(file);
  return archive.files.filter(
    entry =>
      ROM_TYPES.has(path.extname(entry.path).toLowerCase()) &&
      entry.uncompressedSize >= MIN_ROM &&
      entry.uncompressedSize <= MAX_ROM
  );
}

/**
 * Lists the N64 ROMs in a file: the file itself, or those inside a .zip.
 * Only reads the header, so a big collection stays quick to look through.
 */
async function openRoms(file) {
  const type = path.extname(file).toLowerCase();
  const describe = (head, entry, read) => {
    const header = normalizeRom(Buffer.from(head));
    return header && { entry, gameCode: header.toString("latin1", 0x3c, 0x3e), read };
  };
  if (type === ".zip") {
    const roms = [];
    for (const entry of await zipRoms(file))
      roms.push(
        describe(await readHead(entry.stream()), entry.path, () => entry.buffer())
      );
    return roms.filter(Boolean);
  }
  const { size } = await fs.stat(file);
  if (!ROM_TYPES.has(type) || size < MIN_ROM || size > MAX_ROM) return [];
  const head = await readHead(fs.createReadStream(file, { end: 63 }));
  return [describe(head, undefined, () => fs.readFile(file))].filter(Boolean);
}

const sha1 = buffer => crypto.createHash("sha1").update(buffer).digest("hex");

async function readRom({ path: file, entry }) {
  const rom = (await openRoms(file)).find(candidate => candidate.entry === entry);
  const data = rom && normalizeRom(await rom.read());
  if (!data) throw new Error("This file is not an N64 ROM");
  return data;
}

/** Picks the Windows download from a GitHub release. */
function releaseInfo(port, release) {
  const pattern = new RegExp(port.asset, "i");
  const asset = release?.assets?.find(item => pattern.test(item.name));
  if (!asset || typeof release.tag_name !== "string")
    throw new Error(`${port.name} has no Windows download in its latest release`);
  const url = new URL(asset.browser_download_url);
  if (url.protocol !== "https:" || url.hostname !== "github.com")
    throw new Error("Unexpected download address");
  const digest = /^sha256:([a-f0-9]{64})$/i.exec(asset.digest || "");
  return {
    version: release.tag_name,
    url: url.href,
    size: asset.size,
    sha256: digest ? digest[1].toLowerCase() : null,
  };
}

/**
 * Runs a task for each item, several at once: ports can hold 20,000 small files.
 * Every task that started has finished by the time this returns or throws.
 */
async function forEachFile(items, task) {
  let next = 0;
  let failure = null;
  const worker = async () => {
    while (next < items.length && !failure) {
      try {
        await task(items[next++]);
      } catch (error) {
        failure ||= error;
      }
    }
  };
  await Promise.all(Array.from({ length: 16 }, worker));
  if (failure) throw failure;
}

/** Unpacks a port's .zip, leaving out debug symbols players don't need. */
async function extractPort(archive, destination, onProgress = () => {}) {
  const root = path.resolve(destination);
  const directory = await unzipper.Open.file(archive);
  const files = directory.files.filter(
    entry => entry.type !== "Directory" && !/\.pdb$/i.test(entry.path)
  );
  if (files.reduce((sum, entry) => sum + entry.uncompressedSize, 0) > MAX_EXTRACTED)
    throw new Error("The download is larger than expected");
  const extracted = [];
  await forEachFile(files, async entry => {
    const target = path.resolve(root, entry.path);
    if (!target.startsWith(root + path.sep))
      throw new Error("The download contains an unsafe file path");
    await fs.ensureDir(path.dirname(target));
    await pipeline(entry.stream(), fs.createWriteStream(target));
    extracted.push(path.relative(root, target));
    onProgress(extracted.length / files.length);
  });
  return extracted;
}

/**
 * Moves new files over an install. Anything else there, such as saves, settings
 * and mods, stays. If a file can't be replaced, every change is undone.
 */
async function applyFiles(files, source, destination, backup) {
  if (!(await fs.pathExists(destination))) {
    await fs.rename(source, destination);
    return;
  }
  const done = [];
  try {
    await forEachFile(files, async file => {
      const target = path.join(destination, file);
      const saved = path.join(backup, file);
      const step = { target, saved, replaced: await fs.pathExists(target) };
      if (step.replaced) await fs.move(target, saved);
      done.push(step);
      await fs.move(path.join(source, file), target);
    });
  } catch (error) {
    for (const step of done.reverse()) {
      await fs.remove(step.target);
      if (step.replaced) await fs.move(step.saved, step.target);
    }
    throw error;
  }
}

function createPorts({
  catalogue = require("./ports-catalogue.json").ports,
  stateFile,
  getSettings,
  getRomSources = () => ({ files: [], folders: [] }),
  publish = () => {},
  getRelease,
  openDownload,
  trash,
  library,
  platform = process.platform,
}) {
  const supported = platform === "win32";
  const releases = new Map();
  const known = new Map(); // file -> { stamp, roms: [{ entry, sha1 }] }
  let job = null;
  let searching = null;
  let state = { installed: {}, roms: {} };
  try {
    if (fs.existsSync(stateFile)) state = { ...state, ...fs.readJsonSync(stateFile) };
  } catch (error) {
    console.warn("[Retro] PC ports list could not be read:", error.message);
    fs.copySync(stateFile, `${stateFile}.damaged`);
  }

  const persist = () => {
    fs.writeJsonSync(`${stateFile}.tmp`, state);
    fs.renameSync(`${stateFile}.tmp`, stateFile);
  };
  const requirePort = id => {
    if (!supported) throw new Error("PC ports are only available on Windows for now");
    const port = catalogue.find(entry => entry.id === id);
    if (!port) throw new Error("Unknown PC port");
    return port;
  };
  const requireInstalled = id => {
    const installed = state.installed[id];
    if (!installed) throw new Error("This port is not installed");
    return installed;
  };
  const executableOf = (port, installed) =>
    path.join(installed.directory, port.executable);

  function list() {
    return {
      supported,
      job,
      searching: !!searching,
      ports: catalogue.map(port => {
        const installed = state.installed[port.id];
        const executable = installed && executableOf(port, installed);
        const rom = state.roms[port.id];
        const release = releases.get(port.id);
        return {
          id: port.id,
          name: port.name,
          game: port.game,
          setup: port.setup,
          website: `https://github.com/${port.repository}`,
          romVersions: [...new Set(port.roms.map(entry => entry.name))],
          rom: rom && fs.existsSync(rom.path) ? rom : null,
          latest: release?.info
            ? { version: release.info.version, size: release.info.size }
            : null,
          installed: installed
            ? { ...installed, executable, missing: !fs.existsSync(executable) }
            : null,
          libraryGame: installed ? library.find(executable)?.game || null : null,
        };
      }),
    };
  }

  async function latest(port, fresh = false) {
    const cached = releases.get(port.id);
    if (!fresh && cached && Date.now() - cached.at < RELEASE_TTL) return cached.info;
    const info = releaseInfo(port, await getRelease(port.repositoryId));
    releases.set(port.id, { at: Date.now(), info });
    return info;
  }

  async function check() {
    if (!supported) return;
    const results = await Promise.allSettled(catalogue.map(port => latest(port)));
    publish();
    const failed = results.find(result => result.status === "rejected");
    if (failed && !releases.size) throw failed.reason;
  }

  /** Checks a file against one port, or every port, and returns the matches. */
  async function matchRom(file, ports) {
    const stat = await fs.stat(file);
    const stamp = `${stat.size}:${stat.mtimeMs}`;
    if (known.get(file)?.stamp !== stamp) known.set(file, { stamp, roms: [] });
    const cache = known.get(file).roms;
    const matches = [];
    for (const rom of await openRoms(file)) {
      const wanted = ports.filter(port => port.gameCode === rom.gameCode);
      if (!wanted.length) continue;
      let hashed = cache.find(item => item.entry === rom.entry);
      if (!hashed) {
        hashed = { entry: rom.entry, sha1: sha1(normalizeRom(await rom.read())) };
        cache.push(hashed);
      }
      for (const port of wanted) {
        const version = port.roms.find(item => item.sha1 === hashed.sha1);
        if (version)
          matches.push({
            id: port.id,
            rom: { path: file, entry: rom.entry, version: version.name },
          });
      }
    }
    return matches;
  }

  /** Looks through the player's N64 games for ROMs the ports can use. */
  function findRoms() {
    if (!supported) return Promise.resolve(0);
    searching ||= (async () => {
      publish();
      const { files, folders } = getRomSources();
      const candidates = new Set(files);
      const walk = async (directory, depth = 0) => {
        const entries = await fs
          .readdir(directory, { withFileTypes: true })
          .catch(() => []);
        for (const entry of entries) {
          const file = path.join(directory, entry.name);
          if (entry.isDirectory() && depth < 8) await walk(file, depth + 1);
          else if (entry.isFile()) candidates.add(file);
        }
      };
      for (const folder of folders) await walk(folder);
      const missing = () =>
        catalogue.filter(
          port => !state.roms[port.id] || !fs.existsSync(state.roms[port.id].path)
        );
      for (const file of candidates) {
        const type = path.extname(file).toLowerCase();
        if (!ROM_TYPES.has(type) && type !== ".zip") continue;
        const ports = missing();
        if (!ports.length) break;
        try {
          for (const { id, rom } of await matchRom(file, ports)) state.roms[id] ||= rom;
        } catch (error) {
          console.warn(`[Retro] Could not check ${file}:`, error.message);
        }
      }
      persist();
    })().finally(() => {
      searching = null;
      publish();
    });
    return searching;
  }

  async function chooseRom(id, file) {
    const port = requirePort(id);
    if (typeof file !== "string" || !path.isAbsolute(file))
      throw new Error("Choose a ROM file");
    const [match] = await matchRom(file, [port]);
    if (!match)
      throw new Error(
        `${port.name} can't use this file. It needs an unmodified N64 ROM of ${port.game}: ${[...new Set(port.roms.map(entry => entry.name))].join(", ")}.`
      );
    // One ROM can suit several ports, so offer it to the others as well
    for (const other of await matchRom(file, catalogue))
      if (!state.roms[other.id] || !fs.existsSync(state.roms[other.id].path))
        state.roms[other.id] = other.rom;
    state.roms[id] = match.rom;
    persist();
    publish();
  }

  async function requireClosed(executable) {
    if (!(await fs.pathExists(executable))) return;
    // Windows won't open a running program for writing
    try {
      await fs.close(await fs.open(executable, "r+"));
    } catch {
      throw new Error("Close the game before changing its installation");
    }
  }

  // Shows progress a few times a second, however often it changes
  let published = 0;
  const report = progress => {
    job = { ...job, progress };
    if (Date.now() - published < 250) return;
    published = Date.now();
    publish({ job });
  };

  async function download(info, target) {
    const { stream, cancel } = await openDownload(info.url);
    const hash = crypto.createHash("sha256");
    let received = 0;
    let timer;
    const watch = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => cancel(new Error("The download stopped responding")),
        60000
      );
    };
    watch();
    const meter = new Transform({
      transform(chunk, _encoding, done) {
        watch();
        received += chunk.length;
        if (received > Math.min(info.size, MAX_DOWNLOAD))
          return done(new Error("The download is larger than expected"));
        hash.update(chunk);
        report(received / info.size);
        done(null, chunk);
      },
    });
    try {
      await pipeline(stream, meter, fs.createWriteStream(target));
    } finally {
      clearTimeout(timer);
    }
    if (received !== info.size) throw new Error("The download is incomplete. Try again.");
    if (info.sha256 && hash.digest("hex") !== info.sha256)
      throw new Error("The download doesn't match its checksum. Try again.");
  }

  async function runJob(id, phase, callback) {
    if (job) throw new Error("Wait for the current port to finish");
    job = { id, phase, progress: 0 };
    publish();
    try {
      return await callback();
    } finally {
      job = null;
      publish();
    }
  }

  /** Installs a port, or updates it in place. */
  function install(id) {
    const port = requirePort(id);
    return runJob(id, "downloading", async () => {
      const previous = state.installed[id];
      const { downloadDirectory } = getSettings();
      if (!previous && !downloadDirectory)
        throw new Error("Choose a download folder in Settings first");
      const directory =
        previous?.directory || path.join(downloadDirectory, "PC Ports", port.name);
      const executable = path.join(directory, port.executable);
      await requireClosed(executable);

      // An update can reuse the ROM that was copied in when it was installed
      const romTarget = path.join(directory, port.romFile);
      const needsRom = !previous || !(await fs.pathExists(romTarget));
      const source = state.roms[id];
      let rom = null;
      if (needsRom && source && (await fs.pathExists(source.path))) {
        rom = await readRom(source);
        if (!port.roms.some(entry => entry.sha1 === sha1(rom)))
          throw new Error("The ROM has changed since it was checked. Choose it again.");
      } else if (!previous) throw new Error(`Choose your ${port.game} ROM first`);

      const info = await latest(port, true);
      await fs.ensureDir(path.dirname(directory));
      // Beside the install, so files move into place without being copied
      const work = await fs.mkdtemp(path.join(path.dirname(directory), ".installing-"));
      let restored = true;
      try {
        const archive = path.join(work, "download.zip");
        await download(info, archive);
        job = { id, phase: "installing", progress: 0 };
        publish();
        const staging = path.join(work, "files");
        const files = await extractPort(archive, staging, report);
        if (!files.some(file => file.toLowerCase() === port.executable.toLowerCase()))
          throw new Error(`${port.executable} is missing from the download`);
        for (const marker of port.markers || []) {
          await fs.writeFile(path.join(staging, marker), "");
          files.push(marker);
        }
        if (rom) {
          await fs.writeFile(path.join(staging, port.romFile), rom);
          files.push(port.romFile);
        }
        restored = false;
        await applyFiles(files, staging, directory, path.join(work, "previous"));
        restored = true;
      } finally {
        // Keep the old files if an update could be neither finished nor undone
        const keep = !restored && (await fs.pathExists(path.join(work, "previous")));
        if (!keep || (await isEmptyTree(path.join(work, "previous"))))
          await fs.remove(work).catch(() => {});
      }
      state.installed[id] = {
        version: info.version,
        directory,
        installedAt: previous?.installedAt || Date.now(),
      };
      persist();
      try {
        library.save({ game: port.name, version: info.version, executable });
      } catch (error) {
        return { version: info.version, libraryError: error.message };
      }
      return { version: info.version };
    });
  }

  function addToLibrary(id) {
    const port = requirePort(id);
    const installed = requireInstalled(id);
    library.save({
      game: port.name,
      version: installed.version,
      executable: executableOf(port, installed),
    });
    publish();
  }

  /** Moves the port's folder, saves included, to the Recycle Bin. */
  function uninstall(id) {
    const port = requirePort(id);
    const installed = requireInstalled(id);
    return runJob(id, "removing", async () => {
      await requireClosed(executableOf(port, installed));
      if (await fs.pathExists(installed.directory)) await trash(installed.directory);
      delete state.installed[id];
      persist();
    });
  }

  const folder = id => requireInstalled(requirePort(id).id).directory;

  return {
    list,
    check,
    findRoms,
    chooseRom,
    install,
    uninstall,
    addToLibrary,
    folder,
  };
}

async function isEmptyTree(directory) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true }))
    if (!entry.isDirectory() || !(await isEmptyTree(path.join(directory, entry.name))))
      return false;
  return true;
}

module.exports = { createPorts, normalizeRom, releaseInfo, extractPort, applyFiles };
