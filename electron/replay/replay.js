/* Ascendara Replay: plays the year's recap the app analysed and handed over. */
(() => {
  "use strict";

  const $ = id => document.getElementById(id);
  const stage = $("stage");
  const progress = $("progress");
  const sweep = $("sweep");

  const ICONS = {
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    pause:
      '<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>',
    play: '<polygon points="6 3 20 12 6 21 6 3"/>',
    left: '<path d="m15 18-6-6 6-6"/>',
    right: '<path d="m9 18 6-6-6-6"/>',
    arrow: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    rocket:
      '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>',
    gamepad:
      '<line x1="6" x2="10" y1="11" y2="11"/><line x1="8" x2="8" y1="9" y2="13"/><line x1="15" x2="15.01" y1="12" y2="12"/><line x1="18" x2="18.01" y1="10" y2="10"/><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z"/>',
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    trophy:
      '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
    compass:
      '<circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/>',
    flame:
      '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
    package:
      '<path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
    heart:
      '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
    sparkles:
      '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/>',
    star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
    crown:
      '<path d="M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z"/><path d="M5 21h14"/>',
    download:
      '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
    replay:
      '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
    gem: '<path d="M6 3h12l4 6-10 13L2 9Z"/><path d="M11 3 8 9l4 13 4-13-3-6"/><path d="M2 9h20"/>',
    calendar:
      '<rect width="18" height="18" x="3" y="4" rx="2" ry="2"/><line x1="16" x2="16" y1="2" y2="6"/><line x1="8" x2="8" y1="2" y2="6"/><line x1="3" x2="21" y1="10" y2="10"/>',
  };
  const icon = name => `<svg class="i" viewBox="0 0 24 24">${ICONS[name] || ""}</svg>`;

  const PERSONA_ICONS = {
    devotee: "heart",
    hunter: "trophy",
    marathoner: "clock",
    explorer: "compass",
    collector: "package",
    regular: "flame",
    rising: "sparkles",
  };

  const esc = value =>
    String(value ?? "").replace(
      /[&<>"']/g,
      char =>
        ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]
    );

  let data = null;
  let T = {};
  let slides = [];
  let current = -1;
  let busy = false;
  let paused = false;
  let elapsed = 0;
  let lastFrame = 0;

  const fmt = (value, decimals = 0) =>
    new Intl.NumberFormat(data?.locale || undefined, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(value);

  // Reveal animation attributes; extra inline style goes in the same attribute
  // Library prices come from CheapShark, in US dollars
  const fmtMoney = (value, decimals = 0) =>
    new Intl.NumberFormat(data?.locale || undefined, {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(value);

  const r = (kind, delay = 0, style = "") =>
    `data-r="${kind}" style="--d:${delay}s;${style}"`;
  const count = (value, decimals = 0, delay = 0.2, duration = 2.2) =>
    `<span class="count" data-to="${Number(value) || 0}" data-dec="${decimals}" data-delay="${delay}" data-dur="${duration}">${fmt(0, decimals)}</span>`;
  const decimalsFor = value =>
    value > 0 && value < 10 && !Number.isInteger(value) ? 1 : 0;

  const cover = (game, extra = "") => {
    const inner = game?.cover
      ? `<img src="${esc(game.cover)}" alt="" draggable="false" />`
      : `<div class="initials">${esc(game?.name || "")}</div>`;
    return `<div class="cover" ${extra}>${inner}</div>`;
  };

  /* ---------- Slides ---------- */

  const THEMES = {
    intro: ["#7c5cff", "#ff6ec7", "#2a1260"],
    hours: ["#6d28d9", "#22d3ee", "#1e1b4b"],
    launches: ["#ec4899", "#8b5cf6", "#2b0b3f"],
    library: ["#06b6d4", "#6366f1", "#0b1a3a"],
    genres: ["#f59e0b", "#ef4444", "#3b0764"],
    goty: ["#a855f7", "#ec4899", "#1e1b4b"],
    top: ["#6366f1", "#14b8a6", "#0f172a"],
    achievements: ["#f59e0b", "#f97316", "#3b0a45"],
    months: ["#10b981", "#3b82f6", "#062a2a"],
    persona: ["#ec4899", "#8b5cf6", "#140b33"],
    value: ["#22c55e", "#eab308", "#062a1a"],
    summary: ["#7c5cff", "#22d3ee", "#140a2e"],
    ascend: ["#f5b942", "#a855f7", "#2a1240"],
    thanks: ["#b794f6", "#ff7ac6", "#1a0b3b"],
  };

  function buildSlides() {
    const s = data.stats || {};
    const top = data.topGames || [];
    const list = [];

    list.push({
      id: "intro",
      build: () => `
        <div class="center intro">
          <div class="logo-wrap" ${r("pop", 0.1)}>
            <div class="ring"></div><div class="ring r2"></div>
            <img src="logo.png" alt="" />
          </div>
          <div class="brandline" ${r("up", 0.35)}>ASCENDARA</div>
          <h1><span class="mask"><span ${r("mask", 0.5)}>${esc(T.replay)}</span></span><span class="mask yr"><span ${r("mask", 0.68)}>${esc(data.year)}</span></span></h1>
          <p class="lead" ${r("up", 1)}><em>${esc(T.introGreeting)}</em> ${esc(T.introLead)}</p>
          <button class="cta" data-action="next" ${r("up", 1.25)}>${esc(T.start)} ${icon("arrow")}</button>
          <p class="hint" ${r("fade", 2)}>${esc(T.hint)}</p>
        </div>`,
    });

    if (s.playSeconds > 0) {
      const circumference = 1885;
      list.push({
        id: "hours",
        duration: 8000,
        build: () => `
          <div class="center">
            <svg class="orbit" viewBox="0 0 640 640">
              <defs><linearGradient id="arcGrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#22d3ee" stop-opacity=".2"/>
              </linearGradient></defs>
              <circle class="track" cx="320" cy="320" r="300"/>
              <circle class="arc" cx="320" cy="320" r="300" style="stroke-dasharray:${circumference};stroke-dashoffset:${circumference};--to:${Math.round(circumference * 0.18)}"/>
              <g class="spin">
                <circle cx="320" cy="20" r="5" fill="#fff"/>
                <circle cx="620" cy="320" r="3" fill="#22d3ee"/>
                <circle cx="108" cy="532" r="4" fill="#a78bfa"/>
              </g>
            </svg>
            <p class="kicker" ${r("up", 0.1)}>${esc(T.hoursKicker)}</p>
            <div class="mega" ${r("blur", 0.25)}>${count(s.hours, decimalsFor(s.hours), 0.35, 2.6)}</div>
            <p class="unit" ${r("up", 0.55)}>${esc(T.hoursUnit)}</p>
            <p class="line" ${r("up", 2.4)}>${esc(T.hoursLine)}</p>
            ${T.hoursSub ? `<p class="sub" ${r("up", 2.8)}>${esc(T.hoursSub)}</p>` : ""}
          </div>`,
      });
    }

    if (s.appLaunches > 0 || s.gameLaunches > 0) {
      const cards = [
        s.appLaunches > 0 && {
          ic: "rocket",
          accent: "#f472b6",
          v: s.appLaunches,
          l: T.appLaunchesLabel,
        },
        s.gameLaunches > 0 && {
          ic: "gamepad",
          accent: "#8b5cf6",
          v: s.gameLaunches,
          l: T.gameLaunchesLabel,
        },
        s.appHours >= 1 && {
          ic: "clock",
          accent: "#22d3ee",
          v: s.appHours,
          l: T.appHoursLabel,
        },
      ].filter(Boolean);
      list.push({
        id: "launches",
        duration: 7500,
        build: () => `
          <div class="center">
            <span class="eyebrow" ${r("up", 0.1)}>${icon("rocket")} ${esc(T.launchesEyebrow)}</span>
            <h2 class="headline grad" ${r("up", 0.25, "margin-top:1.2rem")}>${esc(T.launchesTitle)}</h2>
            <div class="cards">
              ${cards
                .map(
                  (card, i) => `
                <div class="card" style="--accent:${card.accent};--d:${0.6 + i * 0.18}s" data-r="up">
                  <div class="ic">${icon(card.ic)}</div>
                  <div class="num">${count(card.v, decimalsFor(card.v), 0.8 + i * 0.18, 2)}</div>
                  <div class="lbl">${esc(card.l)}</div>
                </div>`
                )
                .join("")}
            </div>
          </div>`,
      });
    }

    if (s.gamesPlayed > 0) {
      const covers = (data.collage || []).filter(game => game.cover);
      const useWall = covers.length >= 4;
      const columns = [[], [], []];
      if (useWall) {
        let pool = covers;
        while (pool.length < 12) pool = pool.concat(covers);
        pool.forEach((game, i) => columns[i % 3].push(game));
      }
      const text = `
        <p class="kicker" ${r("up", 0.1)}>${esc(T.libraryKicker)}</p>
        <div class="mega" ${r("blur", 0.25)}>${count(s.gamesPlayed, 0, 0.3, 1.8)}</div>
        <p class="unit" ${r("up", 0.5)}>${esc(T.libraryUnit)}</p>
        ${T.libraryLine ? `<p class="line" ${r("up", 1.6)}>${esc(T.libraryLine)}</p>` : ""}`;
      list.push({
        id: "library",
        duration: 7500,
        build: () =>
          useWall
            ? `<div class="split">
                <div class="text">${text}</div>
                <div class="wall" ${r("fade", 0.2)}>
                  ${columns
                    .map(
                      col =>
                        `<div class="col">${col
                          .concat(col)
                          .map(g => cover(g))
                          .join("")}</div>`
                    )
                    .join("")}
                </div>
              </div>`
            : `<div class="center">${text}</div>`,
      });
    }

    if ((data.genres || []).length) {
      const genres = data.genres.slice(0, 5);
      list.push({
        id: "genres",
        duration: 7500,
        build: () => `
          <div class="split">
            <div class="text">
              <span class="eyebrow" ${r("up", 0.1)}>${icon("flame")} ${esc(T.genreKicker)}</span>
              <h2 class="headline grad" ${r("blur", 0.3, "font-size:6rem;margin-top:1rem")}>${esc(genres[0].name)}</h2>
              <p class="line" ${r("up", 1.1)}>${esc(T.genreLine)}</p>
            </div>
            <div class="bars">
              ${genres
                .map(
                  (genre, i) => `
                <div class="bar-row" ${r("right", 0.5 + i * 0.14)}>
                  <div class="top"><span>${esc(genre.name)}</span><span>${fmt(genre.share)}%</span></div>
                  <div class="track"><div class="fill" data-w="${Math.max(3, (genre.share / genres[0].share) * 100)}" data-delay="${700 + i * 140}"></div></div>
                </div>`
                )
                .join("")}
            </div>
          </div>`,
      });
    }

    if (top[0]) {
      const goty = top[0];
      list.push({
        id: "goty",
        duration: 9000,
        theme: data.gotyTheme,
        confetti: 1300,
        build: () => `
          ${goty.cover ? `<div class="goty-bg" style="background-image:url('${esc(goty.cover)}')"></div>` : ""}
          <div class="goty">
            <div class="art" ${r("flip", 0.4)}>
              <div class="crown" ${r("pop", 1.2)}>${icon("crown")}</div>
              ${cover(goty)}
              <div class="shine"></div>
            </div>
            <div class="info">
              <span class="eyebrow" ${r("up", 0.1)}>${icon("star")} ${esc(T.gotyKicker)}</span>
              <h2 class="name grad" ${r("up", 0.9)}>${esc(goty.name)}</h2>
              <div class="stats">
                ${
                  goty.hours > 0
                    ? `<div ${r("up", 1.3)}><div class="num">${count(goty.hours, decimalsFor(goty.hours), 1.4, 1.8)}</div><div class="lbl">${esc(T.gotyHours)}</div></div>`
                    : ""
                }
                ${
                  goty.launches > 0
                    ? `<div ${r("up", 1.45)}><div class="num">${count(goty.launches, 0, 1.55, 1.8)}</div><div class="lbl">${esc(T.gotyLaunches)}</div></div>`
                    : ""
                }
                ${
                  goty.share > 0 && top.length > 1
                    ? `<div ${r("up", 1.6)}><div class="num">${count(goty.share, 0, 1.7, 1.8)}%</div><div class="lbl">${esc(T.gotyShare)}</div></div>`
                    : ""
                }
              </div>
              ${T.gotyLine ? `<p class="line" ${r("up", 2.4, "margin-top:2.2rem")}>${esc(T.gotyLine)}</p>` : ""}
            </div>
          </div>`,
      });
    }

    if (top.length >= 3) {
      const max = top[0].hours || 1;
      list.push({
        id: "top",
        duration: 9000,
        build: () => `
          <div class="toplist">
            <h2 class="grad" ${r("up", 0.1)}>${esc(T.topTitle)}</h2>
            ${top
              .slice(0, 5)
              .map(
                (game, i) => `
              <div class="rank" ${r("right", 0.4 + i * 0.16)}>
                <div class="no">${i + 1}</div>
                ${cover(game)}
                <div style="min-width:0">
                  <div class="nm">${esc(game.name)}</div>
                  <div class="meter"><i data-w="${Math.max(3, (game.hours / max) * 100)}" data-delay="${700 + i * 160}"></i></div>
                </div>
                <div class="hrs">${esc(game.hoursText)}</div>
              </div>`
              )
              .join("")}
          </div>`,
      });
    }

    const ach = data.achievements;
    if (ach && ach.total > 0) {
      const cards = [
        ach.first && { tag: T.achFirstTag, big: ach.first.title, lbl: ach.first.detail },
        ach.top && { tag: T.achTopTag, big: ach.top.name, lbl: T.achTopText },
        ach.perfect > 0 && {
          tag: T.achPerfectTag,
          big: T.achPerfectText,
          lbl: T.achPerfectSub,
        },
      ].filter(Boolean);
      list.push({
        id: "achievements",
        duration: 8500,
        build: () => `
          <div class="center ach">
            <div class="trophy" ${r("pop", 0.15)}>${icon("trophy")}</div>
            <p class="kicker" ${r("up", 0.35)}>${esc(T.achKicker)}</p>
            <div class="mega" ${r("blur", 0.45)}>${count(ach.total, 0, 0.55, 2.2)}</div>
            <p class="unit" ${r("up", 0.7)}>${esc(T.achUnit)}</p>
            <div class="cards">
              ${cards
                .map(
                  (card, i) => `
                <div class="card" data-r="up" style="--accent:${["#f59e0b", "#f97316", "#facc15"][i]};--d:${1.6 + i * 0.2}s">
                  <div class="tag">${esc(card.tag)}</div>
                  <div class="big-text">${esc(card.big)}</div>
                  <div class="lbl">${esc(card.lbl)}</div>
                </div>`
                )
                .join("")}
            </div>
          </div>`,
      });
    }

    const months = data.months || [];
    if (months.filter(v => v > 0).length >= 2) {
      const max = Math.max(...months, 1);
      list.push({
        id: "months",
        duration: 8000,
        build: () => `
          <div class="center">
            <span class="eyebrow" ${r("up", 0.1)}>${icon("calendar")} ${esc(T.monthsKicker)}</span>
            <h2 class="headline" ${r("up", 0.25, "margin-top:1rem;font-size:3.8rem")}>${esc(T.monthsTitle)}</h2>
            <div class="months">
              ${months
                .map(
                  (value, i) => `
                <div class="month ${i === data.peakMonth ? "peak" : ""}" ${r("up", 0.4 + i * 0.05)}>
                  <div class="col" data-h="${(value / max) * 100}" data-delay="${600 + i * 70}"><span class="v">${fmt(value)}</span></div>
                  <span>${esc((T.monthLabels || [])[i] || "")}</span>
                </div>`
                )
                .join("")}
            </div>
            ${T.monthsSub ? `<p class="sub" ${r("up", 1.6, "margin-top:1.6rem")}>${esc(T.monthsSub)}</p>` : ""}
          </div>`,
      });
    }

    if (data.persona) {
      list.push({
        id: "persona",
        duration: 8000,
        build: () => `
          <div class="center">
            <p class="kicker" ${r("up", 0.1)}>${esc(T.personaKicker)}</p>
            <div class="persona-card" ${r("flip-flat", 0.45, "margin-top:2rem")}>
              <div class="badge">${icon(PERSONA_ICONS[data.persona.id] || "gamepad")}</div>
              <h2 class="grad">${esc(data.persona.name)}</h2>
              <p>${esc(data.persona.desc)}</p>
            </div>
          </div>`,
      });
    }

    if (data.libraryValue) {
      list.push({
        id: "value",
        duration: 9000,
        // Celebrate the number, not the wait for it
        confetti: () => (data.libraryValue?.total > 0 ? 1500 : 0),
        build: () => {
          const value = data.libraryValue;
          if (value?.pending) {
            const progress = data.libraryValueProgress;
            return `
              <div class="center value">
                <div class="gem spin-soft" ${r("pop", 0.1)}>${icon("gem")}</div>
                <p class="kicker" ${r("up", 0.3)}>${esc(T.valueKicker)}</p>
                <p class="line" ${r("up", 0.5)}>${esc(T.valuePending)}</p>
                <p class="sub value-progress" ${r("up", 0.7)}>${progress ? esc(progressText(progress)) : ""}</p>
              </div>`;
          }
          if (!value) {
            return `
              <div class="center value">
                <div class="gem" ${r("pop", 0.1)}>${icon("gem")}</div>
                <p class="line" ${r("up", 0.3)}>${esc(T.valueFailed)}</p>
              </div>`;
          }
          return `
            <div class="center value">
              <div class="gem" ${r("pop", 0.1)}>${icon("gem")}</div>
              <p class="kicker" ${r("up", 0.3)}>${esc(T.valueKicker)}</p>
              <div class="mega money" ${r("blur", 0.4)}><span class="count" data-money="1" data-to="${value.total}" data-dec="0" data-delay="0.5" data-dur="2.6">${fmtMoney(0)}</span></div>
              <p class="unit" ${r("up", 0.7)}>${esc(value.unit)}</p>
              <p class="line" ${r("up", 2.3)}>${esc(value.line)}</p>
              ${
                value.top?.length
                  ? `<div class="price-tags">
                      <span class="tag-label" ${r("fade", 2.8)}>${esc(T.valueTop)}</span>
                      ${value.top
                        .map(
                          (game, i) =>
                            `<span class="price-tag" ${r("up", 3 + i * 0.15)}><b>${esc(game.title)}</b>${fmtMoney(game.price, 2)}</span>`
                        )
                        .join("")}
                    </div>`
                  : ""
              }
              <p class="hint" ${r("fade", 3.6)}>${esc(T.valueSource)}</p>
            </div>`;
        },
      });
    }

    list.push({
      id: "summary",
      build: () => {
        const goty = top[0];
        const cells = [
          s.playSeconds > 0 && [T.sumHours, fmt(s.hours, decimalsFor(s.hours))],
          s.gamesPlayed > 0 && [T.sumGames, fmt(s.gamesPlayed)],
          ach?.total > 0 && [T.sumAchievements, fmt(ach.total)],
          data.genres?.[0] && [T.sumGenre, data.genres[0].name],
          data.libraryValue?.total > 0 && [T.sumValue, fmtMoney(data.libraryValue.total)],
          s.appLaunches > 0 && [T.sumLaunches, fmt(s.appLaunches)],
          s.downloads > 0 && [T.sumDownloads, fmt(s.downloads)],
        ]
          .filter(Boolean)
          .slice(0, 6);
        return `
          <div class="summary">
            <div class="sum-card" ${r("up", 0.15)}>
              <div class="head">
                <div class="who">
                  <img src="logo.png" alt="" />
                  <div><div class="t1">ASCENDARA REPLAY</div><div class="t2">${esc(T.summaryTitle)}</div></div>
                </div>
                <div class="head-right">
                  ${data.ascend ? `<span class="member-chip">${icon("crown")} ${esc(data.ascend.text.badge)}</span>` : ""}
                  <div class="year">${esc(data.year)}</div>
                </div>
              </div>
              <div class="left">
                ${goty ? `${cover(goty)}<div class="cap">${esc(T.sumTopGame)}</div><div class="gname">${esc(goty.name)}</div>` : ""}
              </div>
              <div class="sum-grid">
                ${cells
                  .map(
                    ([k, v], i) =>
                      `<div class="cell" ${r("up", 0.4 + i * 0.1)}><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div></div>`
                  )
                  .join("")}
                ${
                  data.persona
                    ? `<div class="cell wide" ${r("up", 0.9)}><span class="ico">${icon(PERSONA_ICONS[data.persona.id] || "gamepad")}</span><div><div class="k">${esc(T.sumPersona)}</div><div class="v">${esc(data.persona.name)}</div></div></div>`
                    : ""
                }
              </div>
            </div>
            <div class="summary-actions" ${r("up", 1.1)}>
              <button class="cta ghost" data-action="save">${icon("download")} ${esc(T.saveImage)}</button>
              <button class="cta" data-action="next">${esc(T.continue)} ${icon("arrow")}</button>
            </div>
          </div>`;
      },
    });

    if (data.ascend) {
      const asc = data.ascend;
      const A = asc.text;
      const rows = asc.stats?.rows || [];
      const maxRow = Math.max(1, ...rows.map(row => row.count));
      list.push({
        id: "ascend",
        duration: 14000,
        confetti: 1800,
        build: () => `
          <div class="split ascend">
            <div class="text">
              <span class="eyebrow gold" ${r("up", 0.1)}>${icon("crown")} ${esc(A.eyebrow)}</span>
              <h2 class="headline grad" ${r("up", 0.3, "font-size:4rem;margin-top:1rem")}>${esc(A.title)}</h2>
              <p class="line" ${r("up", 0.9, "margin-top:1.4rem")}>${esc(A.line)}</p>
              ${
                asc.early
                  ? `<div class="early-card" ${r("up", 1.5)}>
                      <div class="tag">${icon("star")} ${esc(A.earlyTag)}</div>
                      <p>${esc(A.earlyText)}</p>
                      ${A.earlyDays ? `<p class="small">${esc(A.earlyDays)}</p>` : ""}
                    </div>`
                  : A.memberSince
                    ? `<span class="pill" ${r("up", 1.5, "margin-top:1.8rem")}>${icon("calendar")} ${esc(A.memberSince)}</span>`
                    : ""
              }
            </div>
            ${
              asc.stats
                ? `<div class="ascend-stats" ${r("right", 0.6)}>
                    <p class="k">${esc(A.statsKicker)}</p>
                    <div class="trials"><span class="count" data-to="${asc.stats.trials}" data-delay="0.9" data-dur="2.2">0</span></div>
                    <p class="k2">${esc(A.trialsUnit)}</p>
                    <div class="funnel">
                      ${rows
                        .map(
                          (row, i) => `
                        <div class="frow ${asc.group === row.id ? "mine" : ""}" ${r("up", 1.6 + i * 0.2)}>
                          <div class="top">
                            <span>${esc(row.label)}${asc.group === row.id ? `<i class="you">${esc(A.you)}</i>` : ""}</span>
                            <b>${fmt(row.count)}</b>
                          </div>
                          <div class="track"><div class="fill" data-w="${(row.count / maxRow) * 100}" data-delay="${1900 + i * 200}"></div></div>
                          <div class="pct">${esc(row.pct)}</div>
                        </div>`
                        )
                        .join("")}
                    </div>
                    <p class="members" ${r("up", 2.4)}>${esc(A.membersLine)}</p>
                    <p class="you-line" ${r("up", 2.9)}>${esc(A.youLine)}</p>
                  </div>`
                : ""
            }
          </div>`,
      });
    }

    list.push({
      id: "thanks",
      confetti: 700,
      build: () => {
        const letters = [...String(T.thanksTitle || "")]
          .map(
            (ch, i) =>
              `<span class="ch" style="--i:${i}">${ch === " " ? "&nbsp;" : esc(ch)}</span>`
          )
          .join("");
        return `
          <div class="center thanks">
            <div class="logo-wrap" ${r("pop", 0.1, "width:5.5rem;height:5.5rem")}>
              <div class="ring"></div><img src="logo.png" alt="" />
            </div>
            <h1>${letters}</h1>
            <p class="line" ${r("up", 1.4)}>${esc(T.thanksLine)}</p>
            <p class="sub" ${r("up", 1.7)}>${esc(T.thanksSub)}</p>
            <div class="actions" ${r("up", 2.1)}>
              <button class="cta ghost" data-action="restart">${icon("replay")} ${esc(T.watchAgain)}</button>
              <button class="cta" data-action="close">${esc(T.close)}</button>
            </div>
          </div>`;
      },
    });

    return list;
  }

  /* ---------- Engine ---------- */

  function setTheme(theme) {
    const root = document.documentElement.style;
    root.setProperty("--c1", theme[0]);
    root.setProperty("--c2", theme[1]);
    root.setProperty("--c3", theme[2]);
  }

  function renderProgress() {
    progress.innerHTML = slides.map(() => '<div class="seg"><i></i></div>').join("");
  }

  function updateProgress() {
    const segs = progress.children;
    const slide = slides[current];
    for (let i = 0; i < segs.length; i++) {
      const fill = segs[i].firstElementChild;
      if (i < current) fill.style.width = "100%";
      else if (i > current) fill.style.width = "0%";
      else if (!slide.duration) fill.style.width = current === 0 ? "0%" : "100%";
      else fill.style.width = `${Math.min(100, (elapsed / slide.duration) * 100)}%`;
    }
  }

  const easeOutExpo = t => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));

  function runCounters(root) {
    root.querySelectorAll(".count").forEach(node => {
      const to = Number(node.dataset.to) || 0;
      const decimals = Number(node.dataset.dec) || 0;
      const delay = (Number(node.dataset.delay) || 0) * 1000;
      const duration = (Number(node.dataset.dur) || 2) * 1000;
      const format = value =>
        node.dataset.money ? fmtMoney(value, decimals) : fmt(value, decimals);
      const started = performance.now() + delay;
      const step = now => {
        if (!node.isConnected) return;
        const t = Math.max(0, (now - started) / duration);
        node.textContent = format(to * easeOutExpo(t));
        if (t < 1) requestAnimationFrame(step);
        else node.textContent = format(to);
      };
      requestAnimationFrame(step);
    });
  }

  function runBars(root) {
    root.querySelectorAll("[data-w]").forEach(node => {
      setTimeout(
        () => (node.style.width = `${node.dataset.w}%`),
        Number(node.dataset.delay) || 0
      );
    });
    root.querySelectorAll("[data-h]").forEach(node => {
      setTimeout(
        () => (node.style.height = `${Math.max(2, node.dataset.h)}%`),
        Number(node.dataset.delay) || 0
      );
    });
  }

  // Big type is sized for typical text; shrink anything that would still spill
  // out of its box (long game names, big numbers, other languages) so every
  // word stays on screen. [selector, most lines it may take; 0 checks width only]
  const FIT = [
    // The reveal masks pad the title, so only its width counts
    [".intro h1", 0],
    [".mega", 1],
    [".headline", 2],
    [".name", 2],
    [".persona-card h2", 2],
    [".s-top h2", 1],
    [".rank .nm", 2],
    [".ach .card .big-text", 3],
    [".sum-grid .cell .v", 1],
    [".sum-card .gname", 2],
    [".sum-card .t2", 1],
    [".goty .stats .lbl", 2],
    [".trials", 1],
    [".price-tag b", 2],
  ];

  // Rendered lines of text: distinct rows among the content's line boxes
  function lineCount(el) {
    const range = document.createRange();
    range.selectNodeContents(el);
    const rows = [];
    for (const rect of range.getClientRects()) {
      if (!rect.width || !rect.height) continue;
      if (!rows.some(top => Math.abs(top - rect.top) < rect.height / 2))
        rows.push(rect.top);
    }
    return rows.length;
  }

  function fitText(root) {
    // Measure counters at their final value, not the 0 they start from
    const counters = [...root.querySelectorAll(".count")].map(node => {
      const before = node.textContent;
      const to = Number(node.dataset.to) || 0;
      const decimals = Number(node.dataset.dec) || 0;
      node.textContent = node.dataset.money ? fmtMoney(to, decimals) : fmt(to, decimals);
      return [node, before];
    });
    for (const [selector, lines] of FIT) {
      for (const el of root.querySelectorAll(selector)) {
        const start = parseFloat(getComputedStyle(el).fontSize);
        const overflows = () => {
          const parent = el.parentElement;
          return (
            el.scrollWidth > el.clientWidth + 1 ||
            (parent && el.offsetWidth > parent.clientWidth + 1) ||
            (lines > 0 && lineCount(el) > lines)
          );
        };
        let size = start;
        while (overflows() && size > start * 0.45) {
          size *= 0.94;
          el.style.fontSize = `${size}px`;
        }
      }
    }
    for (const [node, before] of counters) node.textContent = before;
  }

  function mount(index) {
    const slide = slides[index];
    const el = document.createElement("section");
    el.className = `slide s-${slide.id}`;
    el.innerHTML = slide.build();
    stage.appendChild(el);
    fitText(el);
    void el.offsetWidth;
    requestAnimationFrame(() => {
      el.classList.add("in");
      runCounters(el);
      runBars(el);
    });
    const confettiDelay =
      typeof slide.confetti === "function" ? slide.confetti() : slide.confetti;
    if (confettiDelay) {
      setTimeout(
        () => el.isConnected && burst(slide.id === "thanks" ? 220 : 120),
        confettiDelay
      );
    }
    $("prevBtn").hidden = index === 0;
    $("nextBtn").hidden = index === slides.length - 1;
  }

  function go(index, direction = 1) {
    if (busy || index < 0 || index >= slides.length || index === current) return;
    busy = true;
    const old = stage.firstElementChild;
    current = index;
    elapsed = 0;
    setTheme(slides[index].theme || THEMES[slides[index].id] || THEMES.intro);
    updateProgress();

    sweep.className = "sweep";
    void sweep.offsetWidth;
    sweep.className = `sweep go${direction < 0 ? " back" : ""}`;

    if (old) {
      old.classList.remove("in");
      old.classList.add("out");
      if (direction < 0) old.classList.add("back");
    }
    setTimeout(
      () => {
        if (old) old.remove();
        mount(index);
        busy = false;
      },
      old ? 520 : 0
    );
  }

  const next = () => go(current + 1, 1);
  const prev = () => go(current - 1, -1);

  function setPaused(value) {
    paused = value;
    document.body.classList.toggle("paused", paused);
    $("pauseBtn").innerHTML = icon(paused ? "play" : "pause");
    $("pauseBtn").title = paused ? T.play : T.pause;
  }

  function tick(now) {
    const dt = lastFrame ? now - lastFrame : 0;
    lastFrame = now;
    const slide = slides[current];
    if (slide?.duration && !paused && !busy && document.hasFocus()) {
      elapsed += dt;
      if (elapsed >= slide.duration) next();
      else updateProgress();
    }
    requestAnimationFrame(tick);
  }

  function toast(message) {
    const node = $("toast");
    node.textContent = message;
    node.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => node.classList.remove("show"), 2600);
  }

  async function saveImage() {
    document.body.classList.add("capturing");
    await new Promise(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    );
    const result = await window.replay.saveImage().catch(() => ({ error: true }));
    document.body.classList.remove("capturing");
    if (result?.saved) toast(T.saved);
    else if (result?.error) toast(T.saveFailed);
  }

  function handleAction(action) {
    if (action === "next") next();
    else if (action === "close") window.replay.close();
    else if (action === "save") saveImage();
    else if (action === "restart") go(1, -1);
  }

  /* ---------- Ambient canvases ---------- */

  // Canvas motion is tuned per 60fps frame; scale it by the real frame time so
  // high refresh rate monitors don't run it faster. Capped after a stall.
  const frameScale = (now, last) => (last ? Math.min(3, (now - last) / (1000 / 60)) : 1);

  function startStars() {
    const canvas = $("stars");
    const ctx = canvas.getContext("2d");
    let stars = [];
    let mx = 0;
    let my = 0;
    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      canvas.width = innerWidth * dpr;
      canvas.height = innerHeight * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      stars = Array.from({ length: 140 }, () => ({
        x: Math.random() * innerWidth,
        y: Math.random() * innerHeight,
        z: Math.random() * 0.8 + 0.2,
        p: Math.random() * Math.PI * 2,
      }));
    };
    resize();
    addEventListener("resize", resize);
    addEventListener("mousemove", event => {
      mx = event.clientX / innerWidth - 0.5;
      my = event.clientY / innerHeight - 0.5;
    });
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    let last = 0;
    const draw = now => {
      const k = frameScale(now, last);
      last = now;
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      for (const star of stars) {
        if (!still.matches) star.y -= star.z * 0.12 * k;
        if (star.y < -4) {
          star.y = innerHeight + 4;
          star.x = Math.random() * innerWidth;
        }
        const alpha = 0.25 + 0.55 * star.z * (0.6 + 0.4 * Math.sin(now / 900 + star.p));
        ctx.globalAlpha = alpha;
        ctx.fillStyle = "#fff";
        ctx.beginPath();
        ctx.arc(
          star.x - mx * 24 * star.z,
          star.y - my * 24 * star.z,
          star.z * 1.4,
          0,
          Math.PI * 2
        );
        ctx.fill();
      }
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
  }

  const confetti = { pieces: [], running: false };
  function burst(amount) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const canvas = $("confetti");
    const ctx = canvas.getContext("2d");
    const dpr = window.devicePixelRatio || 1;
    canvas.width = innerWidth * dpr;
    canvas.height = innerHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const styles = getComputedStyle(document.documentElement);
    const colors = [
      styles.getPropertyValue("--c1").trim() || "#7c5cff",
      styles.getPropertyValue("--c2").trim() || "#ff6ec7",
      "#ffffff",
      "#ffd56b",
      "#7dd3fc",
    ];
    for (let i = 0; i < amount; i++) {
      const fromLeft = i % 2 === 0;
      const angle =
        (fromLeft ? -60 : -120) * (Math.PI / 180) + (Math.random() - 0.5) * 0.9;
      const speed = 9 + Math.random() * 9;
      confetti.pieces.push({
        x: fromLeft ? -10 : innerWidth + 10,
        y: innerHeight * (0.55 + Math.random() * 0.3),
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        w: 6 + Math.random() * 6,
        h: 8 + Math.random() * 10,
        rot: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.3,
        color: colors[i % colors.length],
        life: 0,
      });
    }
    if (confetti.running) return;
    confetti.running = true;
    let last = 0;
    const draw = now => {
      const k = frameScale(now, last);
      last = now;
      const drag = Math.pow(0.985, k);
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      confetti.pieces = confetti.pieces.filter(
        p => p.y < innerHeight + 40 && p.life < 420
      );
      for (const p of confetti.pieces) {
        p.life += k;
        p.vy += 0.22 * k;
        p.vx *= drag;
        p.vy *= drag;
        p.x += p.vx * k;
        p.y += p.vy * k;
        p.rot += p.vr * k;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.scale(1, Math.cos(p.life * 0.12));
        ctx.globalAlpha = Math.min(1, (420 - p.life) / 80);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }
      if (confetti.pieces.length) requestAnimationFrame(draw);
      else {
        confetti.running = false;
        ctx.clearRect(0, 0, innerWidth, innerHeight);
      }
    };
    requestAnimationFrame(draw);
  }

  // A theme for the game of the year, from its cover's own colour
  function themeFromCover(src) {
    return new Promise(resolve => {
      if (!src) return resolve(null);
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 24;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, 24, 24);
          const px = ctx.getImageData(0, 0, 24, 24).data;
          let best = null;
          let bestScore = -1;
          const buckets = new Map();
          for (let i = 0; i < px.length; i += 4) {
            const [h, s, l] = rgbToHsl(px[i], px[i + 1], px[i + 2]);
            if (l < 0.12 || l > 0.9) continue;
            const key = Math.round(h * 18);
            const bucket = buckets.get(key) || { h: 0, s: 0, n: 0 };
            bucket.h += h;
            bucket.s += s;
            bucket.n++;
            buckets.set(key, bucket);
          }
          for (const bucket of buckets.values()) {
            const score = bucket.n * (0.4 + bucket.s / bucket.n);
            if (score > bestScore) {
              bestScore = score;
              best = bucket;
            }
          }
          if (!best) return resolve(null);
          const hue = (best.h / best.n) * 360;
          resolve([
            `hsl(${hue} 75% 58%)`,
            `hsl(${(hue + 40) % 360} 80% 62%)`,
            `hsl(${hue} 60% 14%)`,
          ]);
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  function rgbToHsl(r, g, b) {
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return [h / 6, s, l];
  }

  /* ---------- Start ---------- */

  function bindInput() {
    $("closeBtn").innerHTML = icon("x");
    $("prevBtn").innerHTML = icon("left");
    $("nextBtn").innerHTML = icon("right");
    $("closeBtn").title = T.close;
    $("closeBtn").addEventListener("click", () => window.replay.close());
    $("pauseBtn").addEventListener("click", () => setPaused(!paused));
    $("prevBtn").addEventListener("click", prev);
    $("nextBtn").addEventListener("click", next);

    stage.addEventListener("click", event => {
      const button = event.target.closest("[data-action]");
      if (button) return handleAction(button.dataset.action);
      if (event.target.closest("button")) return;
      const id = slides[current]?.id;
      // Story-style taps: the left third goes back, the rest forward
      if (event.clientX < innerWidth * 0.3) prev();
      else if (id !== "summary" && id !== "thanks") next();
    });

    addEventListener("keydown", event => {
      if (event.key === "ArrowRight" || event.key === "Enter") next();
      else if (event.key === "ArrowLeft") prev();
      else if (event.key === " ") {
        event.preventDefault();
        setPaused(!paused);
      } else if (event.key === "Escape") window.replay.close();
    });
  }

  async function start(payload) {
    data = payload || {};
    T = data.text || {};
    document.documentElement.lang = data.locale || "en";
    document.title = `Ascendara Replay ${data.year || ""}`;
    $("markText").textContent = `REPLAY ${data.year || ""}`;
    $("pausedTag").textContent = T.paused || "";
    data.gotyTheme = await themeFromCover(data.topGames?.[0]?.cover);
    slides = buildSlides();
    renderProgress();
    bindInput();
    setPaused(false);
    startStars();
    requestAnimationFrame(tick);
    setTimeout(() => {
      $("loading").classList.add("gone");
      go(0);
    }, 250);
  }

  const progressText = progress =>
    String(T.valueProgress || "")
      .replace("{{current}}", fmt(progress.current))
      .replace("{{total}}", fmt(progress.total));

  // Results that land after the replay started, such as the library value
  function applyUpdate(patch) {
    if (!data || !patch) return;
    if (patch.libraryValueProgress) {
      data.libraryValueProgress = patch.libraryValueProgress;
      const node = document.querySelector(".s-value .value-progress");
      if (node) node.textContent = progressText(patch.libraryValueProgress);
    }
    if (!("libraryValue" in patch)) return;
    data.libraryValue = patch.libraryValue;
    const index = slides.findIndex(slide => slide.id === "value");
    if (index < 0) return;
    if (index === current) {
      // Showing the counter right now: play the slide again with the result
      const old = stage.firstElementChild;
      old?.remove();
      elapsed = 0;
      mount(index);
    } else if (!patch.libraryValue && index > current) {
      slides.splice(index, 1);
      renderProgress();
      updateProgress();
    }
  }

  window.replay.onData(start);
  window.replay.onUpdate(applyUpdate);
})();
