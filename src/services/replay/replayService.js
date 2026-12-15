/**
 * Ascendara Replay: the year's recap, analysed from data on this PC only.
 *
 * Playtime and launch counts are lifetime totals. The main process keeps a
 * snapshot of them, and the last snapshot taken in a year becomes the next
 * year's baseline, so a year's numbers are the totals minus that baseline.
 * Without one (the first year the replay exists) the lifetime totals are used,
 * leaving out games whose last activity was before the year began.
 * Downloads and achievements carry their own dates and are always exact.
 */

import gameService from "@/services/games/gameService";
import { calculateLibraryValue } from "@/services/integrations/cheapsharkService";
import { displayPlayTime } from "@/lib/playTime";
import { userAuthenticatedFetch } from "@/utils/authHelper";
import { API_URL } from "@/config/api";

// The replay is offered through December and the first days of January
const JANUARY_GRACE_DAYS = 14;
const TOP_GAMES = 5;
const COLLAGE_GAMES = 15;
const COVER_WIDTH = 320;
// Index categories that describe a game's format, not its genre
const NOT_GENRES = new Set(["Indie", "Multiplayer", "Nudity", "Uncategorized"]);

// Ascend's trial numbers for each year's replay, from the admin trial report
const ASCEND_YEAR_STATS = {
  2026: { trials: 2911, boughtInTrial: 162, boughtAfterTrial: 184 },
};
const ASCEND_FIRST_MEMBER = new Date(2025, 11, 18);
// Ascendara and Ascend took off in October 2026; members from before are early supporters
const ASCEND_TAKEOFF = new Date(2026, 9, 1);
const DAY_MS = 24 * 60 * 60 * 1000;
const MEMBERSHIP_TIMEOUT_MS = 6000;

// Shared with the Library page, so either one's result is reused by the other
const VALUE_CACHE_KEY = "library-value-cache-v2";
const VALUE_COUNT_KEY = "library-value-game-count-v2";
// Retail value tiers, in USD as CheapShark prices are
const VALUE_TIERS = [
  [2500, "legend"],
  [1000, "pc"],
  [500, "console"],
  [200, "serious"],
  [50, "solid"],
  [0, "starter"],
];

export const isReplaySeason = (now = new Date()) =>
  now.getMonth() === 11 || (now.getMonth() === 0 && now.getDate() <= JANUARY_GRACE_DAYS);

export const replayYear = (now = new Date()) =>
  now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();

const nameOf = game => game?.game || game?.name || "";
const keyOf = game => `${game.isCustom ? "c" : "g"}:${nameOf(game)}`;

async function loadLibrary() {
  const [installed, custom] = await Promise.all([
    window.electron.getGames().catch(() => []),
    window.electron.getCustomGames().catch(() => []),
  ]);
  const seen = new Set();
  const games = [];
  for (const game of [
    ...(installed || []).map(entry => ({ ...entry, isCustom: false })),
    ...(custom || []).map(entry => ({ ...entry, isCustom: true })),
  ]) {
    const name = nameOf(game);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    games.push(game);
  }
  return games;
}

let valueRun = null;
const valueState = { done: false, result: null, progress: null };

/**
 * Work out the library's retail value in the background, reusing the Library
 * page's saved result while the library hasn't changed. Runs once at a time;
 * resolves to the CheapShark result, or null when there's nothing to price.
 */
export function startLibraryValue() {
  if (valueRun) return valueRun;
  valueState.done = false;
  valueRun = (async () => {
    const titles = (await loadLibrary()).map(nameOf);
    if (!titles.length) return null;
    try {
      const cached = JSON.parse(localStorage.getItem(VALUE_CACHE_KEY) || "null");
      if (
        cached?.totalValue > 0 &&
        Number(localStorage.getItem(VALUE_COUNT_KEY)) === titles.length
      ) {
        return cached;
      }
    } catch {
      /* A broken cache just means pricing again */
    }
    const result = await calculateLibraryValue(titles, (current, total) => {
      valueState.progress = { current, total };
    });
    // Nothing priced usually means CheapShark couldn't be reached; don't keep that
    if (!result?.games?.length) return null;
    try {
      localStorage.setItem(VALUE_CACHE_KEY, JSON.stringify(result));
      localStorage.setItem(VALUE_COUNT_KEY, String(titles.length));
    } catch {
      /* Storage full: the replay still has the result */
    }
    return result;
  })()
    .catch(error => {
      console.warn("[Replay] Library value failed:", error);
      return null;
    })
    .then(result => {
      Object.assign(valueState, { done: true, result });
      // A failed run can be tried again next time
      if (!result) valueRun = null;
      return result;
    });
  return valueRun;
}

