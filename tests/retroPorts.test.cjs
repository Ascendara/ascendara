const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const JSZip = require("jszip");

const {
  createPorts,
  normalizeRom,
  releaseInfo,
} = require("../electron/modules/retro/ports");
const {
  findGameByExecutable,
  savePortGame,
} = require("../electron/modules/library/launcher-import");
const catalogue = require("../electron/modules/retro/ports-catalogue.json").ports;

const digest = (type, data) => crypto.createHash(type).update(data).digest("hex");

// Not a game: an N64 header with a made-up body, big enough to be considered
function fakeRom(code = "QQ") {
  const rom = Buffer.alloc(8 * 1024 * 1024, 7);
  rom.writeUInt32BE(0x80371240, 0);
  rom.write(code, 0x3c, "latin1");
  return rom;
}

const ROM = fakeRom();
const PORT = {
  id: "demo",
  name: "Demo Port",
  game: "Demo",
  repositoryId: 1,
  repository: "demo/demo",
  asset: "Windows\\.zip$",
  executable: "demo.exe",
  gameCode: "QQ",
  romFile: "demo.z64",
  setup: "ready",
  markers: ["portable.txt"],
  roms: [{ name: "US 1.0", sha1: digest("sha1", ROM) }],
};

async function setup(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "retro-ports-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const settings = { downloadDirectory: path.join(root, "library") };
  const romFolder = path.join(root, "roms");
  fs.mkdirSync(romFolder);
  const server = { files: { "demo.exe": "v1", "data/a.txt": "one" }, tag: "v1" };
  const pack = async () => {
    const zip = new JSZip();
    for (const [name, data] of Object.entries(server.files)) zip.file(name, data);
    return zip.generateAsync({ type: "nodebuffer" });
  };
  const trashed = [];
  const ports = createPorts({
    catalogue: [PORT],
    stateFile: path.join(root, "ports.json"),
    getSettings: () => settings,
    getRomSources: () => ({ files: [], folders: [romFolder] }),
    getRelease: async () => {
      server.archive = await pack();
      return {
        tag_name: server.tag,
        assets: [
          {
            name: "Demo-Windows.zip",
            browser_download_url: "https://github.com/demo/demo/releases/a.zip",
            size: server.archive.length,
            digest: `sha256:${digest("sha256", server.archive)}`,
          },
        ],
      };
    },
    openDownload: async () => ({
      stream: Readable.from([
        server.tamper ? server.tamper(server.archive) : server.archive,
      ]),
      cancel() {},
    }),
    trash: async folder => {
      trashed.push(folder);
      fs.rmSync(folder, { recursive: true });
    },
    library: {
      find: executable => findGameByExecutable(executable, settings)?.record,
      save: details => savePortGame(details, settings),
    },
    platform: "win32",
    ...options,
  });
  const directory = path.join(settings.downloadDirectory, "PC Ports", "Demo Port");
  return {
    ports,
    server,
    trashed,
    romFolder,
    directory,
    settings,
    read: file => fs.readFileSync(path.join(directory, file), "utf8"),
    games: () =>
      JSON.parse(
        fs.readFileSync(path.join(settings.downloadDirectory, "games.json"), "utf8")
      ).games,
    port: () => ports.list().ports[0],
  };
}

test("every ROM byte order is normalized to .z64", () => {
  const original = fakeRom();
  assert.ok(normalizeRom(Buffer.from(original).swap16()).equals(original));
  assert.ok(normalizeRom(Buffer.from(original).swap32()).equals(original));
  assert.equal(normalizeRom(Buffer.alloc(128)), null);
});

test("ROMs are found by content, in any byte order or inside a zip", async t => {
  for (const kind of ["v64", "n64", "zip"]) {
    const { ports, romFolder, port } = await setup(t);
    fs.writeFileSync(path.join(romFolder, "other.z64"), fakeRom("ZZ"));
    let data = Buffer.from(ROM);
    if (kind === "v64") data.swap16();
    if (kind === "n64") data.swap32();
    if (kind === "zip")
      data = await new JSZip().file("inside.z64", data).generateAsync({
        type: "nodebuffer",
        compression: "DEFLATE",
        compressionOptions: { level: 1 },
      });
    fs.writeFileSync(path.join(romFolder, `any name.${kind}`), data);
    await ports.findRoms();
    assert.equal(port().rom?.version, "US 1.0", kind);
    await ports.install("demo");
    assert.ok(
      fs.readFileSync(path.join(port().installed.directory, "demo.z64")).equals(ROM),
      kind
    );
  }
});

