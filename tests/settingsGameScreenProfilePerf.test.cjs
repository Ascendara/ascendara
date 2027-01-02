const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { act } = require("react");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const rootDir = path.resolve(__dirname, "..");

const readSource = relPath => fs.readFileSync(path.join(rootDir, relPath), "utf8");

async function loadUseGameSessionWithStub({ isRunning = true } = {}) {
  const source = readSource("src/hooks/useGameSession.js")
    .replace(
      /^import \{ useCallback, useEffect, useState \} from "react";$/m,
      "const { useCallback, useEffect, useState } = globalThis.__perfTestReact;"
    )
    .replace(
      /^import \{ useGameRunning \} from "\.\/useGameRunning";$/m,
      "const useGameRunning = () => globalThis.__perfTestIsRunning;"
    );

  globalThis.__perfTestReact = React;
  globalThis.__perfTestIsRunning = isRunning;

  const url = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}#session-${Date.now()}-${Math.random()}`;
  return import(url);
}

// ---------------------------------------------------------------------------
// 1. Settings: Lazy category mounting, deep-link resolution & downloader check
// ---------------------------------------------------------------------------

test("resolveSettingsJumpCategory maps every search entry and deep-link target", async () => {
  const { settingsSearchData, settingsSectionCategories, resolveSettingsJumpCategory } =
    await loadModule("src/lib/settingsSearchData.js");

  for (const entry of settingsSearchData) {
    if (!entry.scrollTo) continue;
    const expected = settingsSectionCategories[entry.section];
    assert.ok(expected, `missing category mapping for section ${entry.section}`);
    assert.equal(
      resolveSettingsJumpCategory(entry.scrollTo),
      expected,
      `scrollTo="${entry.scrollTo}" should resolve to "${expected}"`
    );
  }

  // External deep links that omit explicit category
  assert.equal(resolveSettingsJumpCategory("torrent-downloads"), "downloads");
  assert.equal(resolveSettingsJumpCategory("debrid-services"), "debrid");
  assert.equal(
    resolveSettingsJumpCategory("game-index", undefined, ["general", "game-index"]),
    "game-index"
  );
  assert.equal(
    resolveSettingsJumpCategory("plugins", undefined, ["general", "plugins"]),
    "plugins"
  );

  // Explicit category wins when provided
  assert.equal(resolveSettingsJumpCategory("custom-id", "advanced"), "advanced");
  assert.equal(resolveSettingsJumpCategory("nonexistent-id"), null);
});

