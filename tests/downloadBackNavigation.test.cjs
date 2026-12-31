const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const downloadSource = fs.readFileSync(
  path.join(__dirname, "../src/pages/Download.jsx"),
  "utf8"
);

test("Download page never calls window.history.replaceState directly", () => {
  // Raw history.replaceState({}, ..., location.pathname) wipes React Router's
  // { idx, key, usr } state and strips the HashRouter fragment, leaving
  // window.history.state.idx as undefined/NaN so handleBack() always falls
  // back to "/" instead of returning to the previous page (e.g. /search).
  assert.doesNotMatch(
    downloadSource,
    /window\.history\.replaceState\s*\(/,
    "Download.jsx must not clobber React Router history state with raw window.history.replaceState"
  );
});

test("Download page handleBack uses navigate(-1) when history has a prior entry", () => {
  const start = downloadSource.indexOf("const handleBack = () => {");
  assert.notEqual(start, -1, "missing handleBack in Download.jsx");
  const end = downloadSource.indexOf("};", start);
  assert.notEqual(end, -1, "missing end of handleBack in Download.jsx");
  const body = downloadSource.slice(start, end);

  assert.match(body, /window\.history\.state\.idx\s*>\s*0/);
  assert.match(body, /navigate\(-1\)/);
  assert.match(body, /navigate\("\/"\)/);
});
