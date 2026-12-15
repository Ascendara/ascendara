const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { findGameExecutable } = require("../electron/modules/downloads/executableScan");

function release(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ascendara-exe-scan-"));
  for (const [name, bytes] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), bytes);
  }
  return root;
}

const elf = size => Buffer.concat([Buffer.from("\x7fELF", "latin1"), Buffer.alloc(size)]);

test("Linux prefers a native build's launch script, then its program", () => {
  const root = release({
    "game/PapersPlease": elf(4096),
    "game/libsteam_api.so": elf(8192),
    LICENSE: "text",
    "support/postinst.sh": "#!/bin/sh",
    "PapersPlease.exe": Buffer.alloc(64),
  });
  assert.equal(
    findGameExecutable(root, "linux"),
    path.join(root, "game", "PapersPlease")
  );
  fs.writeFileSync(path.join(root, "start.sh"), "#!/bin/sh");
  assert.equal(findGameExecutable(root, "linux"), path.join(root, "start.sh"));
  assert.equal(findGameExecutable(root, "win32"), path.join(root, "PapersPlease.exe"));
  fs.rmSync(root, { recursive: true });
});

test("Linux falls back to the .exe of a Windows build", () => {
  const root = release({
    "Game.exe": Buffer.alloc(64),
    "unins000.exe": Buffer.alloc(128),
  });
  assert.equal(findGameExecutable(root, "linux"), path.join(root, "Game.exe"));
  fs.rmSync(root, { recursive: true });
});

test("macOS prefers a .app bundle", () => {
  const root = release({
    "Papers Please.app/Contents/MacOS/PapersPlease": Buffer.alloc(64),
    "PapersPlease.exe": Buffer.alloc(64),
  });
  assert.equal(findGameExecutable(root, "darwin"), path.join(root, "Papers Please.app"));
  assert.equal(findGameExecutable(root, "win32"), path.join(root, "PapersPlease.exe"));
  fs.rmSync(root, { recursive: true });
});

test("Linux skips setup scripts", () => {
  const root = release({ "install.sh": "#!/bin/sh", "game.x86_64": elf(64) });
  assert.equal(findGameExecutable(root, "linux"), path.join(root, "game.x86_64"));
  fs.rmSync(root, { recursive: true });
});
