const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

let lib;
before(async () => {
  lib = await loadModule("src/lib/languages.js");
});

test("lists every language once, without the old Hebrew code", () => {
  const ids = lib.languageCatalog.map(lang => lang.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, 104);
  assert.ok(ids.includes("he") && !ids.includes("iw"));
});

test("matches system language tags", () => {
  const cases = {
    "ko-KR": "ko",
    "pt-BR": "pt",
    "zh-TW": "zh-TW",
    "zh-Hant-HK": "zh-TW",
    "zh-Hans-SG": "zh-CN",
    zh: "zh-CN",
    "nb-NO": "no",
    "fil-PH": "tl",
    tlh: null,
    "": null,
  };
  for (const [tag, expected] of Object.entries(cases))
    assert.equal(lib.matchLanguage(tag), expected, tag);
});

test("suggests the current, system and English languages without repeats", () => {
  const ids = (...args) => lib.suggestedLanguages(...args).map(lang => lang.id);
  assert.deepEqual(ids("fr", ["ko-KR", "ko", "en-US"]), ["fr", "ko", "en"]);
  assert.deepEqual(ids("en", ["tlh"]), ["en"]);
});

test("searches names and codes, ignoring accents and case", () => {
  const ids = query => lib.searchLanguages(query).map(lang => lang.id);
  assert.deepEqual(ids("turkce"), ["tr"]);
  assert.deepEqual(ids("KOREAN"), ["ko"]);
  assert.deepEqual(ids("한국"), ["ko"]);
  assert.deepEqual(ids("zzzz"), []);
  assert.equal(ids("  ").length, 104);
});
