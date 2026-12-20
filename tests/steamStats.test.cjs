const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { parseBinaryKeyValues } = require("../electron/modules/library/steam-stats");
const { createLauncherDiscovery } = require("../electron/modules/library/launcher-discovery");
const { saveImportedGame } = require("../electron/modules/library/launcher-import");

// Binary KeyValues as Steam writes appcache/stats: maps, strings, int32
function kv(map) {
  const parts = [];
  const key = name => Buffer.from(`${name}\0`, "utf8");
  for (const [name, value] of Object.entries(map)) {
    if (typeof value === "number") {
      const int = Buffer.alloc(4);
      int.writeInt32LE(value);
      parts.push(Buffer.from([2]), key(name), int);
    } else if (typeof value === "string") {
      parts.push(Buffer.from([1]), key(name), Buffer.from(`${value}\0`, "utf8"));
    } else {
      parts.push(Buffer.from([0]), key(name), kv(value));
    }
  }
  parts.push(Buffer.from([8]));
  return Buffer.concat(parts);
}

const STEAM_ID = "76561198000000001";
const ACCOUNT = "39734273"; // STEAM_ID minus the SteamID64 base
const APP = "620";

function steamFixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ascendara-steam-"));
  const root = path.join(home, ".steam", "steam");
  const write = (file, data) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), data);
  };
  write(
    "config/loginusers.vdf",
    `"users"\n{\n\t"${STEAM_ID}"\n\t{\n\t\t"AccountName"\t"someone"\n\t\t"MostRecent"\t"1"\n\t}\n}\n`
  );
  write(
    `userdata/${ACCOUNT}/config/localconfig.vdf`,
    `"UserLocalConfigStore"\n{\n\t"Software"\n\t{\n\t\t"Valve"\n\t\t{\n\t\t\t"Steam"\n\t\t\t{\n\t\t\t\t"apps"\n\t\t\t\t{\n\t\t\t\t\t"${APP}"\n\t\t\t\t\t{\n\t\t\t\t\t\t"LastPlayed"\t"1700000000"\n\t\t\t\t\t\t"Playtime"\t"125"\n\t\t\t\t\t}\n\t\t\t\t}\n\t\t\t}\n\t\t}\n\t}\n}\n`
  );
  write(
    `appcache/stats/UserGameStatsSchema_${APP}.bin`,
    kv({
      [APP]: {
        gamename: "Portal 2",
        stats: {
          1: {
            type: "4",
            bits: {
              0: {
                name: "ACH_ONE",
                bit: 0,
                display: {
                  name: { english: "First", token: "NEW_ACHIEVEMENT_1_0_NAME" },
                  desc: { english: "Do the first thing" },
                  icon: "aaa.jpg",
                },
              },
              1: {
                name: "ACH_TWO",
                bit: 1,
                display: { name: { english: "Second" }, icon: "bbb.jpg" },
              },
            },
          },
          2: { type: "1", name: "kills" },
        },
      },
    })
  );
  write(
    `appcache/stats/UserGameStats_${ACCOUNT}_${APP}.bin`,
    kv({
      cache: {
        1: { data: 1, AchievementTimes: { 0: 1690000000 } },
        crc: 0,
        PendingChanges: 0,
      },
    })
  );
  write(
    `steamapps/appmanifest_${APP}.acf`,
    `"AppState"\n{\n\t"appid"\t"${APP}"\n\t"name"\t"Portal 2"\n\t"installdir"\t"Portal 2"\n\t"StateFlags"\t"4"\n}\n`
  );
  write("steamapps/common/Portal 2/portal2", "binary");
  return { home, root };
}

test("parses binary KeyValues", () => {
  assert.deepEqual(
    { ...parseBinaryKeyValues(kv({ a: "x", b: 7, c: { d: "y" } })) },
    { a: "x", b: 7, c: parseBinaryKeyValues(kv({ d: "y" })) }
  );
  assert.throws(() => parseBinaryKeyValues(Buffer.from([2, 0x61, 0, 1])));
});

test("Steam discovery brings playtime, last played and achievements", async () => {
  const { home } = steamFixture();
  const { discoverLauncherGames } = createLauncherDiscovery({
    platform: "linux",
    homedir: home,
    env: {},
  });
  const { games } = await discoverLauncherGames("steam");
  assert.equal(games.length, 1);
  const [game] = games;
  assert.equal(game.playTimeAdjustment, 125 * 60);
  assert.equal(game.lastPlayed, new Date(1700000000 * 1000).toISOString());
  assert.equal(game.achievementWatcher.appid, APP);
  assert.deepEqual(game.achievementWatcher.achievements, [
    {
      message: "First",
      achieved: true,
      unlockTime: "1690000000",
      achID: "ACH_ONE",
      icon: "aaa.jpg",
      description: "Do the first thing",
    },
    {
      message: "Second",
      achieved: false,
      unlockTime: null,
      achID: "ACH_TWO",
      icon: "bbb.jpg",
      description: "",
    },
  ]);
});

test("Steam discovery still imports games without stats", async () => {
  const { home, root } = steamFixture();
  fs.rmSync(path.join(root, "appcache"), { recursive: true });
  fs.rmSync(path.join(root, "userdata"), { recursive: true });
  const { discoverLauncherGames } = createLauncherDiscovery({
    platform: "linux",
    homedir: home,
    env: {},
  });
  const { games } = await discoverLauncherGames("steam");
  assert.equal(games.length, 1);
  assert.equal(games[0].playTimeAdjustment, undefined);
  assert.equal(games[0].achievementWatcher, undefined);
});

test("importing keeps edited playtime and refreshes Steam achievements", () => {
  const library = fs.mkdtempSync(path.join(os.tmpdir(), "ascendara-library-"));
  const settings = { downloadDirectory: library, additionalDirectories: [] };
  const watcher = achieved => ({
    identityVersion: 1,
    appid: APP,
    source: "steam",
    achievements: [{ achID: "ACH_ONE", achieved }],
  });
  const candidate = {
    game: "Portal 2",
    launcher: "steam",
    launcherId: APP,
    installPath: library,
    executable: "",
    playTimeAdjustment: 7200,
    lastPlayed: "2024-01-01T00:00:00.000Z",
    achievementWatcher: watcher(false),
  };
  assert.equal(saveImportedGame(candidate, settings).status, "added");
  const read = () =>
    JSON.parse(fs.readFileSync(path.join(library, "games.json"), "utf8")).games[0];
  assert.equal(read().playTimeAdjustment, 7200);

  // The user edits the hours, plays, and unlocks something on Steam
  const data = JSON.parse(fs.readFileSync(path.join(library, "games.json"), "utf8"));
  data.games[0].playTimeAdjustment = 60;
  fs.writeFileSync(path.join(library, "games.json"), JSON.stringify(data));
  saveImportedGame(
    {
      ...candidate,
      playTimeAdjustment: 9000,
      lastPlayed: "2024-02-01T00:00:00.000Z",
      achievementWatcher: watcher(true),
    },
    settings
  );
  const record = read();
  assert.equal(record.playTimeAdjustment, 60);
  assert.equal(record.lastPlayed, "2024-02-01T00:00:00.000Z");
  assert.equal(record.achievementWatcher.achievements[0].achieved, true);
});
