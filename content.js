(() => {
  const PANEL_ID = "cf-friend-solves-panel";
  const REFRESH_MESSAGE = "CF_FRIEND_SOLVES_REFRESH";
  const API_DELAY_MS = 2100;

  const DEFAULT_SYNC_SETTINGS = {
    autoCheck: true,
    useCodeforcesFriends: true,
    manualFallback: false,
    scanCount: 50
  };

  const DEFAULT_LOCAL_SETTINGS = {
    friendHandles: []
  };

  const DEFAULT_SETTINGS = {
    ...DEFAULT_SYNC_SETTINGS,
    ...DEFAULT_LOCAL_SETTINGS
  };

  let activeRun = null;
  let panelState = null;

  function parseProblemFromUrl() {
    const path = decodeURIComponent(window.location.pathname);
    const patterns = [
      { source: "problemset", re: /^\/problemset\/problem\/(\d+)\/([^/]+)\/?$/ },
      { source: "contest", re: /^\/contest\/(\d+)\/problem\/([^/]+)\/?$/ },
      { source: "gym", re: /^\/gym\/(\d+)\/problem\/([^/]+)\/?$/ },
      { source: "group", re: /^\/group\/([^/]+)\/contest\/(\d+)\/problem\/([^/]+)\/?$/ }
    ];

    for (const pattern of patterns) {
      const match = path.match(pattern.re);
      if (!match) {
        continue;
      }

      if (pattern.source === "group") {
        return {
          source: pattern.source,
          groupCode: match[1],
          contestId: Number(match[2]),
          index: match[3]
        };
      }

      return {
        source: pattern.source,
        contestId: Number(match[1]),
        index: match[2]
      };
    }

    return null;
  }

  function collapseText(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function normalizeHandles(value) {
    const raw = Array.isArray(value) ? value.join("\n") : String(value || "");
    const seen = new Set();
    return raw
      .split(/[\s,;]+/)
      .map((handle) => handle.trim())
      .filter(Boolean)
      .filter((handle) => {
        const key = handle.toLowerCase();
        if (seen.has(key)) {
          return false;
        }
        seen.add(key);
        return true;
      });
  }

  function normalizeSettings(values) {
    const settings = { ...DEFAULT_SETTINGS, ...(values || {}) };
    settings.friendHandles = normalizeHandles(settings.friendHandles);
    settings.scanCount = Math.max(1, Math.min(500, Number(settings.scanCount) || DEFAULT_SETTINGS.scanCount));
    settings.autoCheck = Boolean(settings.autoCheck);
    settings.useCodeforcesFriends = Boolean(settings.useCodeforcesFriends);
    settings.manualFallback = Boolean(settings.manualFallback);
    return settings;
  }

  function storageGet(area, keys) {
    return new Promise((resolve, reject) => {
      area.get(keys, (values) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(values || {});
      });
    });
  }

  function storageSet(area, values) {
    return new Promise((resolve, reject) => {
      area.set(values, () => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve();
      });
    });
  }

  function storageRemove(area, keys) {
    return new Promise((resolve, reject) => {
      area.remove(keys, () => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve();
      });
    });
  }

  async function loadSettings() {
    await storageRemove(chrome.storage.local, ["apiKey", "apiSecret"]);

    const [syncValues, localValues] = await Promise.all([
      storageGet(chrome.storage.sync, [...Object.keys(DEFAULT_SYNC_SETTINGS), "friendHandles"]),
      storageGet(chrome.storage.local, DEFAULT_LOCAL_SETTINGS)
    ]);

    let friendHandles = normalizeHandles(localValues.friendHandles);
    if (Object.prototype.hasOwnProperty.call(syncValues, "friendHandles")) {
      const legacyHandles = normalizeHandles(syncValues.friendHandles);
      if (legacyHandles.length > 0) {
        friendHandles = normalizeHandles([...friendHandles, ...legacyHandles]);
        await storageSet(chrome.storage.local, { friendHandles });
      }
      await storageRemove(chrome.storage.sync, "friendHandles");
    }

    return normalizeSettings({
      autoCheck: syncValues.autoCheck ?? DEFAULT_SYNC_SETTINGS.autoCheck,
      useCodeforcesFriends: syncValues.useCodeforcesFriends ?? DEFAULT_SYNC_SETTINGS.useCodeforcesFriends,
      manualFallback: syncValues.manualFallback ?? DEFAULT_SYNC_SETTINGS.manualFallback,
      scanCount: syncValues.scanCount ?? DEFAULT_SYNC_SETTINGS.scanCount,
      friendHandles
    });
  }

  function getPathname(link) {
    try {
      return new URL(link.getAttribute("href"), window.location.origin).pathname;
    } catch (error) {
      return "";
    }
  }

  function isLoggedIntoCodeforces() {
    const langChooserLinks = Array.from(document.querySelectorAll("#header .lang-chooser a[href]"));
    const headerLinks = langChooserLinks.length
      ? langChooserLinks
      : Array.from(document.querySelectorAll("#header a[href]"));
    const scopeLinks = headerLinks.length
      ? headerLinks
      : Array.from(document.querySelectorAll("a[href]"));

    if (scopeLinks.some((link) => /\/logout\/?$/.test(getPathname(link)))) {
      return true;
    }

    if (scopeLinks.some((link) => {
      const pathname = getPathname(link);
      return pathname === "/enter" || pathname === "/register";
    })) {
      return false;
    }

    return Array.from(document.querySelectorAll("a[href]")).some((link) =>
      /\/logout\/?$/.test(getPathname(link))
    );
  }

  function buildFriendsStatusUrl(problem) {
    const index = encodeURIComponent(problem.index);
    const query = "friends=on&verdict=OK&locale=en";

    if (problem.source === "gym") {
      return `${window.location.origin}/gym/${problem.contestId}/status/${index}?${query}`;
    }

    if (problem.source === "group") {
      return `${window.location.origin}/group/${encodeURIComponent(problem.groupCode)}/contest/${problem.contestId}/status/${index}?${query}`;
    }

    return `${window.location.origin}/problemset/status/${problem.contestId}/problem/${index}?${query}`;
  }

  function sameProblem(submission, problem) {
    const submittedProblem = submission && submission.problem ? submission.problem : {};
    return (
      Number(submittedProblem.contestId) === Number(problem.contestId) &&
      String(submittedProblem.index || "").toUpperCase() === String(problem.index || "").toUpperCase()
    );
  }

  function createPanel(problem) {
    const existing = document.getElementById(PANEL_ID);
    if (existing) {
      existing.remove();
    }

    const panel = document.createElement("section");
    panel.id = PANEL_ID;
    panel.className = "cf-friend-solves-panel";

    const header = document.createElement("div");
    header.className = "cf-friend-solves-header";

    const mark = document.createElement("div");
    mark.className = "cf-friend-solves-mark";
    mark.textContent = "AC";

    const headerText = document.createElement("div");
    const title = document.createElement("div");
    title.className = "cf-friend-solves-title";
    title.textContent = "Friend solves";
    const subtitle = document.createElement("div");
    subtitle.className = "cf-friend-solves-subtitle";
    subtitle.textContent = `${problem.contestId}${problem.index}`;
    headerText.append(title, subtitle);

    const refreshButton = document.createElement("button");
    refreshButton.type = "button";
    refreshButton.className = "cf-friend-solves-button";
    refreshButton.dataset.action = "refresh";
    refreshButton.textContent = "Refresh";

    header.append(mark, headerText, refreshButton);

    const body = document.createElement("div");
    body.className = "cf-friend-solves-body";

    const status = document.createElement("div");
    status.className = "cf-friend-solves-status";
    status.dataset.role = "status";
    status.textContent = "Ready.";

    const footer = document.createElement("div");
    footer.className = "cf-friend-solves-footer";

    const statusLink = document.createElement("a");
    statusLink.className = "cf-friend-solves-link-button";
    statusLink.href = buildFriendsStatusUrl(problem);
    statusLink.target = "_blank";
    statusLink.rel = "noopener noreferrer";
    statusLink.textContent = "Open status";

    footer.append(statusLink);
    body.append(status, footer);
    panel.append(header, body);

    refreshButton.addEventListener("click", () => {
      refreshPanel({ force: true });
    });

    insertPanel(panel);
    startFestiveLoop(panel);
    return panel;
  }

  function getActiveSeason(date = new Date()) {
    const month = date.getMonth() + 1; // 1..12
    const day = date.getDate(); // 1..31
    // Winter / Christmas / New Year: December 1 through January 5
    if (month === 12 || (month === 1 && day <= 5)) {
      return "winter";
    }
    return null;
  }

  function startFestiveLoop(panel) {
    if (getActiveSeason() !== "winter") {
      return;
    }
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }

    const layer = document.createElement("div");
    layer.className = "cf-festive-layer";
    layer.setAttribute("aria-hidden", "true");

    const canvas = document.createElement("canvas");
    canvas.className = "cf-festive-canvas";
    layer.append(canvas);
    panel.append(layer);

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }

    let width = 0;
    let height = 0;
    let dpr = 1;

    function syncSize() {
      const rect = panel.getBoundingClientRect();
      const nextW = Math.max(120, Math.round(rect.width));
      const nextH = Math.max(72, Math.round(rect.height));
      const nextDpr = Math.min(1.5, window.devicePixelRatio || 1);
      if (nextW !== width || nextH !== height || nextDpr !== dpr) {
        width = nextW;
        height = nextH;
        dpr = nextDpr;
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }

    syncSize();
    const resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(syncSize) : null;
    if (resizeObserver) {
      resizeObserver.observe(panel);
    }

    // Scene timeline (ms): crisp 1.0s gap between both scenes
    const SNOWMAN_MS = 2800;
    const GAP_MS = 1000;
    const SANTA_MS = 3300;
    const CYCLE_MS = SNOWMAN_MS + GAP_MS + SANTA_MS + GAP_MS;
    const MAX_PARTICLES = 50;
    const FRAME_INTERVAL_MS = 1000 / 30; // smooth 30fps, half the CPU/GPU cost

    const nowDate = new Date();
    const upcomingYear = nowDate.getMonth() === 11 ? nowDate.getFullYear() + 1 : nowDate.getFullYear();
    const SNOWMAN_LINES = [
      "Hi!",
      `Happy New Year\n${upcomingYear}!`,
      "AC soon!",
      "One more\nproblem!",
      "Nice streak!",
      "Keep grinding!"
    ];

    const particles = [];
    const INITIAL_CYCLES = 2;
    let remainingCycles = INITIAL_CYCLES;
    let isSleeping = false;
    let lastTime = performance.now();
    let lastFrameTime = 0;
    let elapsed = 0;
    let lastBounceIdx = -1;
    let dialogueIdx = 0;
    let lastCycleScene = "snowman";
    let sparkleTick = 0;
    let rafId = null;
    let gapTimerId = null;
    let gapCleared = false;
    let stopped = false;

    function spawnSnowPuff(x, y) {
      const room = MAX_PARTICLES - particles.length;
      const count = Math.min(8, room);
      for (let i = 0; i < count; i += 1) {
        const angle = -Math.PI * (0.08 + Math.random() * 0.84);
        const speed = 22 + Math.random() * 48;
        particles.push({
          kind: "puff",
          x: x + (Math.random() - 0.5) * 14,
          y: y - 2,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed * 0.68 - 10,
          r: 1.7 + Math.random() * 2.2,
          age: 0,
          life: 0.4 + Math.random() * 0.25,
          color: i % 3 === 0 ? "#cbe6ff" : "#ffffff"
        });
      }
    }

    function spawnSparkle(x, y) {
      if (particles.length >= MAX_PARTICLES) {
        return;
      }
      const palette = ["#ffffff", "#d9f0ff", "#ffe599", "#ffd166", "#a8d8ff"];
      const isStar = Math.random() < 0.45;
      particles.push({
        kind: isStar ? "star" : "dot",
        x: x + (Math.random() - 0.5) * 6,
        y: y + (Math.random() - 0.5) * 7,
        vx: -18 - Math.random() * 26,
        vy: -5 + Math.random() * 20,
        r: isStar ? 2.8 + Math.random() * 2.6 : 1.2 + Math.random() * 1.8,
        rot: Math.random() * Math.PI,
        vrot: (Math.random() - 0.5) * 4.5,
        twinklePhase: Math.random() * Math.PI * 2,
        age: 0,
        life: 0.55 + Math.random() * 0.55,
        color: palette[Math.floor(Math.random() * palette.length)]
      });
    }

    // Fast GPU-friendly glow star (zero shadowBlur!)
    function drawFourPointStar(x, y, outerR, rot, color, alpha) {
      const a = Math.max(0, alpha);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      ctx.fillStyle = color;

      // Soft outer halo circle (cheap replacement for shadowBlur)
      ctx.globalAlpha = a * 0.28;
      ctx.beginPath();
      ctx.arc(0, 0, outerR * 1.15, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = a;
      ctx.beginPath();
      const innerR = outerR * 0.32;
      for (let i = 0; i < 8; i += 1) {
        const r = i % 2 === 0 ? outerR : innerR;
        const ang = (i * Math.PI) / 4;
        if (i === 0) {
          ctx.moveTo(Math.cos(ang) * r, Math.sin(ang) * r);
        } else {
          ctx.lineTo(Math.cos(ang) * r, Math.sin(ang) * r);
        }
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    function updateAndDrawParticles(dt) {
      for (let i = particles.length - 1; i >= 0; i -= 1) {
        const p = particles[i];
        p.age += dt;
        if (p.age >= p.life) {
          particles.splice(i, 1);
          continue;
        }
        const t = p.age / p.life;
        if (p.kind === "puff") {
          p.vy += 120 * dt;
          p.vx *= 0.94;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          const r = p.r * (0.8 + t * 0.65);
          ctx.globalAlpha = (1 - t) * 0.32;
          ctx.fillStyle = "#9ec5e8";
          ctx.beginPath();
          ctx.arc(p.x, p.y, r + 1.1, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = (1 - t) * 0.92;
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
          ctx.fill();
        } else if (p.kind === "star") {
          p.vy += 16 * dt;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.rot += p.vrot * dt;
          const twinkle = 0.55 + 0.45 * Math.sin(p.age * 16 + p.twinklePhase);
          drawFourPointStar(p.x, p.y, p.r * (1 - t * 0.35), p.rot, p.color, (1 - t) * twinkle);
        } else {
          p.vy += 20 * dt;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          const twinkle = 0.6 + 0.4 * Math.sin(p.age * 18 + p.twinklePhase);
          const alpha = (1 - t) * twinkle;
          const r = p.r * (1 - t * 0.3);
          ctx.fillStyle = p.color;
          ctx.globalAlpha = alpha * 0.3;
          ctx.beginPath();
          ctx.arc(p.x, p.y, r * 2.1, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = alpha * 0.95;
          ctx.beginPath();
          ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    }

    function drawShadedBall(cx, cy, r) {
      const grad = ctx.createRadialGradient(cx - r * 0.34, cy - r * 0.34, r * 0.1, cx, cy, r);
      grad.addColorStop(0, "#ffffff");
      grad.addColorStop(0.68, "#eaf3fc");
      grad.addColorStop(1, "#9bb7d6");
      ctx.fillStyle = grad;
      ctx.strokeStyle = "#6c8db3";
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    function drawSnowmanFrame(progress, tSec) {
      const groundY = height - 7;
      const x = -28 + progress * (width + 58);

      // 4 snappy Pixar-lamp parabolic hops across the box
      const numHops = 4;
      const hopFloat = progress * numHops;
      const hopIdx = Math.min(numHops - 1, Math.floor(hopFloat));
      const u = hopFloat - hopIdx; // 0..1 within one hop

      const hopPeak = [38, 48, 42, 34][hopIdx];
      let yOffset = 0;
      let scaleX = 1;
      let scaleY = 1;
      let tilt = 0;

      // Crisp anticipation -> parabolic leap -> impact squash
      if (u < 0.14) {
        const k = u / 0.14;
        const crouch = Math.sin(k * Math.PI);
        scaleX = 1 + crouch * 0.24;
        scaleY = 1 - crouch * 0.24;
        tilt = -0.14 * crouch;
      } else if (u < 0.86) {
        const k = (u - 0.14) / 0.72;
        const parabola = 4 * k * (1 - k);
        yOffset = parabola * hopPeak;
        const vel = (1 - 2 * k); // +1 takeoff, 0 apex, -1 landing
        const stretch = Math.abs(vel) * 0.2;
        scaleX = 1 - stretch * 0.65;
        scaleY = 1 + stretch;
        tilt = vel > 0 ? 0.16 * vel : -0.1 * Math.abs(vel);
      } else {
        const k = (u - 0.86) / 0.14;
        const squash = Math.sin(k * Math.PI);
        scaleX = 1 + squash * 0.28;
        scaleY = 1 - squash * 0.26;
        tilt = 0.08 * squash;
        if (lastBounceIdx !== hopIdx) {
          lastBounceIdx = hopIdx;
          spawnSnowPuff(x, groundY);
        }
      }

      const fade = Math.min(1, progress / 0.06, (1 - progress) / 0.06);

      // Ground shadow shrinks and softens with jump height
      const altRatio = Math.min(1, yOffset / 50);
      ctx.save();
      ctx.globalAlpha = fade * (0.38 - altRatio * 0.22);
      ctx.fillStyle = "#1e3a5f";
      ctx.beginPath();
      ctx.ellipse(x, groundY + 1, 14 * (1 - altRatio * 0.45), 3.6 * (1 - altRatio * 0.35), 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Secondary-motion physics for arms, scarf & hat lag
      const scarfWhip = Math.sin(tSec * 14) * 3 - yOffset * 0.14;
      const armLift = (yOffset / 48) * 0.55;
      const hatLag = (scaleY - 1) * -4;

      ctx.save();
      ctx.globalAlpha = fade * 0.96;
      ctx.translate(x, groundY - yOffset);
      ctx.rotate(tilt);
      ctx.scale(scaleX, scaleY);

      // Expressive twig arms swinging upward with jump
      ctx.strokeStyle = "#6d4c33";
      ctx.lineWidth = 2.0;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-9, -22);
      ctx.lineTo(-18, -26 - armLift * 14);
      ctx.moveTo(-14.5, -24.5 - armLift * 8);
      ctx.lineTo(-16.5, -29.5 - armLift * 12);
      ctx.moveTo(9, -22);
      ctx.lineTo(18, -26 - armLift * 14);
      ctx.moveTo(14.5, -24.5 - armLift * 8);
      ctx.lineTo(16.5, -29.5 - armLift * 12);
      ctx.stroke();

      // 3 vibrant 3D snowballs
      drawShadedBall(0, -10.5, 11.2);
      drawShadedBall(0, -23.5, 8.6);
      drawShadedBall(0, -34.2, 6.7);

      // Coal buttons
      ctx.fillStyle = "#1e293b";
      ctx.beginPath();
      ctx.arc(1.2, -24.2, 1.25, 0, Math.PI * 2);
      ctx.arc(1.4, -19.8, 1.25, 0, Math.PI * 2);
      ctx.arc(1.5, -11.5, 1.35, 0, Math.PI * 2);
      ctx.fill();

      // Vibrant crimson scarf + flowing tail
      ctx.strokeStyle = "#e11d48";
      ctx.lineWidth = 3.8;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-7.2, -29.2);
      ctx.quadraticCurveTo(0, -27.2, 7.2, -29.2);
      ctx.stroke();

      ctx.strokeStyle = "#be123c";
      ctx.lineWidth = 3.4;
      ctx.beginPath();
      ctx.moveTo(-3.5, -28.4);
      ctx.quadraticCurveTo(-11, -26 + scarfWhip * 0.6, -16 - Math.abs(scarfWhip) * 0.5, -21 + scarfWhip);
      ctx.stroke();
      // Gold scarf fringe tip
      ctx.fillStyle = "#fbbf24";
      ctx.beginPath();
      ctx.arc(-16 - Math.abs(scarfWhip) * 0.5, -21 + scarfWhip, 1.5, 0, Math.PI * 2);
      ctx.fill();

      // Eyes, rosy cheeks, cheerful carrot nose
      ctx.fillStyle = "rgba(251, 113, 133, 0.55)";
      ctx.beginPath();
      ctx.ellipse(-2.6, -32.8, 1.6, 0.9, 0, 0, Math.PI * 2);
      ctx.ellipse(4.4, -32.8, 1.6, 0.9, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = "#0f172a";
      ctx.beginPath();
      ctx.arc(-1.2, -35.2, 1.05, 0, Math.PI * 2);
      ctx.arc(3.4, -35.2, 1.05, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = "#f97316";
      ctx.beginPath();
      ctx.moveTo(1.5, -34.2);
      ctx.lineTo(9.8, -32.8);
      ctx.lineTo(1.5, -31.8);
      ctx.closePath();
      ctx.fill();

      // Classic top hat with red ribbon & subtle vertical lag
      ctx.save();
      ctx.translate(0, -40 + hatLag);
      ctx.rotate(-0.12);
      ctx.fillStyle = "#1e293b";
      ctx.beginPath();
      ctx.ellipse(0, 0.8, 8.6, 1.8, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(-5.6, -7.8, 11.2, 8.4);
      ctx.fillStyle = "#e11d48";
      ctx.fillRect(-5.6, -2.1, 11.2, 1.9);
      ctx.fillStyle = "#fbbf24";
      ctx.fillRect(1.2, -2.4, 2.3, 2.5);
      ctx.restore();

      ctx.restore();

      // Cute rotating speech bubble (supports crisp 1- and 2-line messages)
      if (progress > 0.18 && progress < 0.84) {
        const bp = (progress - 0.18) / 0.66;
        const pop = Math.min(1, bp / 0.13, (1 - bp) / 0.17);
        const easeScale = 0.68 + 0.32 * (1 - Math.pow(1 - pop, 3));
        const rawText = SNOWMAN_LINES[dialogueIdx % SNOWMAN_LINES.length];
        const lines = rawText.split("\n");

        ctx.save();
        ctx.font = "700 9.5px Verdana, Arial, sans-serif";
        const padX = 8;
        const padY = 5;
        const lineH = 11.5;
        let maxLineW = 0;
        for (const line of lines) {
          maxLineW = Math.max(maxLineW, ctx.measureText(line).width);
        }
        const bw = Math.ceil(maxLineW) + padX * 2;
        const bh = Math.ceil(lines.length * lineH) + padY * 2;
        const placeRight = x < width * 0.54;
        const rawBx = placeRight ? x + 16 : x - bw - 16;
        const rawBy = groundY - yOffset - 40 - bh * 0.55;
        const bx = Math.max(5, Math.min(width - bw - 5, rawBx));
        const by = Math.max(5, Math.min(height - bh - 5, rawBy));

        ctx.globalAlpha = pop * 0.97;
        ctx.translate(bx + bw / 2, by + bh / 2);
        ctx.scale(easeScale, easeScale);
        ctx.translate(-(bx + bw / 2), -(by + bh / 2));

        // Flat GPU-friendly subtle drop shadow (no shadowBlur!)
        const r = 7;
        ctx.fillStyle = "rgba(30, 58, 95, 0.14)";
        ctx.beginPath();
        ctx.moveTo(bx + r + 1, by + 2);
        ctx.lineTo(bx + bw - r + 1, by + 2);
        ctx.quadraticCurveTo(bx + bw + 1, by + 2, bx + bw + 1, by + r + 2);
        ctx.lineTo(bx + bw + 1, by + bh - r + 2);
        ctx.quadraticCurveTo(bx + bw + 1, by + bh + 2, bx + bw - r + 1, by + bh + 2);
        ctx.lineTo(bx + r + 1, by + bh + 2);
        ctx.quadraticCurveTo(bx + 1, by + bh + 2, bx + 1, by + bh - r + 2);
        ctx.lineTo(bx + 1, by + r + 2);
        ctx.quadraticCurveTo(bx + 1, by + 2, bx + r + 1, by + 2);
        ctx.closePath();
        ctx.fill();

        // Rounded bubble with crisp ice-blue rim
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#5b89b8";
        ctx.lineWidth = 1.25;

        ctx.beginPath();
        ctx.moveTo(bx + r, by);
        ctx.lineTo(bx + bw - r, by);
        ctx.quadraticCurveTo(bx + bw, by, bx + bw, by + r);
        ctx.lineTo(bx + bw, by + bh - r);
        ctx.quadraticCurveTo(bx + bw, by + bh, bx + bw - r, by + bh);
        ctx.lineTo(bx + r, by + bh);
        ctx.quadraticCurveTo(bx, by + bh, bx, by + bh - r);
        ctx.lineTo(bx, by + r);
        ctx.quadraticCurveTo(bx, by, bx + r, by);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Tiny pointer tail toward the snowman's head
        const tx = placeRight ? bx + 1 : bx + bw - 1;
        const ty = by + bh * 0.62;
        const tipX = placeRight ? bx - 5 : bx + bw + 5;
        const tipY = ty + 3;
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.moveTo(tx, ty - 3);
        ctx.lineTo(tipX, tipY);
        ctx.lineTo(tx, ty + 3);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(tx, ty - 3);
        ctx.lineTo(tipX, tipY);
        ctx.lineTo(tx, ty + 3);
        ctx.stroke();

        // Crisp centered text lines
        ctx.textBaseline = "middle";
        ctx.textAlign = "center";
        const firstLineY = by + padY + lineH / 2;
        for (let i = 0; i < lines.length; i += 1) {
          const isYearLine = /^\d{4}!$/.test(lines[i]);
          ctx.fillStyle = isYearLine ? "#c81e3a" : "#1d3557";
          ctx.fillText(lines[i], bx + bw / 2, firstLineY + i * lineH);
        }
        ctx.restore();
      }
    }

    function drawReindeer(rx, ry, phase, isLead) {
      const gallop = Math.sin(phase);
      const lift = Math.sin(phase - 0.5) * 2.2;
      ctx.save();
      ctx.translate(rx, ry + lift);
      ctx.rotate(-0.08 + gallop * 0.06);

      // Articulated legs (front & back pairs swinging out of phase)
      const fA = Math.sin(phase) * 5.2;
      const bA = Math.sin(phase + Math.PI * 0.92) * 5.5;
      ctx.strokeStyle = isLead ? "#5c3420" : "#6b3f28";
      ctx.lineWidth = 2.0;
      ctx.lineCap = "round";

      // Back legs
      ctx.beginPath();
      ctx.moveTo(-6, 1.5);
      ctx.lineTo(-9 - bA * 0.8, 7.5);
      ctx.moveTo(-5, 1.5);
      ctx.lineTo(-7 + bA * 0.5, 8);
      // Front legs
      ctx.moveTo(5.5, 1.5);
      ctx.lineTo(9 + fA, 7);
      ctx.moveTo(4.5, 1.5);
      ctx.lineTo(7 - fA * 0.5, 7.8);
      ctx.stroke();

      // Tail
      ctx.fillStyle = "#f5e6d3";
      ctx.beginPath();
      ctx.arc(-9.2, -0.5, 1.6, 0, Math.PI * 2);
      ctx.fill();

      // Warm brown body & chest
      const bodyGrad = ctx.createLinearGradient(-9, -4, 9, 4);
      bodyGrad.addColorStop(0, isLead ? "#7a4429" : "#8b4f30");
      bodyGrad.addColorStop(1, isLead ? "#a05b38" : "#ad643e");
      ctx.fillStyle = bodyGrad;
      ctx.beginPath();
      ctx.ellipse(0, 0, 8.8, 4.1, 0, 0, Math.PI * 2);
      ctx.fill();

      // Neck & head
      ctx.beginPath();
      ctx.moveTo(4.5, -1.5);
      ctx.lineTo(9.2, -8.8);
      ctx.lineTo(12.2, -6.5);
      ctx.lineTo(8.2, 1.2);
      ctx.closePath();
      ctx.fill();

      ctx.beginPath();
      ctx.ellipse(11.6, -7.8, 4.2, 2.5, -0.2, 0, Math.PI * 2);
      ctx.fill();

      // Golden harness bell collar
      ctx.strokeStyle = "#dc2626";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(6.2, -3.5);
      ctx.lineTo(9.5, -1.2);
      ctx.stroke();
      ctx.fillStyle = "#fbbf24";
      ctx.beginPath();
      ctx.arc(8.2, -2.0, 1.35, 0, Math.PI * 2);
      ctx.fill();

      // Antlers
      ctx.strokeStyle = "#4a2c1d";
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(9.5, -10);
      ctx.lineTo(7.2, -15.5);
      ctx.moveTo(8.3, -13);
      ctx.lineTo(10.6, -15);
      ctx.moveTo(10.6, -9.8);
      ctx.lineTo(12.5, -14.8);
      ctx.stroke();

      // Eye
      ctx.fillStyle = "#0f172a";
      ctx.beginPath();
      ctx.arc(12.2, -8.4, 0.75, 0, Math.PI * 2);
      ctx.fill();

      // Lead reindeer glowing red nose aura!
      if (isLead) {
        const glow = ctx.createRadialGradient(15.6, -7.8, 0.5, 15.6, -7.8, 12);
        glow.addColorStop(0, "rgba(255, 45, 70, 0.95)");
        glow.addColorStop(0.35, "rgba(255, 65, 90, 0.45)");
        glow.addColorStop(1, "rgba(255, 65, 90, 0)");
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(15.6, -7.8, 12, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = "#ff1f3d";
        ctx.beginPath();
        ctx.arc(15.4, -7.8, 1.9, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = "#2b1810";
        ctx.beginPath();
        ctx.arc(15.2, -7.8, 1.0, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }

    function drawSantaFrame(progress, tSec) {
      const sleighWidth = 148;
      const sx = -sleighWidth - 6 + progress * (width + sleighWidth + 28);
      const baseY = height * 0.46;
      const waveY = baseY + Math.sin(progress * Math.PI * 2.2) * 14;
      const slopeAngle = Math.cos(progress * Math.PI * 2.2) * 0.14;
      const fade = Math.min(1, progress / 0.08, (1 - progress) / 0.08);

      // Lightweight sparkle emitter behind the golden runners
      sparkleTick += 1;
      spawnSparkle(sx + 4, waveY + 10);
      if (sparkleTick % 2 === 0) {
        spawnSparkle(sx + 18, waveY + 6);
      }

      ctx.save();
      ctx.globalAlpha = fade * 0.95;
      ctx.translate(sx, waveY);
      ctx.rotate(slopeAngle);

      // Reindeer positions (3 articulated reindeer pulling the sleigh)
      const d1 = { x: 76, y: 1.5, phase: tSec * 14 };
      const d2 = { x: 103, y: -1.5, phase: tSec * 14 + 1.3 };
      const d3 = { x: 130, y: -4.2, phase: tSec * 14 + 2.5 };

      // Graceful gold-tinted reins linking sleigh to each reindeer
      ctx.strokeStyle = "#b45309";
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(42, 1);
      ctx.quadraticCurveTo(58, 3 + Math.sin(tSec * 12) * 1.6, d1.x + 7, d1.y - 2);
      ctx.lineTo(d2.x + 7, d2.y - 2);
      ctx.lineTo(d3.x + 7, d3.y - 2);
      ctx.stroke();

      drawReindeer(d1.x, d1.y, d1.phase, false);
      drawReindeer(d2.x, d2.y, d2.phase, false);
      drawReindeer(d3.x, d3.y, d3.phase, true);

      // Toy sack in the back of the sleigh
      ctx.fillStyle = "#7c5838";
      ctx.beginPath();
      ctx.ellipse(15, -5.5, 7.5, 8.2, -0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fbbf24";
      ctx.fillRect(10, -11.5, 8, 2);

      // Santa torso, beard, and fluttering red hat!
      const hatWave = Math.sin(tSec * 16) * 2.5;
      ctx.fillStyle = "#dc2626";
      ctx.beginPath();
      ctx.ellipse(27, -4.5, 6.2, 8.5, 0.1, 0, Math.PI * 2);
      ctx.fill();
      // White coat trim
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(22, -9);
      ctx.lineTo(32, -9);
      ctx.stroke();
      // Head & beard
      ctx.fillStyle = "#fde6cc";
      ctx.beginPath();
      ctx.arc(27.5, -13.5, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(29.8, -11.2, 3.6, 0, Math.PI * 2);
      ctx.fill();
      // Pointed flowing Santa hat + pom-pom
      ctx.fillStyle = "#dc2626";
      ctx.beginPath();
      ctx.moveTo(23.2, -15.5);
      ctx.quadraticCurveTo(21, -21, 14, -18 + hatWave);
      ctx.lineTo(29.8, -16.8);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(13.5, -18 + hatWave, 2.2, 0, Math.PI * 2);
      ctx.fill();

      // Ornate crimson & gold curved sleigh
      const sleighGrad = ctx.createLinearGradient(2, -8, 42, 11);
      sleighGrad.addColorStop(0, "#991b1b");
      sleighGrad.addColorStop(0.55, "#dc2626");
      sleighGrad.addColorStop(1, "#b91c1c");
      ctx.fillStyle = sleighGrad;
      ctx.beginPath();
      ctx.moveTo(4, -5);
      ctx.quadraticCurveTo(2, 6, 12, 7.5);
      ctx.lineTo(37, 7.5);
      ctx.quadraticCurveTo(44, 6.5, 45, -1.5);
      ctx.lineTo(38, -1.5);
      ctx.quadraticCurveTo(36, 1.5, 31, 1.5);
      ctx.lineTo(13, 1.5);
      ctx.quadraticCurveTo(9, 1.5, 8.5, -5);
      ctx.closePath();
      ctx.fill();

      // Gold rim trim & classic curled runner
      ctx.strokeStyle = "#f59e0b";
      ctx.lineWidth = 2.0;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(4, -5);
      ctx.quadraticCurveTo(7.5, -5.5, 9, -2);
      ctx.lineTo(44, -1.5);
      ctx.stroke();

      ctx.strokeStyle = "#d97706";
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(2, 12.2);
      ctx.lineTo(39, 12.2);
      ctx.quadraticCurveTo(47, 12.2, 48.5, 6);
      ctx.quadraticCurveTo(49, 2.5, 45.5, 2.8);
      ctx.moveTo(14, 7.5);
      ctx.lineTo(14, 12.2);
      ctx.moveTo(33, 7.5);
      ctx.lineTo(33, 12.2);
      ctx.stroke();

      ctx.restore();
    }

    function stopTimers() {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (gapTimerId !== null) {
        window.clearTimeout(gapTimerId);
        gapTimerId = null;
      }
    }

    function cleanup() {
      stopped = true;
      stopTimers();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      panel.removeEventListener("mouseenter", onPanelHover);
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
    }

    function scheduleNextFrame() {
      if (!stopped && !isSleeping && !document.hidden && rafId === null && gapTimerId === null) {
        rafId = window.requestAnimationFrame(frame);
      }
    }

    function onVisibilityChange() {
      if (stopped) {
        return;
      }
      if (document.hidden) {
        stopTimers();
      } else if (!isSleeping) {
        lastTime = performance.now();
        lastFrameTime = 0;
        scheduleNextFrame();
      }
    }

    function onPanelHover() {
      if (stopped || !isSleeping) {
        return;
      }
      isSleeping = false;
      remainingCycles = 1;
      elapsed = 0;
      lastBounceIdx = -1;
      gapCleared = false;
      lastTime = performance.now();
      lastFrameTime = 0;
      scheduleNextFrame();
    }

    document.addEventListener("visibilitychange", onVisibilityChange);
    panel.addEventListener("mouseenter", onPanelHover);

    function frame(now) {
      rafId = null;
      if (!document.body.contains(panel)) {
        cleanup();
        return;
      }
      if (document.hidden || isSleeping) {
        return;
      }

      // Smooth 30fps cap to keep CPU/GPU usage very low
      if (lastFrameTime && now - lastFrameTime < FRAME_INTERVAL_MS) {
        scheduleNextFrame();
        return;
      }
      lastFrameTime = now;

      const rawDt = (now - lastTime) / 1000;
      lastTime = now;
      const dt = Math.min(0.05, Math.max(0.001, rawDt));

      elapsed = (elapsed + dt * 1000) % CYCLE_MS;
      const tSec = now / 1000;

      const inGap1 = elapsed >= SNOWMAN_MS && elapsed < SNOWMAN_MS + GAP_MS;
      const inGap2 = elapsed >= SNOWMAN_MS + GAP_MS + SANTA_MS;

      if ((inGap1 || inGap2) && particles.length === 0) {
        lastBounceIdx = -1;
        if (!gapCleared) {
          ctx.clearRect(0, 0, width, height);
          gapCleared = true;
        }
        if (inGap2) {
          remainingCycles -= 1;
          if (remainingCycles <= 0) {
            isSleeping = true;
            elapsed = 0;
            lastCycleScene = "snowman";
            dialogueIdx = (dialogueIdx + 1) % SNOWMAN_LINES.length;
            return;
          }
        }
        const remainingMs = inGap1
          ? (SNOWMAN_MS + GAP_MS - elapsed)
          : (CYCLE_MS - elapsed);
        gapTimerId = window.setTimeout(() => {
          gapTimerId = null;
          gapCleared = false;
          if (inGap1) {
            elapsed = SNOWMAN_MS + GAP_MS;
          } else {
            elapsed = 0;
          }
          lastTime = performance.now();
          lastFrameTime = 0;
          scheduleNextFrame();
        }, Math.max(40, Math.round(remainingMs)));
        return;
      }

      gapCleared = false;
      ctx.clearRect(0, 0, width, height);

      if (elapsed < SNOWMAN_MS) {
        if (lastCycleScene !== "snowman") {
          lastCycleScene = "snowman";
          dialogueIdx = (dialogueIdx + 1) % SNOWMAN_LINES.length;
        }
        const progress = elapsed / SNOWMAN_MS;
        drawSnowmanFrame(progress, tSec);
      } else if (inGap1 || inGap2) {
        lastBounceIdx = -1;
      } else {
        lastCycleScene = "santa";
        const progress = (elapsed - SNOWMAN_MS - GAP_MS) / SANTA_MS;
        drawSantaFrame(progress, tSec);
      }

      updateAndDrawParticles(dt);
      scheduleNextFrame();
    }

    scheduleNextFrame();
    return cleanup;
  }

  function insertPanel(panel) {
    const sidebar = document.querySelector("#sidebar, .sidebar");
    if (sidebar) {
      sidebar.prepend(panel);
      return;
    }

    const problemStatement = document.querySelector(".problem-statement");
    if (problemStatement && problemStatement.parentElement) {
      problemStatement.parentElement.insertBefore(panel, problemStatement);
      return;
    }

    const pageContent = document.querySelector("#pageContent") || document.body;
    pageContent.prepend(panel);
  }

  function setStatus(text, tone = "") {
    if (!panelState || !panelState.panel) {
      return;
    }

    const status = panelState.panel.querySelector('[data-role="status"]');
    if (status) {
      status.textContent = text;
      status.dataset.tone = tone;
    }
  }

  function setBusy(isBusy) {
    if (!panelState || !panelState.panel) {
      return;
    }

    const button = panelState.panel.querySelector('[data-action="refresh"]');
    if (button) {
      button.disabled = isBusy;
    }
  }

  function renderSummary(items) {
    if (!panelState) {
      return;
    }
    panelState.results = items;
  }

  function parseStatusPage(html, problem) {
    const documentFromHtml = new DOMParser().parseFromString(html, "text/html");
    const rows = Array.from(documentFromHtml.querySelectorAll("tr[data-submission-id], table.status-frame-datatable tr"));
    const byHandle = new Map();

    for (const row of rows) {
      const cells = Array.from(row.children).filter((child) => child.tagName === "TD");
      if (cells.length < 6) {
        continue;
      }

      const submissionId = row.getAttribute("data-submission-id") || extractFirstNumber(cells[0].textContent);
      if (!submissionId) {
        continue;
      }

      if (!isAcceptedVerdictCell(row, cells[5])) {
        continue;
      }

      if (!rowMatchesProblem(cells[3], problem)) {
        continue;
      }

      const handleLink = cells[2].querySelector('a[href*="/profile/"]');
      const handle = handleLink ? collapseText(handleLink.textContent) : collapseText(cells[2].textContent);
      if (!handle || byHandle.has(handle.toLowerCase())) {
        continue;
      }

      byHandle.set(handle.toLowerCase(), {
        source: "friends-status",
        handle
      });
    }

    return Array.from(byHandle.values());
  }

  function isAcceptedVerdictCell(row, verdictCell) {
    const rowAttr = (row.getAttribute && row.getAttribute("submissionverdict")) || "";
    if (/^OK$/i.test(rowAttr)) {
      return true;
    }

    if (verdictCell.querySelector && verdictCell.querySelector('[submissionverdict="OK"], .verdict-accepted')) {
      return true;
    }

    const verdict = collapseText(verdictCell.textContent);
    return /^(Accepted|OK|Happy New Year!?|Merry Christmas!?)$/i.test(verdict);
  }

  function extractFirstNumber(value) {
    const match = String(value || "").match(/\d+/);
    return match ? match[0] : "";
  }

  function rowMatchesProblem(problemCell, problem) {
    const problemLink = problemCell.querySelector ? problemCell.querySelector('a[href*="/problem/"]') : null;
    if (problemLink) {
      const href = problemLink.getAttribute("href") || "";
      let pathname = "";
      try {
        pathname = decodeURIComponent(new URL(href, window.location.origin).pathname);
      } catch (error) {
        pathname = "";
      }

      if (pathname) {
        const expectedIndex = String(problem.index || "").toUpperCase();
        const match = pathname.match(/^\/(?:(?:group\/([^/]+)\/)?contest|gym|problemset\/problem)\/(\d+)(?:\/problem)?\/([^/]+)\/?$/i);
        if (match) {
          const matchedGroup = match[1] || "";
          const matchedContestId = Number(match[2]);
          const matchedIndex = String(match[3] || "").toUpperCase();
          if (problem.source === "group" && matchedGroup && matchedGroup.toLowerCase() !== String(problem.groupCode || "").toLowerCase()) {
            return false;
          }
          return matchedContestId === Number(problem.contestId) && matchedIndex === expectedIndex;
        }
      }
    }

    return looksLikeCurrentProblem(collapseText(problemCell.textContent), problem);
  }

  function looksLikeCurrentProblem(problemText, problem) {
    const text = String(problemText || "").trim().toUpperCase();
    const index = String(problem.index || "").toUpperCase();
    const fullId = `${problem.contestId}${index}`;
    const escapedFull = fullId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const escapedIndex = index.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    return new RegExp(`^${escapedFull}(?:\\s*-|\\s|$)`).test(text) ||
      new RegExp(`^${escapedIndex}(?:\\s*-|\\s|$)`).test(text);
  }

  async function fetchFriendStatus(problem, signal) {
    const response = await fetch(buildFriendsStatusUrl(problem), {
      credentials: "include",
      signal
    });

    if (!response.ok) {
      throw new Error(`Status page returned ${response.status}.`);
    }

    const html = await response.text();
    return parseStatusPage(html, problem);
  }

  async function scanManualHandles(problem, settings, signal) {
    const results = [];
    const errors = [];

    for (let index = 0; index < settings.friendHandles.length; index += 1) {
      if (signal.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }

      if (index > 0) {
        await sleep(API_DELAY_MS, signal);
      }

      const handle = settings.friendHandles[index];
      setStatus(`Checking ${index + 1}/${settings.friendHandles.length}: ${handle}`);

      try {
        const item = await scanOneHandle(problem, handle, settings.scanCount, signal);
        if (item) {
          results.push(item);
        }
      } catch (error) {
        errors.push(`${handle}: ${error.message || "request failed"}`);
      }
    }

    return { results, errors };
  }

  async function scanOneHandle(problem, handle, scanCount, signal) {
    const params = new URLSearchParams({
      contestId: String(problem.contestId),
      handle,
      from: "1",
      count: String(scanCount)
    });
    const url = `${window.location.origin}/api/contest.status?${params.toString()}`;
    const response = await fetch(url, { credentials: "include", signal });

    if (!response.ok) {
      throw new Error(`API returned ${response.status}`);
    }

    const payload = await response.json();
    if (payload.status !== "OK") {
      throw new Error(payload.comment || "Codeforces API failed");
    }

    const accepted = payload.result.find((submission) => {
      return submission.verdict === "OK" && sameProblem(submission, problem);
    });

    if (!accepted) {
      return null;
    }

    return {
      source: "manual-api",
      handle
    };
  }

  function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(resolve, ms);
      signal.addEventListener(
        "abort",
        () => {
          window.clearTimeout(timer);
          reject(new DOMException("Aborted", "AbortError"));
        },
        { once: true }
      );
    });
  }

  function mergeResults(primary, secondary) {
    const merged = new Map();
    for (const item of [...primary, ...secondary]) {
      const key = item.handle.toLowerCase();
      if (!merged.has(key)) {
        merged.set(key, item);
      }
    }
    return Array.from(merged.values()).sort((a, b) => a.handle.localeCompare(b.handle));
  }

  async function refreshPanel(options = {}) {
    if (!panelState) {
      return;
    }

    if (activeRun) {
      activeRun.abort();
    }

    const controller = new AbortController();
    activeRun = controller;
    setBusy(true);
    renderSummary([]);
    setStatus("Checking...", "");

    try {
      const settings = await loadSettings();
      panelState.settings = settings;

      const notes = [];
      let friendStatusResults = [];
      let manualResults = [];
      let manualErrors = [];

      if (settings.useCodeforcesFriends) {
        if (isLoggedIntoCodeforces()) {
          friendStatusResults = await fetchFriendStatus(panelState.problem, controller.signal);
        } else {
          notes.push("Log in for friends filter.");
        }
      }

      const shouldRunManualFallback =
        settings.manualFallback &&
        settings.friendHandles.length > 0 &&
        (options.force || friendStatusResults.length === 0);

      if (shouldRunManualFallback) {
        const manual = await scanManualHandles(panelState.problem, settings, controller.signal);
        manualResults = manual.results;
        manualErrors = manual.errors;
      }

      const results = mergeResults(friendStatusResults, manualResults);
      if (manualErrors.length) {
        notes.push("Some saved handles failed.");
      }

      renderSummary(results);
      if (results.length) {
        setStatus(`${results.length} friend AC${results.length === 1 ? "" : "s"} found.`, "good");
      } else {
        setStatus(notes.length ? notes[0] : "No friend ACs found.", notes.length ? "warn" : "");
      }
    } catch (error) {
      if (error && error.name === "AbortError") {
        return;
      }
      renderSummary([]);
      setStatus(error.message || "Could not check status.", "bad");
    } finally {
      if (activeRun === controller) {
        activeRun = null;
      }
      setBusy(false);
    }
  }

  async function init() {
    const problem = parseProblemFromUrl();
    if (!problem) {
      return;
    }

    const settings = await loadSettings();
    const panel = createPanel(problem);
    panelState = {
      panel,
      problem,
      settings,
      results: []
    };

    if (settings.autoCheck) {
      refreshPanel();
    } else {
      setStatus("Open friends status.");
      renderSummary([]);
    }
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message && message.type === REFRESH_MESSAGE) {
      refreshPanel({ force: true });
    }
  });

  init();
})();