export const libraryValueProgress = () => valueState.progress;

/** The value slide's data, or null when there is no value to show. */
export function libraryValueSlide(result, t, locale) {
  if (!result || !(result.totalValue > 0)) return null;
  const total = Math.round(result.totalValue * 100) / 100;
  const tier = VALUE_TIERS.find(([floor]) => total >= floor)[1];
  return {
    total,
    count: result.games.length,
    top: [...result.games]
      .sort((a, b) => b.price - a.price)
      .slice(0, 3)
      .map(game => ({ title: game.title || game.originalTitle, price: game.price })),
    unit: t("replay.page.value.unit", { count: result.games.length }),
    line: t(`replay.page.value.tiers.${tier}`),
    locale,
  };
}

/**
 * For a member with an active subscription: when they first paid, and whether
 * it was during their trial. Null for everyone else.
 */
export async function loadAscendMembership(user, userData) {
  if (!user || userData?.ascendSubscription?.active !== true) return null;
  const membership = { purchasedAt: null, boughtInTrial: null };
  try {
    const response = await Promise.race([
      userAuthenticatedFetch(user, `${API_URL}/v3/ascend/replay`),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("timeout")), MEMBERSHIP_TIMEOUT_MS)
      ),
    ]);
    if (response.ok) {
      const data = await response.json();
      if (!Number.isNaN(Date.parse(data?.purchasedAt))) {
        membership.purchasedAt = data.purchasedAt;
      }
      if (typeof data?.boughtInTrial === "boolean") {
        membership.boughtInTrial = data.boughtInTrial;
      }
    }
  } catch (error) {
    console.warn("[Replay] Ascend membership lookup failed:", error?.message || error);
  }
  return membership;
}

function ascendSlide(membership, year, t, locale) {
  if (!membership) return null;
  const number = value => Number(value).toLocaleString(locale);
  const stats = ASCEND_YEAR_STATS[year];
  const purchased = membership.purchasedAt ? new Date(membership.purchasedAt) : null;
  const early = !!purchased && purchased < ASCEND_TAKEOFF;
  const daysAfterFirst = purchased
    ? Math.max(0, Math.floor((purchased - ASCEND_FIRST_MEMBER) / DAY_MS))
    : 0;
  const group =
    membership.boughtInTrial === true
      ? "inTrial"
      : membership.boughtInTrial === false
        ? "afterTrial"
        : null;
  const percent = count => Math.round((count / stats.trials) * 1000) / 10;
  const members = stats ? stats.boughtInTrial + stats.boughtAfterTrial : 0;
  const date = value =>
    new Intl.DateTimeFormat(locale, {
      month: "long",
      day: "numeric",
      year: "numeric",
    }).format(value);

  return {
    early,
    group,
    stats: stats && {
      trials: stats.trials,
      members,
      rows: [
        {
          id: "inTrial",
          count: stats.boughtInTrial,
          label: t("replay.page.ascend.inTrialLabel"),
          pct: t("replay.page.ascend.pctOfTrials", {
            value: number(percent(stats.boughtInTrial)),
          }),
        },
        {
          id: "afterTrial",
          count: stats.boughtAfterTrial,
          label: t("replay.page.ascend.afterTrialLabel"),
          pct: t("replay.page.ascend.pctOfTrials", {
            value: number(percent(stats.boughtAfterTrial)),
          }),
        },
      ],
    },
    text: {
      eyebrow: t("replay.page.ascend.eyebrow"),
      title: t("replay.page.ascend.title"),
      line: t("replay.page.ascend.line"),
      statsKicker: t("replay.page.ascend.statsKicker", { year }),
      trialsUnit: t("replay.page.ascend.trialsUnit"),
      membersLine: stats
        ? t("replay.page.ascend.membersLine", {
            members: number(members),
            percent: number(percent(members)),
          })
        : "",
      youLine: !stats
        ? ""
        : group === "inTrial"
          ? t("replay.page.ascend.youInTrial", { value: number(stats.boughtInTrial) })
          : group === "afterTrial"
            ? t("replay.page.ascend.youAfterTrial", {
                value: number(stats.boughtAfterTrial),
              })
            : t("replay.page.ascend.youMember"),
      you: t("replay.page.ascend.you"),
      earlyTag: t("replay.page.ascend.earlyTag"),
      earlyText: t("replay.page.ascend.earlyText"),
      earlyDays: !early
        ? ""
        : daysAfterFirst === 0
          ? t("replay.page.ascend.earlyDaysSame", { date: date(ASCEND_FIRST_MEMBER) })
          : t("replay.page.ascend.earlyDays", {
              count: daysAfterFirst,
              value: number(daysAfterFirst),
              date: date(ASCEND_FIRST_MEMBER),
            }),
      memberSince: purchased
        ? t("replay.page.ascend.memberSince", { date: date(purchased) })
        : "",
      badge: t("replay.page.ascend.badge"),
    },
  };
}

