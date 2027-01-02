const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");

const rootDir = path.resolve(__dirname, "..");
const readSource = relPath => fs.readFileSync(path.join(rootDir, relPath), "utf8");
const readLanguage = code => JSON.parse(readSource(`src/translations/${code}.json`));
const translate = language => key =>
  key.split(".").reduce((value, part) => value?.[part], language) ?? key;

const loadSearch = () => loadModule("src/lib/settingsSearch.js");
const loadData = () => loadModule("src/lib/settingsSearchData.js");

async function buildIndex({ platform = "windows", code = "en", hidden = [] } = {}) {
  const { buildSettingsIndex } = await loadSearch();
  const { settingsSectionCategories } = await loadData();
  const t = translate(readLanguage(code));
  const categories = Object.values(settingsSectionCategories)
    .filter(id => !hidden.includes(id))
    .map(id => ({ id, title: t(`settings.categories.${id}.title`) }));
  return buildSettingsIndex({ t, categories, platform });
}

test("every setting label and platform entry is real", async () => {
  const { settingsLabelKeys, settingsPlatforms, settingsSearchData } = await loadData();
  const ids = new Set(settingsSearchData.map(setting => setting.id));
  assert.equal(ids.size, settingsSearchData.length, "ids are unique");

  const t = translate(readLanguage("en"));
  for (const [id, keys] of Object.entries(settingsLabelKeys)) {
    assert.ok(ids.has(id), `unknown setting ${id}`);
    for (const key of keys) {
      assert.notEqual(t(key), key, `${key} is missing from en.json`);
      assert.doesNotMatch(t(key), /<\w|\{\{/, `${key} is not plain text`);
    }
  }
  for (const id of Object.keys(settingsPlatforms)) {
    assert.ok(ids.has(id), `unknown setting ${id}`);
  }
});

test("every result points at an element on the Preferences page", async () => {
  const { settingsSearchData } = await loadData();
  const source = [
    "src/pages/Settings.jsx",
    "src/components/DebridSettings.jsx",
    "src/components/GameIndexManager.jsx",
    "src/components/NotificationSoundSettings.jsx",
  ]
    .map(readSource)
    .join("\n");
  for (const { id, scrollTo } of settingsSearchData) {
    assert.ok(
      source.includes(`id="${scrollTo}"`) ||
        source.includes(`categoryProps("${scrollTo}")`),
      `${id} scrolls to a missing #${scrollTo}`
    );
  }
});

test("search ranks titles first and needs every word to match", async () => {
  const { searchSettings } = await loadSearch();
  const index = await buildIndex();
  const find = query => searchSettings(index, query).map(result => result.id);

  assert.equal(find("download threads")[0], "download-threads");
  assert.equal(find("  LIMIT download ")[0], "download-limit");
  assert.ok(find("vpn").includes("torrent-bind-interface"));
  assert.deepEqual(find("theme zzzz"), []);
  assert.deepEqual(find("   "), []);
});

test("settings that don't exist on this platform are left out", async () => {
  const ids = async options => (await buildIndex(options)).map(result => result.id);

  const windows = await ids({ hidden: ["compatibility"] });
  assert.ok(windows.includes("safekeep"));
  assert.ok(!windows.includes("compatibility-layer"));

  const linux = await ids({ platform: "linux" });
  assert.ok(linux.includes("compatibility-layer"));
  assert.ok(linux.includes("auto-create-shortcuts"));
  assert.ok(!linux.includes("safekeep"));

  const mac = await ids({ platform: "mac" });
  assert.ok(!mac.includes("auto-create-shortcuts"));
});

test("search works in the chosen language, without accents, and in English", async () => {
  const { searchSettings } = await loadSearch();
  const index = await buildIndex({ code: "es" });
  const setting = index.find(result => result.id === "download-threads");
  const plain = setting.title.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

  for (const query of [setting.title, plain, "download threads"]) {
    assert.ok(
      searchSettings(index, query).some(result => result.id === "download-threads"),
      query
    );
  }
});
