const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  missingDriveOf,
  wasTerminated,
} = require("../electron/modules/downloads/downloadControl");

test("a helper ended by a shutdown or a signal did not fail", () => {
  assert.equal(wasTerminated(1073807364, null), true);
  assert.equal(wasTerminated(null, "SIGTERM"), true);
});

test("a crash or an error exit is a failure", () => {
  assert.equal(wasTerminated(1, null), false);
  assert.equal(wasTerminated(3221225477, null), false);
  assert.equal(wasTerminated(null, "SIGSEGV"), false);
});

test("an unplugged drive is named before a download starts", () => {
  const unplugged = { windows: true, exists: () => false };
  assert.equal(missingDriveOf("d:\\", unplugged), "D:");
  assert.equal(missingDriveOf("D:\\Games", unplugged), "D:");
  assert.equal(missingDriveOf("D:\\Games", { windows: true, exists: () => true }), null);
});

test("network folders and other systems are left alone", () => {
  assert.equal(
    missingDriveOf("\\\\nas\\games", { windows: true, exists: () => false }),
    null
  );
  assert.equal(
    missingDriveOf("/mnt/games", { windows: false, exists: () => false }),
    null
  );
});