/** Save every game's totals so next year's replay has a starting point. */
export async function recordReplaySnapshot() {
  if (!window.electron?.replay) return;
  const [games, appLaunchCount] = await Promise.all([
    loadLibrary(),
    window.electron.getLaunchCount().catch(() => 0),
  ]);
  const snapshot = {};
  for (const game of games) {
    snapshot[keyOf(game)] = {
      t: displayPlayTime(game) || 0,
      l: Number(game.launchCount) || 0,
    };
  }
  await window.electron.replay.recordSnapshot({ appLaunchCount, games: snapshot });
}

const parseTime = value => {
  if (value === undefined || value === null || value === "") return NaN;
  if (typeof value === "number" || /^\d+$/.test(String(value))) {
    const number = Number(value);
    // Achievement unlock times are in seconds
    return number < 1e12 ? number * 1000 : number;
  }
  return Date.parse(value);
};

const lastActivity = game =>
  Math.max(
    parseTime(game.lastPlayed) || 0,
    parseTime(game.lastSession?.endedAt) || 0,
    parseTime(game.lastSession?.startedAt) || 0
  );

const roundHours = seconds => {
  const hours = seconds / 3600;
  return hours < 10 ? Math.round(hours * 10) / 10 : Math.round(hours);
};

const mimeOf = base64 =>
  base64.startsWith("iVBOR")
    ? "image/png"
    : base64.startsWith("UklGR")
      ? "image/webp"
      : "image/jpeg";

// A small JPEG of the game's cover, so the replay window gets light images
async function loadCover(name) {
  try {
    const base64 = await window.electron.getGameImage(name, "grid");
    if (!base64) return null;
    const source = `data:${mimeOf(base64)};base64,${base64}`;
    const image = new Image();
    image.src = source;
    await image.decode();
    const scale = Math.min(1, COVER_WIDTH / image.naturalWidth);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.86);
  } catch {
    return null;
  }
}

async function genresOf(game) {
  try {
    const entry =
      (game.gameID && (await gameService.findGameByGameID(game.gameID))) ||
      (await gameService.findCatalogMatch(nameOf(game)));
    const categories = entry?.category || game.category || [];
    return Array.isArray(categories)
      ? categories.filter(category => category && !NOT_GENRES.has(category))
      : [];
  } catch {
    return [];
  }
}

async function readAchievements(game) {
  try {
    const data = await window.electron.readGameAchievements(nameOf(game), game.isCustom);
    const list = data?.achievements || data?.achievementWatcher?.achievements;
    return Array.isArray(list) ? list.filter(Boolean) : [];
  } catch {
    return [];
  }
}