test("Settings mounts only active category and avoids duplicate getGames() mount check", () => {
  const settingsSrc = readSource("src/pages/Settings.jsx");

  assert.doesNotMatch(
    settingsSrc,
    /hidden=\{!active\}/,
    "SettingsCategory must unmount inactive categories instead of hiding them"
  );
  assert.doesNotMatch(
    settingsSrc,
    /window\.electron\.getGames\(\)/,
    "Settings should use lightweight getDownloads() instead of full getGames()"
  );
  assert.doesNotMatch(
    settingsSrc,
    /const interval = setTimeout\([\s\S]*?clearInterval\(interval\)/,
    "buggy clearInterval on setTimeout handle must not reappear"
  );
});

// ---------------------------------------------------------------------------
// 2. GameScreen & useGameSession: 1 Hz tick isolation, caches, deferred mods, UMU
// ---------------------------------------------------------------------------

test("useGameSession does not re-render parent at 1 Hz while leaf timer ticks cleanly", async () => {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>");
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT;

  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const startTime = 1_700_000_000_000;
  let fakeNow = startTime;
  const realDateNow = Date.now;
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;

  const intervals = new Map();
  let nextIntervalId = 1;

  Date.now = () => fakeNow;
  globalThis.setInterval = (fn, ms) => {
    const id = nextIntervalId++;
    intervals.set(id, { fn, ms });
    return id;
  };
  globalThis.clearInterval = id => {
    intervals.delete(id);
  };

  dom.window.electron = {
    getRunningGameSessions: async () => [
      { name: "Elden Ring", sessionId: "sess-1", startedAt: startTime },
    ],
    stopGame: async () => ({ stopped: true }),
  };

  let root = null;
  try {
    const { useGameSession, useSessionElapsedMs, formatSessionTime } =
      await loadUseGameSessionWithStub({ isRunning: true });

    assert.equal(formatSessionTime(0), "0:00");
    assert.equal(formatSessionTime(65_000), "1:05");
    assert.equal(formatSessionTime(3_723_000), "1:02:03");

    let parentRenders = 0;
    let leafRenders = 0;
    let inactiveLeafRenders = 0;

    function TimerLeaf({ startedAt, active = true }) {
      if (active) leafRenders += 1;
      else inactiveLeafRenders += 1;
      const elapsedMs = useSessionElapsedMs(startedAt, active);
      return React.createElement(
        "span",
        { "data-testid": active ? "active-timer" : "inactive-timer" },
        formatSessionTime(elapsedMs)
      );
    }

    function FakeGameScreen() {
      parentRenders += 1;
      const session = useGameSession("Elden Ring");
      return React.createElement(
        "div",
        null,
        React.createElement(TimerLeaf, { startedAt: session.startedAt, active: true }),
        React.createElement(TimerLeaf, { startedAt: session.startedAt, active: false })
      );
    }

    const container = dom.window.document.getElementById("root");
    root = createRoot(container);

    await act(async () => {
      root.render(React.createElement(FakeGameScreen));
      await Promise.resolve();
      await Promise.resolve();
    });

    const parentRendersAfterSessionLoaded = parentRenders;
    const inactiveRendersAfterMount = inactiveLeafRenders;
    // Exactly one interval should be active (from the active TimerLeaf only, not useGameSession or inactive dialog)
    assert.equal(intervals.size, 1, "only the active timer leaf should hold an interval");

    // Simulate 10 seconds of gameplay
    for (let sec = 1; sec <= 10; sec++) {
      fakeNow += 1000;
      await act(async () => {
        for (const { fn } of [...intervals.values()]) fn();
      });
    }

    assert.equal(
      parentRenders,
      parentRendersAfterSessionLoaded,
      "parent GameScreen must experience 0 re-renders across 10s of active session"
    );
    assert.equal(
      inactiveLeafRenders,
      inactiveRendersAfterMount,
      "inactive stop-dialog timer must not tick while closed"
    );
    assert.ok(leafRenders >= 10, "active timer leaf should tick once per second");
    assert.equal(
      container.querySelector("[data-testid='active-timer']").textContent,
      "0:10"
    );
    assert.equal(
      container.querySelector("[data-testid='inactive-timer']").textContent,
      "0:00"
    );

    await act(async () => {
      root.unmount();
    });
    assert.equal(intervals.size, 0, "unmounting must clear the timer interval");
  } finally {
    Date.now = realDateNow;
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    delete globalThis.__perfTestReact;
    delete globalThis.__perfTestIsRunning;
  }
});

test("GameScreen and Big Picture consume isolated session timer and defer Nexus Mods", () => {
  const gameScreenSrc = readSource("src/pages/GameScreen.jsx");
  const bigPictureSrc = readSource("src/pages/big-picture/InstalledGameDetailsView.jsx");

  assert.doesNotMatch(gameScreenSrc, /gameSession\.elapsedMs/);
  assert.doesNotMatch(bigPictureSrc, /gameSession\.elapsedMs/);

  const nexusCallMatch = gameScreenSrc.match(
    /const nexusMods = useNexusMods\([\s\S]*?\);/
  );
  assert.ok(nexusCallMatch, "useNexusMods call missing");
  assert.match(nexusCallMatch[0], /activeTab === "extras"/);
});

// ---------------------------------------------------------------------------
// 3. Profile: Cache-first + bounded concurrent progressive cover loading
// ---------------------------------------------------------------------------

test("Profile cover loader serves cache hits immediately and loads uncached covers concurrently in progressive batches", async () => {
  const { getCachedProfileCovers, createProfileCoverLoader } = await loadModule(
    "src/lib/profileCoverLoader.js"
  );

  const cache = new Map([
    ["Game 1", "data:image/jpeg;base64,CACHED_1"],
    ["Game 3", "data:image/jpeg;base64,CACHED_3"],
  ]);

  const games = Array.from({ length: 18 }, (_, i) => ({
    game: `Game ${i + 1}`,
    playTime: 3600 - i * 10,
  }));

  const { cached, missing } = getCachedProfileCovers(games, cache);
  assert.deepEqual(cached, {
    "Game 1": "data:image/jpeg;base64,CACHED_1",
    "Game 3": "data:image/jpeg;base64,CACHED_3",
  });
  assert.equal(missing.length, 16);
  assert.equal(missing[0], "Game 2");
  assert.equal(missing[1], "Game 4");

  let active = 0;
  let maxConcurrent = 0;
  const fetchedIds = [];
  const batches = [];

  const loader = createProfileCoverLoader({
    cache,
    concurrency: 6,
    fetchImage: async gameId => {
      active += 1;
      maxConcurrent = Math.max(maxConcurrent, active);
      fetchedIds.push(gameId);
      await new Promise(resolve => setTimeout(resolve, 5));
      active -= 1;
      return `IMG_${gameId}`;
    },
    onBatch: batch => {
      batches.push(batch);
    },
  });

  // Enqueue both already-cached and missing IDs (plus duplicates)
  loader.enqueue(["Game 1", ...missing, "Game 2"]);

  // Wait for all fetches and microtask flushes
  await new Promise(resolve => setTimeout(resolve, 80));

  assert.equal(fetchedIds.length, 16, "cached games and duplicates must not trigger IPC");
  assert.ok(
    maxConcurrent > 1 && maxConcurrent <= 6,
    `expected bounded concurrency in (1, 6], got ${maxConcurrent}`
  );
  assert.ok(
    batches.length >= 2,
    `expected progressive batch updates before all covers finish, got ${batches.length}`
  );

  // Cache should now contain all fetched covers without clobbering pre-cached entries
  assert.equal(cache.get("Game 1"), "data:image/jpeg;base64,CACHED_1");
  assert.equal(cache.get("Game 2"), "data:image/jpeg;base64,IMG_Game 2");
  assert.equal(cache.get("Game 18"), "data:image/jpeg;base64,IMG_Game 18");
});

test("Profile cover loader cancel() stops queued fetches and suppresses late state updates", async () => {
  const { createProfileCoverLoader } = await loadModule("src/lib/profileCoverLoader.js");

  const cache = new Map();
  const resolvers = [];
  const batches = [];
  const started = [];

  const loader = createProfileCoverLoader({
    cache,
    concurrency: 2,
    fetchImage: gameId => {
      started.push(gameId);
      return new Promise(resolve => resolvers.push(() => resolve(`B64_${gameId}`)));
    },
    onBatch: batch => batches.push(batch),
  });

  loader.enqueue(["G1", "G2", "G3", "G4"]);
  await Promise.resolve();

  // Only first 2 should have started due to concurrency=2
  assert.deepEqual(started, ["G1", "G2"]);

  loader.cancel();
  for (const resolve of resolvers) resolve();
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.deepEqual(started, ["G1", "G2"], "queued items must not start after cancel");
  assert.equal(batches.length, 0, "cancelled loader must not emit late batches");
  assert.equal(cache.size, 0, "cancelled loader must not mutate cache");
});

test("Profile.jsx fetches grid covers first for shared gameImageCache and removes sequential waterfall", () => {
  const profileSrc = readSource("src/pages/Profile.jsx");

  assert.match(
    profileSrc,
    /window\.electron\.getGameImage\(GameId,\s*"grid"\)/,
    "Profile must request grid covers first so shared gameImageCache is not poisoned with landscape headers"
  );
  assert.doesNotMatch(
    profileSrc,
    /for\s*\(\s*const\s+Game\s+of\s+Games\s*\)\s*\{[\s\S]*?await\s+window\.electron\.getGameImage/,
    "sequential 200-game waterfall loop must be removed"
  );
});
