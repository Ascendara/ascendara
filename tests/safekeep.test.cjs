const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const safekeep = require("../electron/modules/downloads/safekeep");

const sha256 = bytes => crypto.createHash("sha256").update(bytes).digest("hex");

// A minimal but valid installed game: metadata, filemap and dlllist naming the
// online-fix DLLs, plus the files themselves.
function makeGame(root, name, { dll = Buffer.from("steam_api payload"), online = true } = {}) {
  const directory = path.join(root, name);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, `${name}.ascendara.json`),
    JSON.stringify({ game: name, gameID: "1234", version: "1.0", online })
  );
  fs.writeFileSync(path.join(directory, "steam_api64.dll"), dll);
  fs.writeFileSync(path.join(directory, "game.exe"), Buffer.from("exe"));
  fs.writeFileSync(
    path.join(directory, "filemap.ascendara.json"),
    JSON.stringify({
      "steam_api64.dll": { size: dll.length },
      "game.exe": { size: 3 },
    })
  );
  fs.writeFileSync(path.join(directory, "dlllist.txt"), "steam_api64.dll\n");
  return { directory, metadataName: `${name}.ascendara.json` };
}

test("stash then restore brings back a removed online-fix DLL", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "safekeep-"));
  const vault = path.join(root, "vault");
  const dll = Buffer.from("clean steam_api bytes");
  const { directory, metadataName } = makeGame(root, "Test Game", { dll });

  const stashed = await safekeep.stash(directory, metadataName, vault);
  assert.equal(stashed.stashed, 1);

  // Antivirus removes the DLL.
  fs.rmSync(path.join(directory, "steam_api64.dll"));

  const result = await safekeep.restore(directory, metadataName, vault);
  assert.equal(result.restored, 1);
  const restored = fs.readFileSync(path.join(directory, "steam_api64.dll"));
  assert.equal(sha256(restored), sha256(dll));
});

test("restore never overwrites a DLL that is still present", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "safekeep-"));
  const vault = path.join(root, "vault");
  const { directory, metadataName } = makeGame(root, "Present Game");

  await safekeep.stash(directory, metadataName, vault);
  // The user replaced it with their own copy; restore must leave it alone.
  fs.writeFileSync(path.join(directory, "steam_api64.dll"), Buffer.from("user copy here!!"));
  const result = await safekeep.restore(directory, metadataName, vault);
  assert.equal(result.restored, 0);
  assert.equal(
    fs.readFileSync(path.join(directory, "steam_api64.dll"), "utf8"),
    "user copy here!!"
  );
});

test("restore refuses when the release no longer matches the stash", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "safekeep-"));
  const vault = path.join(root, "vault");
  const { directory, metadataName } = makeGame(root, "Changed Game");
  await safekeep.stash(directory, metadataName, vault);
  fs.rmSync(path.join(directory, "steam_api64.dll"));

  // A different version is a different release identity: no manifest for it.
  const info = JSON.parse(fs.readFileSync(path.join(directory, metadataName), "utf8"));
  info.version = "2.0";
  fs.writeFileSync(path.join(directory, metadataName), JSON.stringify(info));

  await assert.rejects(() => safekeep.restore(directory, metadataName, vault), /no safekept copy/i);
});

test("stash rejects for an install with no DLL list (caller treats as best-effort)", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "safekeep-"));
  const vault = path.join(root, "vault");
  const directory = path.join(root, "Plain Game");
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, "Plain Game.ascendara.json"),
    JSON.stringify({ game: "Plain Game", gameID: "99", version: "1.0", online: false })
  );
  fs.writeFileSync(path.join(directory, "game.exe"), Buffer.from("exe"));
  fs.writeFileSync(
    path.join(directory, "filemap.ascendara.json"),
    JSON.stringify({ "game.exe": { size: 3 } })
  );
  // No dlllist.txt: a normal game with nothing to safekeep.
  await assert.rejects(() => safekeep.stash(directory, "Plain Game.ascendara.json", vault));
  assert.equal(fs.existsSync(vault), false);
});