function pickPersona({ stats, topShare, achievements }) {
  const avgMinutes = stats.gameLaunches ? stats.playSeconds / stats.gameLaunches / 60 : 0;
  if (achievements.total >= 150 || achievements.perfect >= 2) return "hunter";
  if (topShare >= 55 && stats.gamesPlayed >= 2) return "devotee";
  if (avgMinutes >= 120 && stats.gameLaunches >= 5) return "marathoner";
  if (stats.gamesPlayed >= 12) return "explorer";
  if (stats.downloads >= 15 && stats.downloads >= stats.gamesPlayed * 1.5)
    return "collector";
  if (stats.hours >= 50) return "regular";
  return "rising";
}

/**
 * Analyse the year and build what the replay window shows.
 * onStep is called with each step's id as it starts.
 * Returns null when there is nothing to replay.
 */
export async function buildReplay({
  t,
  locale,
  name,
  year = replayYear(),
  onStep,
  membership = null,
}) {
  const step = id => onStep?.(id);
  const yearStart = new Date(year, 0, 1).getTime();
  const yearEnd = new Date(year + 1, 0, 1).getTime();
  const inYear = time => Number.isFinite(time) && time >= yearStart && time < yearEnd;

  step("library");
  const [games, state, endState, launchCount, history] = await Promise.all([
    loadLibrary(),
    window.electron.replay.getState(year),
    window.electron.replay.getState(year + 1),
    window.electron.getLaunchCount().catch(() => 0),
    window.electron.getTimestampValue("downloadedHistory").catch(() => []),
  ]);
  const start = state?.baseline;
  // Replaying last year in January: the year ended at next year's baseline
  const end = year < new Date().getFullYear() ? endState?.baseline : null;

  step("achievements");
  const achievementLists = await Promise.all(games.map(readAchievements));
  const months = new Array(12).fill(0);
  const achievements = { total: 0, perfect: 0, first: null, top: null };
  const unlocksByGame = new Map();
  games.forEach((game, i) => {
    const list = achievementLists[i];
    let count = 0;
    let latest = 0;
    for (const achievement of list) {
      if (!achievement.achieved) continue;
      const time = parseTime(achievement.unlockTime);
      latest = Math.max(latest, time || 0);
      if (!inYear(time)) continue;
      count++;
      months[new Date(time).getMonth()]++;
      if (!achievements.first || time < achievements.first.time) {
        achievements.first = {
          time,
          title: achievement.message || achievement.name || achievement.achID,
          game: nameOf(game),
        };
      }
    }
    if (count) unlocksByGame.set(nameOf(game), count);
    achievements.total += count;
    if (list.length && list.every(a => a.achieved) && inYear(latest))
      achievements.perfect++;
  });
  for (const [gameName, count] of unlocksByGame) {
    if (!achievements.top || count > achievements.top.count) {
      achievements.top = { name: gameName, count };
    }
  }

  step("playtime");
  const played = [];
  for (const game of games) {
    const key = keyOf(game);
    const now = end ? end.games?.[key] : null;
    let seconds = now ? now.t : displayPlayTime(game) || 0;
    let launches = now ? now.l : Number(game.launchCount) || 0;
    if (start) {
      const before = start.games?.[key];
      seconds -= before?.t || 0;
      launches -= before?.l || 0;
    } else {
      const last = lastActivity(game);
      const active = !last || last >= yearStart || unlocksByGame.has(nameOf(game));
      if (!active) continue;
    }
    seconds = Math.max(0, seconds);
    launches = Math.max(0, launches);
    if (seconds < 60 && launches === 0) continue;
    played.push({ game, name: nameOf(game), seconds, launches });
  }
  played.sort((a, b) => b.seconds - a.seconds || b.launches - a.launches);
  const playSeconds = played.reduce((sum, entry) => sum + entry.seconds, 0);
  const gameLaunches = played.reduce((sum, entry) => sum + entry.launches, 0);

  const downloads = (Array.isArray(history) ? history : []).filter(entry =>
    inYear(parseTime(entry?.timestamp))
  );
  downloads.forEach(entry => months[new Date(parseTime(entry.timestamp)).getMonth()]++);
  const downloadedGames = new Set(downloads.map(entry => entry.game)).size;

  step("genres");
  const genreWeights = new Map();
  let genreTotal = 0;
  const genreLists = await Promise.all(played.map(entry => genresOf(entry.game)));
  played.forEach((entry, i) => {
    const weight = entry.seconds || 60;
    if (!genreLists[i].length) return;
    genreTotal += weight;
    for (const genre of genreLists[i]) {
      genreWeights.set(genre, (genreWeights.get(genre) || 0) + weight);
    }
  });
  const genres = [...genreWeights]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([genreName, weight]) => ({
      name: genreName,
      share: Math.round((weight / genreTotal) * 100),
    }));

  step("covers");
  const collageEntries = played.slice(0, COLLAGE_GAMES);
  const covers = await Promise.all(collageEntries.map(entry => loadCover(entry.name)));
  const topGames = played.slice(0, TOP_GAMES).map((entry, i) => {
    const hours = roundHours(entry.seconds);
    return {
      name: entry.name,
      hours,
      launches: entry.launches,
      share: playSeconds ? Math.round((entry.seconds / playSeconds) * 100) : 0,
      hoursText: t("replay.page.hoursShort", {
        count: hours,
        value: hours.toLocaleString(locale),
      }),
      cover: covers[i],
    };
  });

  step("finishing");
  const appLaunches = start
    ? Math.max(0, (end?.appLaunchCount ?? launchCount) - (start.appLaunchCount || 0))
    : launchCount;
  const appSeconds = state?.usage?.appSeconds || 0;
  const stats = {
    playSeconds,
    hours: roundHours(playSeconds),
    gameLaunches,
    gamesPlayed: played.length,
    appLaunches,
    appHours: roundHours(appSeconds),
    downloads: downloadedGames,
  };

  if (!playSeconds && !gameLaunches && !downloads.length && !achievements.total)
    return null;

  const number = value => Number(value).toLocaleString(locale);
  const monthName = index =>
    new Intl.DateTimeFormat(locale, { month: "long" }).format(new Date(year, index, 1));
  const peakMonth = months.indexOf(Math.max(...months));
  const topShare = topGames[0]?.share || 0;
  const personaId = pickPersona({ stats, topShare, achievements });
  const avgMinutes = gameLaunches ? Math.round(playSeconds / gameLaunches / 60) : 0;
  const hoursLine =
    stats.hours >= 48
      ? t("replay.page.hoursDays", {
          value: number(Math.round((stats.hours / 24) * 10) / 10),
        })
      : stats.hours >= 4
        ? t("replay.page.hoursMovies", { value: number(Math.round(stats.hours / 2)) })
        : t("replay.page.hoursSmall");

  const text = {
    replay: t("replay.page.replay"),
    introGreeting: name
      ? t("replay.page.introGreeting", { name })
      : t("replay.page.introGreetingAnon"),
    introLead: t("replay.page.introLead", { year }),
    start: t("replay.page.start"),
    hint: t("replay.page.hint"),
    hoursKicker: t("replay.page.hoursKicker"),
    hoursUnit: t("replay.page.hoursUnit", { count: stats.hours }),
    hoursLine,
    hoursSub:
      gameLaunches > 0 && avgMinutes > 0
        ? t("replay.page.hoursSub", {
            count: gameLaunches,
            sessions: number(gameLaunches),
            minutes: number(avgMinutes),
          })
        : "",
    launchesEyebrow: t("replay.page.launchesEyebrow"),
    launchesTitle: t("replay.page.launchesTitle"),
    appLaunchesLabel: t("replay.page.appLaunchesLabel", { count: appLaunches }),
    gameLaunchesLabel: t("replay.page.gameLaunchesLabel", { count: gameLaunches }),
    appHoursLabel: t("replay.page.appHoursLabel", { count: stats.appHours }),
    libraryKicker: t("replay.page.libraryKicker"),
    libraryUnit: t("replay.page.libraryUnit", { count: played.length }),
    libraryLine: downloadedGames
      ? t("replay.page.libraryLine", {
          count: downloadedGames,
          value: number(downloadedGames),
        })
      : "",
    genreKicker: t("replay.page.genreKicker"),
    genreLine: !genres[0]
      ? ""
      : genres[0].share >= 95
        ? t("replay.page.genreLineAll", { genre: genres[0].name })
        : t("replay.page.genreLine", { value: genres[0].share, genre: genres[0].name }),
    gotyKicker: t("replay.page.gotyKicker"),
    gotyHours: t("replay.page.gotyHours", { count: topGames[0]?.hours || 0 }),
    gotyLaunches: t("replay.page.gotyLaunches", { count: topGames[0]?.launches || 0 }),
    gotyShare: t("replay.page.gotyShare"),
    gotyLine:
      topGames.length > 1
        ? topShare >= 40
          ? t("replay.page.gotyLineDominant")
          : t("replay.page.gotyLineClose")
        : "",
    topTitle: t("replay.page.topTitle"),
    achKicker: t("replay.page.achKicker"),
    achUnit: t("replay.page.achUnit", { count: achievements.total }),
    achFirstTag: t("replay.page.achFirstTag"),
    achTopTag: t("replay.page.achTopTag"),
    achTopText: achievements.top
      ? t("replay.page.achTopText", {
          count: achievements.top.count,
          value: number(achievements.top.count),
        })
      : "",
    achPerfectTag: t("replay.page.achPerfectTag"),
    achPerfectText: t("replay.page.achPerfectText", {
      count: achievements.perfect,
      value: number(achievements.perfect),
    }),
    achPerfectSub: t("replay.page.achPerfectSub"),
    monthsKicker: t("replay.page.monthsKicker"),
    monthsTitle: t("replay.page.monthsTitle", { month: monthName(peakMonth) }),
    monthsSub: t("replay.page.monthsSub"),
    monthLabels: months.map((_, i) =>
      new Intl.DateTimeFormat(locale, { month: "short" }).format(new Date(year, i, 1))
    ),
    personaKicker: t("replay.page.personaKicker"),
    summaryTitle: t("replay.page.summaryTitle", { year }),
    sumHours: t("replay.page.sumHours"),
    sumGames: t("replay.page.sumGames"),
    sumAchievements: t("replay.page.sumAchievements"),
    sumGenre: t("replay.page.sumGenre"),
    sumLaunches: t("replay.page.sumLaunches"),
    sumDownloads: t("replay.page.sumDownloads"),
    sumTopGame: t("replay.page.sumTopGame"),
    sumPersona: t("replay.page.sumPersona"),
    saveImage: t("replay.page.saveImage"),
    continue: t("replay.page.continue"),
    thanksTitle: t("replay.page.thanksTitle"),
    thanksLine: t("replay.page.thanksLine", { year }),
    thanksSub: t("replay.page.thanksSub", { year: year + 1 }),
    watchAgain: t("replay.page.watchAgain"),
    close: t("replay.page.close"),
    pause: t("replay.page.pause"),
    play: t("replay.page.play"),
    paused: t("replay.page.paused"),
    saved: t("replay.page.saved"),
    saveFailed: t("replay.page.saveFailed"),
    valueKicker: t("replay.page.value.kicker"),
    valueTop: t("replay.page.value.top"),
    valuePending: t("replay.page.value.pending"),
    // The window fills these in as the pricing goes
    valueProgress: t("replay.page.value.progress", {
      current: "{{current}}",
      total: "{{total}}",
    }),
    valueFailed: t("replay.page.value.failed"),
    valueSource: t("replay.page.value.source"),
    sumValue: t("replay.page.sumValue"),
  };

  return {
    year,
    locale,
    stats,
    text,
    topGames,
    collage: collageEntries.map((entry, i) => ({ name: entry.name, cover: covers[i] })),
    genres,
    months,
    peakMonth,
    achievements: achievements.total
      ? {
          total: achievements.total,
          perfect: achievements.perfect,
          top: achievements.top,
          first: achievements.first && {
            title: achievements.first.title,
            detail: `${achievements.first.game} · ${new Intl.DateTimeFormat(locale, {
              month: "short",
              day: "numeric",
            }).format(new Date(achievements.first.time))}`,
          },
        }
      : null,
    // Still being priced: the window shows it as counting and is sent the result
    libraryValue: valueState.done
      ? libraryValueSlide(valueState.result, t, locale)
      : valueRun
        ? { pending: true }
        : null,
    ascend: ascendSlide(membership, year, t, locale),
    persona: {
      id: personaId,
      name: t(`replay.page.personas.${personaId}.name`),
      desc: t(`replay.page.personas.${personaId}.desc`),
    },
  };
}