test("a modified ROM is refused", async t => {
  const { ports, romFolder, port } = await setup(t);
  const file = path.join(romFolder, "hacked.z64");
  const hacked = Buffer.from(ROM);
  hacked[5000] = 1;
  fs.writeFileSync(file, hacked);
  await ports.findRoms();
  assert.equal(port().rom, null);
  await assert.rejects(ports.chooseRom("demo", file), /can't use this file/);
  await assert.rejects(ports.install("demo"), /ROM first/);
});

test("updating keeps saves and the library entry", async t => {
  const { ports, romFolder, server, directory, read, games, port } = await setup(t);
  fs.writeFileSync(path.join(romFolder, "demo.z64"), ROM);
  await ports.findRoms();
  await ports.install("demo");
  assert.equal(read("demo.exe"), "v1");
  assert.ok(fs.existsSync(path.join(directory, "portable.txt")));
  assert.equal(games()[0].game, "Demo Port");
  assert.equal(port().libraryGame, "Demo Port");

  fs.mkdirSync(path.join(directory, "saves"));
  fs.writeFileSync(path.join(directory, "saves", "slot1"), "progress");
  // The original ROM isn't needed again once the port is installed
  fs.rmSync(path.join(romFolder, "demo.z64"));
  server.tag = "v2";
  server.files["demo.exe"] = "v2";
  await ports.install("demo");
  assert.equal(read("demo.exe"), "v2");
  assert.equal(read("saves/slot1"), "progress");
  assert.equal(port().installed.version, "v2");
  assert.equal(games().length, 1);
  assert.equal(games()[0].version, "v2");
  assert.deepEqual(fs.readdirSync(path.dirname(directory)), ["Demo Port"]);
});

test("a corrupt download leaves the installed version alone", async t => {
  const { ports, romFolder, server, directory, read, port } = await setup(t);
  fs.writeFileSync(path.join(romFolder, "demo.z64"), ROM);
  await ports.findRoms();
  await ports.install("demo");
  server.tag = "v2";
  server.files["demo.exe"] = "v2";
  server.tamper = archive => {
    const copy = Buffer.from(archive);
    copy[40] ^= 1;
    return copy;
  };
  await assert.rejects(ports.install("demo"), /checksum/);
  server.tamper = archive => archive.subarray(1);
  await assert.rejects(ports.install("demo"), /incomplete/);
  assert.equal(read("demo.exe"), "v1");
  assert.equal(port().installed.version, "v1");
  assert.equal(ports.list().job, null);
  assert.deepEqual(fs.readdirSync(path.dirname(directory)), ["Demo Port"]);
});

test("an update that can't replace a file is undone", async t => {
  const { ports, romFolder, server, directory, read, port } = await setup(t);
  fs.writeFileSync(path.join(romFolder, "demo.z64"), ROM);
  await ports.findRoms();
  await ports.install("demo");
  server.tag = "v2";
  // "data" is a folder in the install, and "data/a.txt/x" needs a.txt to be one
  server.files = { "demo.exe": "v2", "data/a.txt/x": "two" };
  await assert.rejects(ports.install("demo"));
  assert.equal(read("demo.exe"), "v1");
  assert.equal(read("data/a.txt"), "one");
  assert.equal(port().installed.version, "v1");
  assert.deepEqual(fs.readdirSync(path.dirname(directory)), ["Demo Port"]);
});

test("uninstalling moves the folder to the bin", async t => {
  const { ports, romFolder, trashed, directory, port } = await setup(t);
  fs.writeFileSync(path.join(romFolder, "demo.z64"), ROM);
  await ports.findRoms();
  await ports.install("demo");
  await ports.uninstall("demo");
  assert.deepEqual(trashed, [directory]);
  assert.equal(port().installed, null);
  assert.ok(fs.existsSync(path.join(romFolder, "demo.z64")));
});

test("only GitHub's Windows download is accepted", () => {
  const release = (name, url) => ({
    tag_name: "v1",
    assets: [{ name, size: 1, browser_download_url: url }],
  });
  assert.throws(() =>
    releaseInfo(PORT, release("Demo-Linux.zip", "https://github.com/a"))
  );
  assert.throws(() =>
    releaseInfo(PORT, release("Demo-Windows.zip", "https://example.com/a.zip"))
  );
});

test("the catalogue picks the right file from real release names", () => {
  const names = {
    zelda64recomp: "Zelda64Recompiled-v1.2.2-Windows.zip",
    shipwright: "SoH-Dewey-Delta-Win64.zip",
    "2ship": "2Ship-Battler-Bravo-Win64.zip",
    starship: "Starship-Barnard-Alfa-Windows.zip",
  };
  const all = [...Object.values(names), "A-Linux.zip", "A-Mac.zip", "A-Switch.zip"];
  for (const port of catalogue) {
    const matches = all.filter(name => new RegExp(port.asset, "i").test(name));
    assert.ok(matches.includes(names[port.id]), port.id);
    assert.ok(!matches.some(name => /^A-/.test(name)), port.id);
    for (const rom of port.roms) assert.match(rom.sha1, /^[a-f0-9]{40}$/);
  }
});
