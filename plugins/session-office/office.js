(() => {
  "use strict";

  const PLUGIN_ID = "session-office";
  const MAX_LOGS = 200;
  const MAX_CMD_LEN = 64;
  const MAX_RESULT_LEN = 20 * 1024;
  const MAX_TEXT_ACCUM = 40 * 1024;

  const AGY_CMD_RE = /(^|[\s\/])(agy\/run\.sh|run\.sh\s+.*agy|agy\s+-p|agy\s+run)\b/;

  const BUILDING_SVG =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="4" y="3" width="16" height="18" rx="2"/>' +
    '<path d="M9 21v-4h6v4"/>' +
    '<path d="M8 7h2M14 7h2M8 11h2M14 11h2"/>' +
    "</svg>";

  const STATIONS = {
    chair: { x: 178, y: 224 },
    desk: { x: 176, y: 214 },
    cabinet: { x: 248, y: 84 },
    terminal: { x: 46, y: 152 },
    window: { x: 112, y: 46 },
  };

  const AGY_SPOTS = [
    { x: 64, y: 292 },
    { x: 102, y: 296 },
    { x: 48, y: 214 },
  ];

  const KIND_ICON = {
    busy: "\u25b6",
    think: "\ud83d\udcad",
    reply: "\ud83d\udcac",
    read: "\ud83d\udcc4",
    search: "\ud83d\udd0d",
    edit: "\u270f\ufe0f",
    execute: "\u2328\ufe0f",
    fetch: "\ud83c\udf10",
    subagent: "\ud83d\udc12",
    agy: "\ud83e\udd16",
    permission: "\u26a0\ufe0f",
    error: "\u274c",
    done: "\u2705",
    other: "\ud83d\udd27",
  };

  function safeEsc(s) {
    if (typeof esc === "function") return esc(s);
    return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  }

  function truncateStr(s, max = MAX_CMD_LEN) {
    const str = String(s ?? "").replace(/\s+/g, " ").trim();
    if (str.length <= max) return str;
    return str.slice(0, max - 1) + "\u2026";
  }

  function tailStr(s, max = 90) {
    const str = String(s ?? "").replace(/\s+/g, " ").trim();
    if (str.length <= max) return str;
    return "\u2026" + str.slice(str.length - (max - 1));
  }

  function capStr(s, max = MAX_RESULT_LEN) {
    const str = String(s ?? "");
    if (str.length <= max) return str;
    return str.slice(0, max) + `\n\u2026 (${str.length - max} more chars)`;
  }

  function fmtTime(sec) {
    const n = Math.max(0, Math.floor(sec || 0));
    return String(Math.floor(n / 60)).padStart(2, "0") + ":" + String(n % 60).padStart(2, "0");
  }

  function fmtDuration(ms) {
    if (typeof ms !== "number" || !isFinite(ms) || ms < 0) return "";
    if (ms < 1000) return `${Math.round(ms)}ms`;
    if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
    const m = Math.floor(ms / 60000);
    const s = Math.round((ms % 60000) / 1000);
    return `${m}m ${s}s`;
  }

  function getBackend(sid, fallback) {
    if (sid && typeof sidBackend === "function") return sidBackend(sid);
    if (typeof sid === "string") {
      if (sid.startsWith("agy:")) return "agy";
      if (sid.startsWith("free:")) return "free";
    }
    return fallback === "agy" || fallback === "free" ? fallback : "claude";
  }

  function basenameOf(p) {
    const str = String(p ?? "").trim();
    if (!str) return "";
    const parts = str.split(/[\\/]/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : str;
  }

  function domainOf(u) {
    const str = String(u ?? "").trim();
    if (!str) return "";
    try {
      return new URL(str).hostname;
    } catch {
      const m = str.match(/https?:\/\/([^\/\s]+)/i);
      return m ? m[1] : truncateStr(str, 24);
    }
  }

  function extractRawToolArg(input) {
    if (!input || typeof input !== "object") return "";
    if (input.pattern != null && String(input.pattern).trim()) {
      const pat = String(input.pattern).trim();
      const p = input.path ? String(input.path).trim() : "";
      return p ? `${pat} in ${p}` : pat;
    }
    const raw =
      input.command ??
      input.cmd ??
      input.file_path ??
      input.path ??
      input.url ??
      input.query ??
      input.description ??
      "";
    return String(raw ?? "").trim();
  }

  function extractToolArg(input) {
    return truncateStr(extractRawToolArg(input), MAX_CMD_LEN);
  }

  function extractContentText(content) {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content
        .map((b) => (b && b.type === "text" ? b.text : ""))
        .filter(Boolean)
        .join("\n");
    }
    return "";
  }

  function capInputObject(input) {
    if (!input || typeof input !== "object") return null;
    try {
      const out = Array.isArray(input) ? [] : {};
      for (const [k, v] of Object.entries(input)) {
        if (typeof v === "string") {
          out[k] = v.length > MAX_RESULT_LEN ? capStr(v, MAX_RESULT_LEN) : v;
        } else if (v && typeof v === "object") {
          const s = JSON.stringify(v);
          out[k] = s && s.length > MAX_RESULT_LEN ? capStr(s, MAX_RESULT_LEN) : v;
        } else {
          out[k] = v;
        }
      }
      return out;
    } catch {
      return null;
    }
  }

  function parseAgyCommand(cmd) {
    const str = String(cmd || "");
    if (!AGY_CMD_RE.test(str)) return null;
    const stripQ = (v) => String(v || "").replace(/^["']|["']$/g, "").trim();
    const mModel = str.match(/\bAGY_MODEL=("[^"]+"|'[^']+'|\S+)/);
    const mKind = str.match(/\bAGY_KIND=("[^"]+"|'[^']+'|\S+)/);
    const model = mModel ? stripQ(mModel[1]) : "";
    const kind = mKind ? stripQ(mKind[1]) : "";
    const plate = model ? `agy \u00b7 ${model}` : kind ? `agy \u00b7 ${kind}` : "agy";

    // Tokenize loosely to extract brief (.md) and label argument after it
    const tokens = str.match(/"[^"]*"|'[^']*'|\S+/g) || [];
    let briefPath = "";
    let label = "";
    for (let i = 0; i < tokens.length; i++) {
      const t = stripQ(tokens[i]);
      if (/\.md$/i.test(t)) {
        briefPath = t;
        for (let j = i + 1; j < tokens.length; j++) {
          const next = stripQ(tokens[j]);
          if (!next || next.startsWith("-") || next.startsWith(">") || next === "&" || next === "&&" || next === ";") {
            if (next === "&&" || next === ";" || next === "|") break;
            continue;
          }
          label = next;
          break;
        }
        break;
      }
    }
    return { model, kind, plate, briefPath, label };
  }

  function classifyTool(name, kind) {
    const n = String(name || "");
    const k = String(kind || "").toLowerCase();
    if (n === "Read" || n === "LS" || k === "read") return { station: "cabinet", logKind: "read" };
    if (n === "Grep" || n === "Glob" || k === "search") return { station: "cabinet", logKind: "search" };
    if (n === "Edit" || n === "Write" || n === "MultiEdit" || n === "NotebookEdit" || k === "edit") {
      return { station: "desk", logKind: "edit" };
    }
    if (n === "Bash" || k === "execute") return { station: "terminal", logKind: "execute" };
    if (n === "WebSearch" || n === "WebFetch" || k === "fetch") return { station: "window", logKind: "fetch" };
    if (n === "Agent" || n === "Task") return { station: "desk", logKind: "subagent", isSubagent: true };
    if (k === "think") return { station: "chair", logKind: "think", isThink: true };
    return { station: "desk", logKind: "other" };
  }

  function svgCharacter(backend, isMini, w, h) {
    const sw = Math.round(w || (isMini ? 48 : 64));
    const sh = Math.round(h || (isMini ? 52 : 68));
    if (backend === "agy") {
      return (
        `<svg viewBox="0 0 64 68" width="${sw}" height="${sh}" shape-rendering="geometricPrecision" aria-hidden="true">` +
        '<ellipse cx="32" cy="63" rx="14" ry="3.2" fill="none" stroke="#60a5fa" stroke-width="2" opacity=".8"/>' +
        '<path d="M18 55 C18 40,46 40,46 55 Z" fill="#2563eb"/>' +
        '<path d="M24 44 L32 52 L40 44" fill="none" stroke="#93c5fd" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>' +
        '<circle cx="32" cy="25" r="14" fill="#e2e8f0" stroke="#60a5fa" stroke-width="2"/>' +
        '<rect x="21" y="20" width="22" height="10" rx="5" fill="#1e293b"/>' +
        '<circle cx="27" cy="25" r="2.3" fill="#60a5fa"/><circle cx="37" cy="25" r="2.3" fill="#60a5fa"/>' +
        '<path d="M28 33 Q32 35.5 36 33" fill="none" stroke="#2563eb" stroke-width="1.8" stroke-linecap="round"/>' +
        '<path d="M32 7 L32 11" stroke="#60a5fa" stroke-width="2.5" stroke-linecap="round"/><circle cx="32" cy="6" r="2.8" fill="#60a5fa"/>' +
        '<g class="so-actor-hand-raise"><path d="M44 45 L54 23" stroke="#2563eb" stroke-width="5.5" stroke-linecap="round"/><circle cx="55" cy="21" r="3.6" fill="#e2e8f0" stroke="#60a5fa" stroke-width="1.2"/></g>' +
        "</svg>"
      );
    }
    if (backend === "free") {
      return (
        `<svg viewBox="0 0 64 68" width="${sw}" height="${sh}" shape-rendering="geometricPrecision" aria-hidden="true">` +
        '<rect x="19" y="40" width="26" height="21" rx="9" fill="#15803d"/>' +
        '<rect x="24" y="46" width="16" height="9" rx="4" fill="#4ade80" opacity=".32"/>' +
        '<path d="M27 50.5 L30 50.5 M34 50.5 L37 50.5" stroke="#86efac" stroke-width="2" stroke-linecap="round"/>' +
        '<rect x="18" y="13" width="28" height="25" rx="10" fill="#dcfce7" stroke="#15803d" stroke-width="2"/>' +
        '<circle cx="27" cy="25" r="2.3" fill="#14532d"/><circle cx="37" cy="25" r="2.3" fill="#14532d"/>' +
        '<path d="M28 31.5 Q32 34.5 36 31.5" fill="none" stroke="#15803d" stroke-width="1.8" stroke-linecap="round"/>' +
        '<path d="M32 13 C32 7,38 6,40 9 C38 12,34 13,32 13 Z" fill="#4ade80"/>' +
        '<g class="so-actor-hand-raise"><path d="M45 45 L54 24" stroke="#15803d" stroke-width="5.5" stroke-linecap="round"/><circle cx="55" cy="22" r="3.6" fill="#dcfce7" stroke="#15803d" stroke-width="1.2"/></g>' +
        "</svg>"
      );
    }
    return (
      `<svg viewBox="0 0 64 68" width="${sw}" height="${sh}" shape-rendering="geometricPrecision" aria-hidden="true">` +
      '<path d="M46 49 C58 49,60 36,54 33" fill="none" stroke="#9a5528" stroke-width="4" stroke-linecap="round"/>' +
      '<ellipse cx="32" cy="49" rx="15" ry="14" fill="#b86a35"/><ellipse cx="32" cy="51" rx="9" ry="9" fill="#f3d4b0"/>' +
      '<path d="M27 49 Q32 54 37 49" fill="none" stroke="#f5c542" stroke-width="3" stroke-linecap="round"/>' +
      '<circle cx="15" cy="24" r="7" fill="#b86a35"/><circle cx="15" cy="24" r="4" fill="#f3d4b0"/>' +
      '<circle cx="49" cy="24" r="7" fill="#b86a35"/><circle cx="49" cy="24" r="4" fill="#f3d4b0"/>' +
      '<circle cx="32" cy="24" r="15" fill="#b86a35"/><ellipse cx="32" cy="27" rx="11.5" ry="10" fill="#f3d4b0"/>' +
      '<circle cx="27" cy="24" r="2.2" fill="#231811"/><circle cx="37" cy="24" r="2.2" fill="#231811"/>' +
      '<circle cx="27.7" cy="23.3" r=".7" fill="#fff"/><circle cx="37.7" cy="23.3" r=".7" fill="#fff"/>' +
      '<path d="M28 31 Q32 34.5 36 31" fill="none" stroke="#6c3a1a" stroke-width="1.8" stroke-linecap="round"/>' +
      '<path d="M29 9 Q32 4 36 9" fill="none" stroke="#f5c542" stroke-width="2.6" stroke-linecap="round"/>' +
      '<g class="so-actor-hand-raise"><path d="M45 43 L54 22" stroke="#b86a35" stroke-width="5.5" stroke-linecap="round"/><circle cx="55" cy="20" r="3.6" fill="#f3d4b0"/></g>' +
      (isMini ? '<circle cx="32" cy="51" r="2.5" fill="#f5c542"/>' : "") +
      "</svg>"
    );
  }

  function svgPlant(w, h) {
    const sw = Math.round(w || 40);
    const sh = Math.round(h || 46);
    return (
      `<svg viewBox="0 0 44 50" width="${sw}" height="${sh}" shape-rendering="geometricPrecision" aria-hidden="true">` +
      '<path d="M13 32 L31 32 L28 47 L16 47 Z" fill="#b86a35" stroke="#7c431d" stroke-width="1.6"/>' +
      '<rect x="11" y="29" width="22" height="5" rx="2" fill="#c97a44" stroke="#7c431d" stroke-width="1.4"/>' +
      '<path d="M22 30 C16 24,8 22,6 14 C13 13,19 18,22 25 Z" fill="#2f855a"/>' +
      '<path d="M22 30 C28 24,36 22,38 14 C31 13,25 18,22 25 Z" fill="#38a169"/>' +
      '<path d="M22 29 C18 20,16 10,22 4 C28 10,26 20,22 29 Z" fill="#48bb78"/>' +
      '<path d="M22 28 C14 26,9 29,8 23 C14 21,18 24,22 28 Z" fill="#276749"/>' +
      "</svg>"
    );
  }

  function svgGlobe() {
    return (
      '<svg viewBox="0 0 44 44" width="100%" height="100%" shape-rendering="geometricPrecision" aria-hidden="true">' +
      '<circle cx="22" cy="22" r="17" fill="#38bdf8" stroke="#0284c7" stroke-width="2"/>' +
      '<ellipse cx="22" cy="22" rx="8" ry="17" fill="none" stroke="#e0f2fe" stroke-width="1.4" opacity=".8"/>' +
      '<line x1="5" y1="22" x2="39" y2="22" stroke="#e0f2fe" stroke-width="1.4" opacity=".8"/>' +
      '<path d="M12 14 Q18 11 21 16 Q17 20 12 18 Z" fill="#4ade80"/>' +
      '<path d="M25 22 Q32 20 34 27 Q29 33 24 29 Z" fill="#4ade80"/>' +
      "</svg>"
    );
  }

  function buildAgySlotsHTML() {
    let out = "";
    for (let i = 0; i < 3; i++) {
      out +=
        `<div class="so-agy-anchor so-agy-slot-${i}" data-el="agySlot${i}">` +
        '<div class="so-actor-shadow"></div>' +
        '<div class="so-actor-upright">' +
        `<div class="so-actor-svg-wrap" data-el="agySvg${i}">${svgCharacter("agy", true)}</div>` +
        "</div>" +
        "</div>";
    }
    return out;
  }

  function buildRoomHTML(backend, title, plate) {
    return (
      '<div class="so-iso-scale"><div class="so-iso-world">' +
      '<div class="so-iso-floor">' +
      '<div class="so-floor-rug"></div>' +
      '<div class="so-lamp-glow"></div>' +
      '<div class="so-furn-shad so-shad-desk"></div>' +
      '<div class="so-furn-shad so-shad-cab"></div>' +
      '<div class="so-furn-shad so-shad-sidedesk"></div>' +
      '<div class="so-furn-shad so-shad-chair"></div>' +
      "</div>" +
      '<div class="so-iso-wall-l">' +
      '<div class="so-w-door-light" data-el="doorLight"></div>' +
      '<div class="so-w-door" data-el="door"><div class="so-w-door-knob"></div></div>' +
      '<div class="so-w-term" data-el="term">' +
      '<div class="so-w-term-bar"><span class="so-w-term-dot so-td-g"></span><span class="so-w-term-dot so-td-y"></span><span class="so-w-term-dot so-td-r"></span></div>' +
      '<div class="so-w-term-view">' +
      '<div class="so-w-term-line so-tl-1"></div>' +
      '<div class="so-w-term-line so-tl-2"></div>' +
      '<div class="so-w-term-line so-tl-3"></div>' +
      '<div class="so-w-term-line so-tl-4"></div>' +
      "</div>" +
      "</div>" +
      '<div class="so-w-clock">' +
      '<div class="so-w-clock-face"><div class="so-w-clock-hand so-w-clock-h"></div><div class="so-w-clock-hand so-w-clock-m" data-el="clockHand"></div></div>' +
      "</div>" +
      "</div>" +
      '<div class="so-iso-wall-r">' +
      `<div class="so-w-win" data-el="win"><div class="so-w-globe">${svgGlobe()}</div></div>` +
      '<div class="so-w-shelf">' +
      '<div class="so-shelf-books">' +
      '<span class="so-book so-bk-1"></span><span class="so-book so-bk-2"></span><span class="so-book so-bk-3"></span><span class="so-book so-bk-4"></span><span class="so-book so-bk-5"></span>' +
      "</div>" +
      '<div class="so-shelf-board"></div>' +
      "</div>" +
      "</div>" +
      '<div class="so-box3d so-f-cab" data-el="cab">' +
      '<div class="so-top"></div>' +
      '<div class="so-face-y"><div class="so-cab-drawer"></div><div class="so-cab-drawer"></div><div class="so-cab-drawer"></div></div>' +
      '<div class="so-face-x"></div>' +
      '<svg class="so-cab-papers" viewBox="0 0 34 22" shape-rendering="geometricPrecision" aria-hidden="true">' +
      '<rect x="2" y="6" width="12" height="14" rx="1" fill="#fff" stroke="#94a3b8" transform="rotate(-12 8 13)"/>' +
      '<rect x="14" y="3" width="12" height="14" rx="1" fill="#fef3c7" stroke="#d97706" transform="rotate(8 20 10)"/>' +
      "</svg>" +
      "</div>" +
      '<div class="so-box3d so-f-desk" data-el="desk">' +
      '<div class="so-top"></div><div class="so-face-y"></div><div class="so-face-x"></div>' +
      '<div class="so-desk-mat"></div>' +
      '<div class="so-desk-mon"><div class="so-desk-mon-line"></div><div class="so-desk-mon-line"></div><div class="so-desk-mon-line"></div></div>' +
      '<div class="so-fly-paper"></div><div class="so-fly-paper so-p2"></div>' +
      '<div class="so-box3d so-paper-stack" data-el="stack">' +
      '<div class="so-top"></div><div class="so-face-y"></div><div class="so-face-x"></div>' +
      "</div>" +
      "</div>" +
      '<div class="so-box3d so-f-chair"><div class="so-top"></div><div class="so-face-y"></div><div class="so-face-x"></div></div>' +
      '<div class="so-box3d so-f-sidedesk" data-el="sideDesk"><div class="so-top"></div><div class="so-face-y"></div><div class="so-face-x"></div><div class="so-mini-laptop"></div></div>' +
      '<div class="so-plant-anchor">' +
      '<div class="so-plant-shadow"></div>' +
      `<div class="so-plant-upright" data-el="plantSvg">${svgPlant(40, 46)}</div>` +
      "</div>" +
      `<div class="so-actor-anchor so-backend-${safeEsc(backend)}" data-el="actor" data-station="chair" data-status="idle" data-backend="${safeEsc(backend)}">` +
      '<div class="so-actor-ring"></div>' +
      '<div class="so-actor-shadow"></div>' +
      '<div class="so-actor-upright">' +
      `<div class="so-actor-svg-wrap" data-el="actorSvg">${svgCharacter(backend, false)}</div>` +
      "</div>" +
      "</div>" +
      '<div class="so-subagent-anchor" data-el="subagent">' +
      '<div class="so-actor-shadow"></div>' +
      '<div class="so-actor-upright">' +
      `<div class="so-actor-svg-wrap" data-el="subagentSvg">${svgCharacter("claude", true)}</div>` +
      "</div>" +
      "</div>" +
      buildAgySlotsHTML() +
      "</div></div>" +
      '<div class="so-labels" data-el="labels">' +
      `<div class="so-lbl so-lbl-door" data-el="doorSign">${safeEsc(title)}</div>` +
      '<div class="so-lbl so-lbl-term" data-el="termCard">' +
      '<span class="so-lbl-term-dot" aria-hidden="true"></span>' +
      '<div class="so-lbl-term-lines" data-el="termLines">$ ready</div>' +
      "</div>" +
      '<div class="so-lbl so-lbl-clock" data-el="clockDig">00:00</div>' +
      '<div class="so-lbl so-lbl-cap" data-el="capFiles">Files</div>' +
      '<div class="so-lbl so-lbl-cap" data-el="capWin">Window</div>' +
      '<div class="so-lbl so-lbl-stack" data-el="stackTag">0 tools</div>' +
      '<div class="so-lbl so-lbl-tag so-tag-desk" data-el="deskTag" hidden></div>' +
      '<div class="so-lbl so-lbl-tag so-tag-cab" data-el="cabTag" hidden></div>' +
      '<div class="so-lbl so-lbl-search" data-el="cabSearch" hidden>\ud83d\udd0d</div>' +
      '<div class="so-lbl so-lbl-tag so-tag-win" data-el="winTag" hidden></div>' +
      '<div class="so-lbl so-lbl-agy-screen" data-el="agyScreenLbl" hidden>agy working\u2026</div>' +
      '<div class="so-lbl so-lbl-agy-extra" data-el="agyExtra" hidden></div>' +
      '<div class="so-lbl-fx" data-el="actorFx">' +
      '<div class="so-fx-action" data-el="actorAction"></div>' +
      '<div class="so-fx-bubble"><span>.</span><span>.</span><span>.</span></div>' +
      '<div class="so-fx-lamp so-amber">!</div><div class="so-fx-lamp so-red">\u00d7</div><div class="so-fx-done">\u2713 Done</div>' +
      "</div>" +
      `<div class="so-lbl so-lbl-plate so-backend-${safeEsc(backend)}" data-el="plate">${safeEsc(plate)}</div>` +
      '<div class="so-lbl so-lbl-plate so-lbl-subplate" data-el="subagentPlate" hidden>Subagent</div>' +
      '<div class="so-lbl so-lbl-plate so-lbl-agyplate so-backend-agy" data-el="agyPlate0" hidden></div>' +
      '<div class="so-lbl so-lbl-plate so-lbl-agyplate so-backend-agy" data-el="agyPlate1" hidden></div>' +
      '<div class="so-lbl so-lbl-plate so-lbl-agyplate so-backend-agy" data-el="agyPlate2" hidden></div>' +
      "</div>"
    );
  }

  // Persistent plugin state (kept lightweight while view is closed)
  let apiRef = null;
  let activeSid = null;
  let activeCwd = "";
  let nextLogSeq = 1;
  const sessions = new Map(); // sid -> OfficeSessionState

  // Active view state (null when view is closed)
  let viewOpen = false;
  let currentTab = "room";
  let viewRoot = null;
  let selectedLogId = null;
  let resizeObserver = null;
  let clockTimer = null;
  let fitRaf = 0;
  const timers = new Set();
  const walkRafs = new Set();
  const stageMeta = new WeakMap();
  let onResizeBound = null;
  let onVisBound = null;
  let onKeyDownBound = null;

  const ISO_COS_Z = Math.SQRT1_2;
  const ISO_SIN_Z = Math.SQRT1_2;
  const ISO_COS_X = Math.cos((58 * Math.PI) / 180);
  const ISO_SIN_X = Math.sin((58 * Math.PI) / 180);

  function projectIso(x, y, z, stageW, stageH, u, cy) {
    const dx = (x - 170) * u;
    const dy = (y - 170) * u;
    const dz = z * u;
    const x1 = dx * ISO_COS_Z - dy * ISO_SIN_Z;
    const y1 = dx * ISO_SIN_Z + dy * ISO_COS_Z;
    const y2 = y1 * ISO_COS_X - dz * ISO_SIN_X;
    return {
      x: stageW / 2 + x1,
      y: stageH / 2 + 56 * u + (cy || 0) + y2,
    };
  }

  function getStageMeta(box) {
    let m = stageMeta.get(box);
    if (!m) {
      m = {
        u: 1,
        cy: 0,
        w: 560,
        h: 430,
        curX: STATIONS.chair.x,
        curY: STATIONS.chair.y,
        targetX: STATIONS.chair.x,
        targetY: STATIONS.chair.y,
        startX: STATIONS.chair.x,
        startY: STATIONS.chair.y,
        animStart: 0,
        animDur: 680,
        rafId: 0,
        stackH: 6,
        subVisible: false,
        agyCount: 0,
      };
      stageMeta.set(box, m);
    }
    return m;
  }

  function rectsOverlap(a, b, gap = 4) {
    return !(
      a.right + gap <= b.left ||
      a.left >= b.right + gap ||
      a.bottom + gap <= b.top ||
      a.top >= b.bottom + gap
    );
  }

  function placeLabel(el, px, py, stageW, stageH, alignY, minTop = 6, placed = null) {
    if (!el || el.hidden) return null;
    const ew = el.offsetWidth;
    const eh = el.offsetHeight;
    if (!ew && !eh) return null;
    let left = Math.round(px - ew / 2);
    let top;
    if (alignY === "top") top = Math.round(py);
    else if (alignY === "bottom") top = Math.round(py - eh);
    else top = Math.round(py - eh / 2);
    const pad = 6;
    if (stageW > ew + pad * 2) {
      left = Math.max(pad, Math.min(stageW - ew - pad, left));
    }
    const loTop = Math.max(pad, minTop);
    const hiTop = Math.max(loTop, stageH - eh - pad);
    top = Math.max(loTop, Math.min(hiTop, top));

    if (placed && placed.length) {
      for (let iter = 0; iter < 6; iter++) {
        const cur = { left, top, right: left + ew, bottom: top + eh };
        const hit = placed.find((r) => rectsOverlap(cur, r, 4));
        if (!hit) break;
        top = Math.min(hiTop, hit.bottom + 4);
      }
    }

    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    const rect = { left, top, right: left + ew, bottom: top + eh };
    if (placed) placed.push(rect);
    return rect;
  }

  function updateActorLabels(box, m) {
    const { w, h, u, cy, curX, curY } = m;
    if (!w || !h) return;
    const ah = Math.round(68 * u);
    const feet = projectIso(curX, curY, 0, w, h, u, cy);
    const plate = box.querySelector('[data-el="plate"]');
    if (plate) placeLabel(plate, feet.x, feet.y + 6, w, h, "top", 6, null);
    const fx = box.querySelector('[data-el="actorFx"]');
    if (fx) placeLabel(fx, feet.x, feet.y - ah - 4, w, h, "bottom", 6, null);
  }

  function layoutStageLabels(box) {
    const m = getStageMeta(box);
    const { w, h, u, cy } = m;
    if (!w || !h) return;

    const q = (n) => box.querySelector(`[data-el="${n}"]`);
    const isMini = box.classList.contains("so-mini-stage");

    updateActorLabels(box, m);

    if (isMini) return;

    const nowBar = box.querySelector("#soNowBar");
    const minTop = nowBar && !nowBar.hidden && nowBar.offsetHeight ? nowBar.offsetHeight + 14 : 8;
    const placed = [];

    const clockPt = projectIso(0, 40, 68, w, h, u, cy);
    placeLabel(q("clockDig"), clockPt.x, clockPt.y, w, h, "top", minTop, placed);

    // Reserve the 3D wall clock face area so termCard never overlaps it
    const clockFacePt = projectIso(0, 46, 108, w, h, u, cy);
    const cfR = Math.round(24 * u);
    placed.push({
      left: clockFacePt.x - cfR,
      top: clockFacePt.y - cfR,
      right: clockFacePt.x + cfR,
      bottom: clockFacePt.y + cfR,
    });

    const doorPt = projectIso(0, 296, 122, w, h, u, cy);
    placeLabel(q("doorSign"), doorPt.x, doorPt.y, w, h, "bottom", minTop, placed);

    const winPt = projectIso(114, 0, 144, w, h, u, cy);
    placeLabel(q("capWin"), winPt.x, winPt.y, w, h, "bottom", minTop, placed);

    const filesPt = projectIso(290, 38, 66, w, h, u, cy);
    placeLabel(q("capFiles"), filesPt.x, filesPt.y, w, h, "center", minTop, placed);

    const termCardEl = q("termCard");
    if (termCardEl && !termCardEl.hidden) {
      const termPt = projectIso(0, 206, 152, w, h, u, cy);
      const maxRight = clockFacePt.x - cfR - 8;
      const ew = termCardEl.offsetWidth || 0;
      const clampedX = ew && termPt.x + ew / 2 > maxRight ? Math.max(6 + ew / 2, maxRight - ew / 2) : termPt.x;
      placeLabel(termCardEl, clampedX, termPt.y, w, h, "bottom", minTop, placed);
    }

    const stackPt = projectIso(216, 160, 39 + m.stackH + 14, w, h, u, cy);
    placeLabel(q("stackTag"), stackPt.x, stackPt.y, w, h, "bottom", minTop, placed);

    const deskTag = q("deskTag");
    if (deskTag && !deskTag.hidden) {
      const deskPt = projectIso(158, 156, 72, w, h, u, cy);
      placeLabel(deskTag, deskPt.x, deskPt.y, w, h, "bottom", minTop, placed);
    }

    const cabTag = q("cabTag");
    if (cabTag && !cabTag.hidden) {
      const cabPt = projectIso(250, 44, 74, w, h, u, cy);
      placeLabel(cabTag, cabPt.x, cabPt.y, w, h, "bottom", minTop, placed);
    }

    const cabSearch = q("cabSearch");
    if (cabSearch && !cabSearch.hidden) {
      const sPt = projectIso(250, 38, 86, w, h, u, cy);
      placeLabel(cabSearch, sPt.x, sPt.y, w, h, "bottom", minTop, placed);
    }

    const winTag = q("winTag");
    if (winTag && !winTag.hidden) {
      const wtPt = projectIso(114, 10, 62, w, h, u, cy);
      placeLabel(winTag, wtPt.x, wtPt.y, w, h, "top", minTop, placed);
    }

    const agyScreenLbl = q("agyScreenLbl");
    if (agyScreenLbl && !agyScreenLbl.hidden) {
      const asPt = projectIso(54, 250, 56, w, h, u, cy);
      placeLabel(agyScreenLbl, asPt.x, asPt.y, w, h, "bottom", minTop, placed);
    }

    const agyExtra = q("agyExtra");
    if (agyExtra && !agyExtra.hidden) {
      const aePt = projectIso(124, 286, 52, w, h, u, cy);
      placeLabel(agyExtra, aePt.x, aePt.y, w, h, "bottom", minTop, placed);
    }

    const subPlate = q("subagentPlate");
    if (subPlate && m.subVisible) {
      const subX = m.agyCount > 0 ? 116 : 64;
      const subY = m.agyCount > 0 ? 276 : 292;
      const subPt = projectIso(subX, subY, 0, w, h, u, cy);
      placeLabel(subPlate, subPt.x, subPt.y + 5, w, h, "top", minTop, placed);
    }

    for (let i = 0; i < 3; i++) {
      const pEl = q(`agyPlate${i}`);
      if (pEl && !pEl.hidden) {
        const spot = AGY_SPOTS[i];
        const pt = projectIso(spot.x, spot.y, 0, w, h, u, cy);
        placeLabel(pEl, pt.x, pt.y + 5, w, h, "top", minTop, placed);
      }
    }
  }

  function createSessionState(sid) {
    const backend = getBackend(sid);
    return {
      sid,
      backend,
      model: "",
      cwd: "",
      station: "chair",
      status: "idle",
      activeTool: "",
      activeToolKind: "",
      activeToolArg: "",
      activeFileName: "",
      activeDomain: "",
      lastThinkingText: "",
      lastErrorMsg: "",
      lastDoneMsg: "",
      termCmd: "",
      termHistory: [],
      termError: false,
      pendingPerm: null,
      subagentActive: false,
      subagentToolId: null,
      agyCalls: [],
      agyBubbleUntil: 0,
      errorFlashUntil: 0,
      toolCalls: 0,
      turns: 0,
      cost: 0,
      startedAt: null,
      finishedAt: null,
      logs: [],
      replayedCount: 0,
    };
  }

  function getOrCreateSession(sid) {
    let s = sessions.get(sid);
    if (!s) {
      s = createSessionState(sid);
      sessions.set(sid, s);
    }
    return s;
  }

  function pushLog(s, entry) {
    if (!entry.id) entry.id = `log-${nextLogSeq++}`;
    s.logs.push(entry);
    if (s.logs.length > MAX_LOGS) {
      s.logs.splice(0, s.logs.length - MAX_LOGS);
    }
    return entry;
  }

  function findToolLogById(s, toolUseId) {
    if (!toolUseId) return null;
    for (let i = s.logs.length - 1; i >= 0; i--) {
      if (s.logs[i].toolUseId === toolUseId) return s.logs[i];
    }
    return null;
  }

  function elapsedSecFor(s) {
    if (!s || !s.startedAt) return 0;
    const end =
      s.status === "working" || s.status === "thinking" || s.status === "permission"
        ? Date.now()
        : s.finishedAt || Date.now();
    return Math.max(0, Math.floor((end - s.startedAt) / 1000));
  }

  function resolveModel(sid, s) {
    const backend = s ? s.backend : getBackend(sid, apiRef?.state?.backend);
    const fromMap = sid && apiRef?.sessionModels?.get(sid);
    if (fromMap) return fromMap;
    if (s && s.model) return s.model;
    if (backend === "claude") {
      const sel = document.getElementById("model");
      if (sel && sel.value) return sel.value;
      return "claude";
    }
    if (apiRef?.state?.backend === backend && apiRef.state.acpModel) {
      return apiRef.state.acpModel;
    }
    const firstModel = apiRef?.state?.backends?.[backend]?.models?.[0]?.id;
    return firstModel || backend;
  }

  function resolvePlate(sid, s) {
    const backend = s ? s.backend : getBackend(sid, apiRef?.state?.backend);
    const model = resolveModel(sid, s);
    return `${backend} \u00b7 ${model}`;
  }

  function resolveTitle(sid, s) {
    if (!sid) return "No session open";
    const row = apiRef?.state?.sessions?.find((x) => x.id === sid);
    if (row && row.title) return row.title;
    const cwd = (s && s.cwd) || (row && row.cwd) || (sid === activeSid ? activeCwd : "");
    if (cwd) {
      const folder = cwd.split("/").filter(Boolean).pop() || cwd;
      return folder;
    }
    return sid.length > 14 ? sid.slice(0, 12) + "\u2026" : sid;
  }

  function findPendingPermForSid(sid) {
    const s = sessions.get(sid);
    if (s && s.pendingPerm) return s.pendingPerm;
    if (apiRef && apiRef.perms) {
      for (const [pid, psid] of apiRef.perms) {
        if (psid === sid) return { id: pid, name: "Permission", command: "" };
      }
    }
    return null;
  }

  // The Claude turn ended but a background agy call it started is still running.
  function waitingForAgy(s) {
    return Boolean(s && s.status === "done" && s.agyCalls.some((c) => c.isBackground && !c.leaving));
  }

  function finishAgyCall(s, call, ok, isReplay) {
    if (!call || call.leaving) return;
    call.status = ok ? "done" : "error";
    call.leaving = true;
    if (isReplay || !viewOpen || document.hidden || prefersReducedMotion()) {
      s.agyCalls = s.agyCalls.filter((c) => c !== call);
      return;
    }
    addTimer(() => {
      s.agyCalls = s.agyCalls.filter((c) => c !== call);
      if (!viewOpen || !viewRoot || document.hidden) return;
      if (currentTab === "room" && s.sid === activeSid) {
        renderRoom(false);
      } else if (currentTab === "floor") {
        renderFloor();
      }
    }, 650);
  }

  function applyEventToState(s, e, isReplay) {
    if (!e || typeof e !== "object") return;
    if (e.backend === "claude" || e.backend === "agy" || e.backend === "free") {
      s.backend = e.backend;
    }
    if (e.model) s.model = e.model;

    const nowMs = Date.now();
    const nowSec = elapsedSecFor(s);

    switch (e.type) {
      case "busy": {
        s.status = "working";
        s.startedAt = apiRef?.runs?.get(s.sid)?.startedAt || s.startedAt || nowMs;
        s.finishedAt = null;
        s.pendingPerm = null;
        s.termError = false;
        s.lastErrorMsg = "";
        s.lastDoneMsg = "";
        pushLog(s, {
          kind: "busy",
          tool: "Session",
          arg: "Turn started",
          fullText: "Turn started",
          ts: fmtTime(0),
          startedAt: nowMs,
          status: "done",
        });
        break;
      }
      case "idle": {
        s.pendingPerm = null;
        s.subagentActive = false;
        s.subagentToolId = null;
        if (s.status !== "done" && s.status !== "error") {
          s.status = "idle";
          s.station = "chair";
        }
        s.finishedAt = s.finishedAt || nowMs;
        break;
      }
      case "thinking": {
        s.status = "thinking";
        s.station = "chair";
        s.activeTool = "Thinking";
        s.activeToolKind = "think";
        if (!s.startedAt) s.startedAt = nowMs;
        const delta = typeof e.text === "string" ? e.text : "";
        const last = s.logs[s.logs.length - 1];
        if (last && last.kind === "think") {
          last.fullText = capStr((last.fullText || "") + delta, MAX_TEXT_ACCUM);
          last.arg = tailStr(last.fullText || "Thinking\u2026", 90);
          s.lastThinkingText = last.fullText;
        } else {
          const fullText = capStr(delta, MAX_TEXT_ACCUM);
          s.lastThinkingText = fullText;
          pushLog(s, {
            kind: "think",
            tool: "Thinking",
            arg: tailStr(fullText || "Thinking\u2026", 90),
            fullText,
            ts: fmtTime(nowSec),
            startedAt: nowMs,
            status: "done",
          });
        }
        break;
      }
      case "text": {
        if (s.status === "thinking" || s.status === "idle" || s.status === "error") {
          s.status = "working";
        }
        if (!s.startedAt) s.startedAt = nowMs;
        const delta = typeof e.text === "string" ? e.text : "";
        if (delta) {
          const last = s.logs[s.logs.length - 1];
          if (last && last.kind === "reply") {
            last.fullText = capStr((last.fullText || "") + delta, MAX_TEXT_ACCUM);
            last.arg = tailStr(last.fullText, 90);
          } else {
            const fullText = capStr(delta, MAX_TEXT_ACCUM);
            pushLog(s, {
              kind: "reply",
              tool: "Reply",
              arg: tailStr(fullText, 90),
              fullText,
              ts: fmtTime(nowSec),
              startedAt: nowMs,
              status: "done",
            });
          }
        }
        break;
      }
      case "tool": {
        if (!s.startedAt) s.startedAt = nowMs;
        s.toolCalls += 1;
        const toolName = e.name || e.kind || "Tool";
        const info = classifyTool(e.name, e.kind);
        const rawArg = extractRawToolArg(e.input);
        const arg = truncateStr(rawArg, MAX_CMD_LEN);
        const isBackground = Boolean(e.input && e.input.run_in_background === true);

        const agyMeta =
          s.backend === "claude" && info.station === "terminal"
            ? parseAgyCommand(e.input?.command ?? e.input?.cmd ?? "")
            : null;

        s.station = info.station;
        s.status = info.isThink ? "thinking" : "working";
        s.activeTool = toolName;
        s.activeToolKind = agyMeta ? "agy" : info.logKind;
        s.activeToolArg = rawArg;
        s.termError = false;

        if (info.logKind === "edit" || info.logKind === "read") {
          s.activeFileName = basenameOf(e.input?.file_path ?? e.input?.path ?? "");
        } else if (info.logKind === "search") {
          s.activeFileName = truncateStr(e.input?.pattern ?? "", 20);
        }
        if (info.logKind === "fetch") {
          s.activeDomain = e.input?.url ? domainOf(e.input.url) : truncateStr(e.input?.query ?? "", 24);
        }

        if (info.isSubagent && s.backend === "claude") {
          s.subagentActive = true;
          s.subagentToolId = e.id || null;
        }

        if (agyMeta) {
          const callObj = {
            toolUseId: e.id || `agy-${nowMs}-${s.toolCalls}`,
            plate: agyMeta.plate,
            model: agyMeta.model,
            kind: agyMeta.kind,
            briefPath: agyMeta.briefPath,
            label: agyMeta.label,
            isBackground,
            status: "working",
            leaving: false,
            startedAt: nowMs,
          };
          s.agyCalls.push(callObj);
          if (!isReplay) {
            s.agyBubbleUntil = nowMs + 2000;
            if (viewOpen && !document.hidden) {
              addTimer(() => {
                if (viewOpen && viewRoot && !document.hidden && currentTab === "room" && s.sid === activeSid) {
                  renderRoom(false);
                }
              }, 2050);
            }
          }
        }

        if (info.station === "terminal") {
          const cmd = truncateStr(e.input?.command ?? e.input?.cmd ?? arg, MAX_CMD_LEN);
          s.termCmd = cmd;
          if (cmd) {
            s.termHistory.push(`$ ${cmd}`);
            if (s.termHistory.length > 2) s.termHistory.splice(0, s.termHistory.length - 2);
          }
        }

        pushLog(s, {
          toolUseId: e.id || null,
          kind: info.logKind,
          tool: toolName,
          arg,
          fullArg: rawArg,
          input: capInputObject(e.input),
          resultContent: "",
          hasResult: false,
          isError: false,
          isBackground,
          isAgyCall: Boolean(agyMeta),
          agyMeta: agyMeta || null,
          status: "running",
          startedAt: nowMs,
          endedAt: null,
          durationMs: null,
          taskDoneStatus: null,
          taskDoneAt: null,
          ts: fmtTime(nowSec),
        });
        break;
      }
      case "tool_result": {
        const contentText = capStr(extractContentText(e.content), MAX_RESULT_LEN);
        const entry = findToolLogById(s, e.id);
        if (entry) {
          entry.resultContent = contentText;
          entry.hasResult = true;
          if (e.isError) {
            entry.isError = true;
            entry.status = "error";
            entry.endedAt = nowMs;
            entry.durationMs = entry.startedAt ? nowMs - entry.startedAt : null;
          } else if (!entry.isBackground) {
            entry.status = "done";
            entry.endedAt = nowMs;
            entry.durationMs = entry.startedAt ? nowMs - entry.startedAt : null;
          }
        }

        if (s.subagentToolId && e.id === s.subagentToolId) {
          s.subagentActive = false;
          s.subagentToolId = null;
        }

        if (e.id && s.agyCalls.length) {
          const agyCall = s.agyCalls.find((c) => c.toolUseId === e.id && !c.leaving);
          if (agyCall && (!agyCall.isBackground || e.isError)) {
            finishAgyCall(s, agyCall, !e.isError, isReplay);
          }
        }

        if (e.isError) {
          s.status = "error";
          s.lastErrorMsg = truncateStr(contentText || "Tool error", 160);
          if (!isReplay) s.errorFlashUntil = nowMs + 1400;
          if (s.station === "terminal") s.termError = true;
          if (!entry) {
            pushLog(s, {
              kind: "error",
              tool: s.activeTool || "Tool",
              arg: truncateStr(contentText || "Tool error", MAX_CMD_LEN),
              fullText: contentText || "Tool error",
              ts: fmtTime(nowSec),
              startedAt: nowMs,
              status: "error",
              isError: true,
            });
          }
        }
        break;
      }
      case "task_done": {
        const status = e.status || "completed";
        const ok = status === "completed";
        const entry = findToolLogById(s, e.toolUseId);
        if (entry) {
          entry.taskDoneStatus = status;
          entry.taskDoneAt = nowMs;
          entry.endedAt = nowMs;
          entry.durationMs = entry.startedAt ? nowMs - entry.startedAt : null;
          entry.status = ok ? "done" : "error";
          entry.isError = !ok;
        }
        if (e.toolUseId && s.agyCalls.length) {
          const agyCall = s.agyCalls.find((c) => c.toolUseId === e.toolUseId && !c.leaving);
          if (agyCall) {
            finishAgyCall(s, agyCall, ok, isReplay);
          }
        }
        break;
      }
      case "permission": {
        if (!s.startedAt) s.startedAt = nowMs;
        const toolName = e.name || e.tool || "Permission";
        const info = classifyTool(toolName, e.kind);
        if (info.station !== "desk" || s.station === "chair") {
          s.station = info.station;
        }
        const rawArg = extractRawToolArg(e.input);
        const arg = truncateStr(rawArg, MAX_CMD_LEN);
        if (info.station === "terminal" && arg) {
          s.termCmd = arg;
          const line = `$ ${arg}`;
          if (s.termHistory[s.termHistory.length - 1] !== line) {
            s.termHistory.push(line);
            if (s.termHistory.length > 2) s.termHistory.splice(0, s.termHistory.length - 2);
          }
        }
        s.status = "permission";
        s.pendingPerm = { id: e.id, name: toolName, command: arg, fullArg: rawArg };
        pushLog(s, {
          kind: "permission",
          tool: "Permission",
          arg: arg ? `${toolName}: ${arg}` : toolName,
          fullArg: rawArg,
          input: capInputObject(e.input),
          fullText: rawArg ? `${toolName}: ${rawArg}` : toolName,
          ts: fmtTime(nowSec),
          startedAt: nowMs,
          status: "running",
          isPerm: true,
        });
        break;
      }
      case "permission_done": {
        if (!e.id || !s.pendingPerm || s.pendingPerm.id === e.id) {
          s.pendingPerm = null;
        }
        if (s.status === "permission") {
          s.status = "working";
        }
        break;
      }
      case "result": {
        if (typeof e.cost === "number") s.cost += e.cost;
        if (typeof e.turns === "number") s.turns += e.turns;
        else s.turns += 1;
        s.station = "chair";
        s.pendingPerm = null;
        s.subagentActive = false;
        s.subagentToolId = null;
        // Foreground agy calls end if still open; background agy calls stay until task_done
        s.agyCalls = s.agyCalls.filter((c) => c.isBackground && !c.leaving);
        s.finishedAt = nowMs;
        const ok = !e.subtype || e.subtype === "success";
        s.status = ok ? "done" : "error";
        if (ok) s.lastDoneMsg = e.subtype && e.subtype !== "success" ? e.subtype : "";
        else {
          s.lastErrorMsg = e.subtype || "Error";
          if (!isReplay) s.errorFlashUntil = nowMs + 1400;
        }
        pushLog(s, {
          kind: ok ? "done" : "error",
          tool: ok ? "Done" : "Error",
          arg: e.subtype || "Completed",
          fullText: e.subtype || "Completed",
          ts: fmtTime(nowSec),
          startedAt: nowMs,
          status: ok ? "done" : "error",
          isDone: ok,
          isError: !ok,
        });
        break;
      }
      case "error": {
        s.status = "error";
        s.pendingPerm = null;
        s.subagentActive = false;
        s.subagentToolId = null;
        s.finishedAt = nowMs;
        s.lastErrorMsg = truncateStr(e.message || "Error", 160);
        if (!isReplay) s.errorFlashUntil = nowMs + 1400;
        pushLog(s, {
          kind: "error",
          tool: "Error",
          arg: truncateStr(e.message || "Error", MAX_CMD_LEN),
          fullText: String(e.message || "Error"),
          ts: fmtTime(nowSec),
          startedAt: nowMs,
          status: "error",
          isError: true,
        });
        break;
      }
      default:
        break;
    }
  }

  function rebuildFromRunIfNeeded(sid) {
    if (!sid || !apiRef || !apiRef.runs) return;
    const run = apiRef.runs.get(sid);
    if (!run || !Array.isArray(run.events) || !run.events.length) return;
    const existing = sessions.get(sid);
    if (existing && existing.replayedCount === run.events.length) return;
    const fresh = createSessionState(sid);
    fresh.startedAt = run.startedAt || Date.now();
    fresh.status = "working";
    if (existing && existing.cwd) fresh.cwd = existing.cwd;
    for (const ev of run.events) {
      applyEventToState(fresh, ev, true);
    }
    fresh.replayedCount = run.events.length;
    sessions.set(sid, fresh);
  }

  function handleSseEvent(e) {
    if (!e || typeof e !== "object") return;
    if (e.type === "hello") {
      sessions.clear();
      return;
    }
    const sid = e.sid;
    if (!sid) return;
    if (e.type === "busy" && e.clientId && e.clientId !== sid && sessions.has(e.clientId)) {
      const old = sessions.get(e.clientId);
      sessions.delete(e.clientId);
      old.sid = sid;
      old.backend = getBackend(sid, old.backend);
      sessions.set(sid, old);
      if (activeSid === e.clientId) activeSid = sid;
    }
    const s = getOrCreateSession(sid);
    applyEventToState(s, e, false);
    const run = apiRef?.runs?.get(sid);
    if (run && Array.isArray(run.events)) {
      s.replayedCount = run.events.length;
    }

    // Zero DOM work when view is closed or tab is hidden
    if (!viewOpen || !viewRoot || document.hidden) return;
    if (currentTab === "room" && sid === activeSid) {
      renderRoom(false);
    } else if (currentTab === "floor") {
      renderFloor();
    }
    updateFloorCountBadge();
  }

  function handleSessionChange(payload) {
    const sid = payload && payload.sid ? payload.sid : null;
    const cwd = payload && payload.cwd ? payload.cwd : "";
    if (sid !== activeSid) {
      selectedLogId = null;
    }
    activeSid = sid;
    activeCwd = cwd;
    if (sid) {
      const s = getOrCreateSession(sid);
      if (cwd) s.cwd = cwd;
      rebuildFromRunIfNeeded(sid);
    }
    if (!viewOpen || !viewRoot) return;
    if (currentTab === "room") {
      renderRoom(true);
    } else {
      renderFloor();
    }
    updateFloorCountBadge();
  }

  // ---------- View DOM & Animation ----------

  function addTimer(fn, ms) {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, ms);
    timers.add(id);
    return id;
  }

  function cancelAllWalks() {
    for (const id of walkRafs) cancelAnimationFrame(id);
    walkRafs.clear();
  }

  function clearAllTimers() {
    for (const id of timers) clearTimeout(id);
    timers.clear();
    cancelAllWalks();
    if (clockTimer) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
    if (fitRaf) {
      cancelAnimationFrame(fitRaf);
      fitRaf = 0;
    }
  }

  function applyActorTransform(box, m) {
    const actor = box.querySelector('[data-el="actor"]');
    if (!actor) return;
    const ax = Math.round(m.curX * m.u);
    const ay = Math.round(m.curY * m.u);
    actor.style.transform = `translate3d(${ax}px,${ay}px,0)`;
  }

  function fitStageBox(box) {
    const iso = box.querySelector(".so-iso-scale");
    if (!iso) return;
    const w = box.clientWidth;
    const h = box.clientHeight;
    if (!w || !h) return;
    const isMini = box.classList.contains("so-mini-stage");
    let u, cy;
    if (isMini) {
      const padX = 16;
      const padY = 14;
      u = Math.max(0.24, Math.min((w - padX) / 482, (h - padY) / 394, 1));
      cy = 0;
    } else {
      const nowBar = box.querySelector("#soNowBar");
      const nowH = nowBar && !nowBar.hidden ? nowBar.offsetHeight : 0;
      const padX = 32;
      const padTop = Math.max(20, nowH + 16);
      const padBot = 24;
      const availW = Math.max(120, w - padX);
      const availH = Math.max(120, h - padTop - padBot);
      u = Math.max(0.32, Math.min(availW / 482, availH / 394, 2.2));
      cy = Math.round((padTop - padBot) / 2);
    }

    const aw = Math.round(64 * u);
    const ah = Math.round(68 * u);
    const az = Math.round(64 * u);
    const saw = Math.round(48 * u);
    const sah = Math.round(52 * u);
    const pw = Math.round(40 * u);
    const ph = Math.round(46 * u);

    box.style.setProperty("--so-u", `${u.toFixed(4)}px`);
    box.style.setProperty("--so-cy", `${cy}px`);
    box.style.setProperty("--so-aw", `${aw}px`);
    box.style.setProperty("--so-ah", `${ah}px`);
    box.style.setProperty("--so-az", `${az}px`);
    box.style.setProperty("--so-saw", `${saw}px`);
    box.style.setProperty("--so-sah", `${sah}px`);
    box.style.setProperty("--so-pw", `${pw}px`);
    box.style.setProperty("--so-ph", `${ph}px`);

    const actorSvg = box.querySelector('[data-el="actorSvg"] svg');
    if (actorSvg) {
      actorSvg.setAttribute("width", String(aw));
      actorSvg.setAttribute("height", String(ah));
    }
    const subSvg = box.querySelector('[data-el="subagentSvg"] svg');
    if (subSvg) {
      subSvg.setAttribute("width", String(saw));
      subSvg.setAttribute("height", String(sah));
    }
    for (let i = 0; i < 3; i++) {
      const aSvg = box.querySelector(`[data-el="agySvg${i}"] svg`);
      if (aSvg) {
        aSvg.setAttribute("width", String(saw));
        aSvg.setAttribute("height", String(sah));
      }
    }
    const plantSvg = box.querySelector('[data-el="plantSvg"] svg');
    if (plantSvg) {
      plantSvg.setAttribute("width", String(pw));
      plantSvg.setAttribute("height", String(ph));
    }

    const m = getStageMeta(box);
    m.u = u;
    m.cy = cy;
    m.w = w;
    m.h = h;

    applyActorTransform(box, m);
    layoutStageLabels(box);
  }

  function fitStages() {
    if (!viewRoot) return;
    viewRoot.querySelectorAll(".so-stage-viewport, .so-mini-stage").forEach((box) => {
      fitStageBox(box);
    });
  }

  function scheduleFit() {
    if (fitRaf) cancelAnimationFrame(fitRaf);
    fitRaf = requestAnimationFrame(() => {
      fitRaf = 0;
      fitStages();
    });
  }

  function prefersReducedMotion() {
    return typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function moveActor(box, actor, pos, instant) {
    const m = getStageMeta(box);
    if (m.rafId) {
      cancelAnimationFrame(m.rafId);
      walkRafs.delete(m.rafId);
      m.rafId = 0;
    }

    const samePos = Math.abs(m.curX - pos.x) < 0.5 && Math.abs(m.curY - pos.y) < 0.5;
    if (instant || samePos || !viewOpen || document.hidden || prefersReducedMotion()) {
      m.curX = pos.x;
      m.curY = pos.y;
      m.targetX = pos.x;
      m.targetY = pos.y;
      actor.classList.remove("so-walking");
      applyActorTransform(box, m);
      updateActorLabels(box, m);
      return;
    }

    m.startX = m.curX;
    m.startY = m.curY;
    m.targetX = pos.x;
    m.targetY = pos.y;
    m.animStart = performance.now();
    m.animDur = 680;
    actor.classList.add("so-walking");

    const step = (now) => {
      walkRafs.delete(m.rafId);
      m.rafId = 0;
      if (!viewOpen || document.hidden || !box.isConnected) {
        m.curX = m.targetX;
        m.curY = m.targetY;
        actor.classList.remove("so-walking");
        applyActorTransform(box, m);
        updateActorLabels(box, m);
        return;
      }
      const raw = Math.min(1, Math.max(0, (now - m.animStart) / m.animDur));
      const t = 1 - Math.pow(1 - raw, 3);
      m.curX = m.startX + (m.targetX - m.startX) * t;
      m.curY = m.startY + (m.targetY - m.startY) * t;
      applyActorTransform(box, m);
      updateActorLabels(box, m);

      if (raw < 1) {
        m.rafId = requestAnimationFrame(step);
        walkRafs.add(m.rafId);
      } else {
        m.curX = m.targetX;
        m.curY = m.targetY;
        actor.classList.remove("so-walking");
        applyActorTransform(box, m);
        updateActorLabels(box, m);
      }
    };

    m.rafId = requestAnimationFrame(step);
    walkRafs.add(m.rafId);
  }

  function buildNowBarContent(sid, s) {
    if (!sid) return null;
    const status = s ? s.status : "idle";
    const perm = findPendingPermForSid(sid);
    if (perm || status === "permission") {
      const tool = perm?.name || s?.activeTool || "Tool";
      const detail = perm?.fullArg || perm?.command || "";
      return {
        cls: "so-now-perm",
        icon: KIND_ICON.permission,
        title: `Waiting for permission: ${tool}`,
        arg: detail,
      };
    }
    if (status === "error") {
      return {
        cls: "so-now-err",
        icon: KIND_ICON.error,
        title: "Error:",
        arg: s?.lastErrorMsg || "An error occurred",
      };
    }
    if (status === "done" && waitingForAgy(s)) {
      return {
        cls: "so-now-think",
        icon: KIND_ICON.agy,
        title: "Waiting for agy\u2026",
        arg: "",
      };
    }
    if (status === "done") {
      return {
        cls: "so-now-done",
        icon: KIND_ICON.done,
        title: "Done",
        arg: s?.lastDoneMsg || "",
      };
    }
    if (status === "thinking") {
      return {
        cls: "so-now-think",
        icon: KIND_ICON.think,
        title: "Thinking\u2026",
        arg: s?.lastThinkingText ? tailStr(s.lastThinkingText, 120) : "",
      };
    }
    if (status === "working") {
      const k = s?.activeToolKind || "other";
      return {
        cls: "so-now-work",
        icon: KIND_ICON[k] || KIND_ICON.other,
        title: s?.activeTool || "Working",
        arg: s?.activeToolArg || "",
      };
    }
    return {
      cls: "so-now-idle",
      icon: "\ud83c\udfe2",
      title: "Idle",
      arg: "Ready for next turn",
    };
  }

  function applyRoomStateToDom(container, sid, s, instant) {
    const box =
      container.classList.contains("so-stage-viewport") || container.classList.contains("so-mini-stage")
        ? container
        : container.querySelector(".so-stage-viewport, .so-mini-stage") || container;
    const q = (n) => box.querySelector(`[data-el="${n}"]`);
    const actor = q("actor");
    if (!actor) return;

    const m = getStageMeta(box);
    const backend = s ? s.backend : getBackend(sid, apiRef?.state?.backend);
    const station = s ? s.station : "chair";
    const status = s ? s.status : "idle";
    const plate = resolvePlate(sid, s);
    const title = resolveTitle(sid, s);
    const nowMs = Date.now();

    const doorSign = q("doorSign");
    if (doorSign) doorSign.textContent = title;

    const plateEl = q("plate");
    if (plateEl) {
      plateEl.textContent = plate;
      plateEl.classList.remove("so-backend-claude", "so-backend-agy", "so-backend-free");
      plateEl.classList.add(`so-backend-${backend}`);
    }

    if (actor.dataset.backend !== backend) {
      actor.dataset.backend = backend;
      actor.classList.remove("so-backend-claude", "so-backend-agy", "so-backend-free");
      actor.classList.add(`so-backend-${backend}`);
      const svgWrap = q("actorSvg");
      if (svgWrap) {
        svgWrap.innerHTML = svgCharacter(backend, false, Math.round(64 * m.u), Math.round(68 * m.u));
      }
    }

    actor.dataset.station = station;
    actor.dataset.status = status;

    const pos = STATIONS[station] || STATIONS.chair;
    moveActor(box, actor, pos, instant);

    const agyBubbleActive = Boolean(s && s.agyBubbleUntil > nowMs);
    actor.classList.toggle("so-working", status === "working");
    actor.classList.toggle("so-st-think", status === "thinking");
    actor.classList.toggle("so-st-perm", status === "permission");
    actor.classList.toggle("so-st-err", status === "error");
    const agyWait = waitingForAgy(s);
    actor.classList.toggle("so-st-done", status === "done" && !agyWait);
    actor.classList.toggle("so-facing-agy", agyBubbleActive);

    const actorFx = q("actorFx");
    const actorAction = q("actorAction");
    if (actorFx) {
      actorFx.classList.toggle("so-st-think", status === "thinking" && !agyBubbleActive);
      actorFx.classList.toggle("so-st-perm", status === "permission");
      actorFx.classList.toggle("so-st-err", status === "error");
      actorFx.classList.toggle("so-st-done", status === "done" && !agyBubbleActive && !agyWait);
      const showAction = agyBubbleActive || (status === "working" && Boolean(s && s.activeToolKind));
      actorFx.classList.toggle("so-st-action", showAction);
      if (actorAction) {
        if (agyBubbleActive) {
          actorAction.textContent = "\ud83d\udcde agy";
          actorAction.classList.add("so-is-agy");
        } else if (showAction) {
          actorAction.textContent = KIND_ICON[s.activeToolKind] || KIND_ICON.other;
          actorAction.classList.remove("so-is-agy");
        }
      }
    }

    const doorLight = q("doorLight");
    if (doorLight) {
      doorLight.classList.toggle("so-light-perm", status === "permission");
      doorLight.classList.toggle("so-light-err", status === "error");
      doorLight.classList.toggle("so-light-done", status === "done" && !agyWait);
    }

    box.classList.toggle("so-stage-perm", status === "permission");
    box.classList.toggle("so-stage-err", status === "error" && Boolean(s && s.errorFlashUntil > nowMs));

    const cab = q("cab");
    const desk = q("desk");
    const term = q("term");
    const termCard = q("termCard");
    const win = q("win");
    const sideDesk = q("sideDesk");
    const door = q("door");
    const subagent = q("subagent");
    const subPlate = q("subagentPlate");

    const activeWork = status === "working" || status === "permission";
    const termActive = activeWork && station === "terminal";
    const cabActive = activeWork && station === "cabinet";
    const deskActive = activeWork && station === "desk";
    const winActive = activeWork && station === "window";
    const termErr = !!(s && s.termError);

    if (cab) cab.classList.toggle("so-active", cabActive);
    if (desk) desk.classList.toggle("so-active", deskActive);
    if (term) {
      term.classList.toggle("so-active", termActive);
      term.classList.toggle("so-error", termErr);
    }
    if (termCard) {
      termCard.classList.toggle("so-active", termActive);
      termCard.classList.toggle("so-error", termErr);
    }
    if (win) win.classList.toggle("so-active", winActive);

    // Station feedback 2D tags
    const deskTag = q("deskTag");
    if (deskTag) {
      const show = deskActive && s && s.activeToolKind === "edit" && Boolean(s.activeFileName);
      deskTag.hidden = !show;
      if (show) deskTag.textContent = truncateStr(s.activeFileName, 22);
    }
    const cabTag = q("cabTag");
    if (cabTag) {
      const show = cabActive && s && s.activeToolKind === "read" && Boolean(s.activeFileName);
      cabTag.hidden = !show;
      if (show) cabTag.textContent = truncateStr(s.activeFileName, 22);
    }
    const cabSearch = q("cabSearch");
    if (cabSearch) {
      cabSearch.hidden = !(cabActive && s && s.activeToolKind === "search");
    }
    const winTag = q("winTag");
    if (winTag) {
      const show = winActive && s && Boolean(s.activeDomain);
      winTag.hidden = !show;
      if (show) winTag.textContent = truncateStr(s.activeDomain, 24);
    }

    // agy colleagues + subagent colleague
    const agyCalls = s && Array.isArray(s.agyCalls) ? s.agyCalls : [];
    const hasAgy = agyCalls.length > 0;
    m.agyCount = agyCalls.length;

    const showSub = !!(s && s.subagentActive && backend === "claude");
    m.subVisible = showSub;

    if (sideDesk) {
      sideDesk.classList.toggle("so-active", showSub || hasAgy);
      sideDesk.classList.toggle("so-agy-active", hasAgy);
    }
    if (door) door.classList.toggle("so-open", showSub || hasAgy);
    if (subagent) {
      subagent.classList.toggle("so-visible", showSub);
      subagent.classList.toggle("so-shifted", hasAgy);
    }
    if (subPlate) subPlate.hidden = !showSub;

    for (let i = 0; i < 3; i++) {
      const slotEl = q(`agySlot${i}`);
      const pEl = q(`agyPlate${i}`);
      const call = agyCalls[i] || null;
      if (slotEl) {
        slotEl.classList.toggle("so-visible", Boolean(call));
        slotEl.classList.toggle("so-leaving", Boolean(call && call.leaving));
        slotEl.dataset.agyStatus = call ? call.status : "";
      }
      if (pEl) {
        if (call) {
          pEl.hidden = false;
          const suffix = call.leaving ? (call.status === "done" ? " \u2713" : " \u2717") : "";
          pEl.textContent = call.plate + suffix;
          pEl.classList.toggle("so-agy-done", call.leaving && call.status === "done");
          pEl.classList.toggle("so-agy-err", call.leaving && call.status === "error");
        } else {
          pEl.hidden = true;
        }
      }
    }

    const agyScreenLbl = q("agyScreenLbl");
    if (agyScreenLbl) {
      const workingAgy = agyCalls.some((c) => !c.leaving);
      agyScreenLbl.hidden = !workingAgy;
    }
    const agyExtra = q("agyExtra");
    if (agyExtra) {
      const extra = agyCalls.length - 3;
      agyExtra.hidden = extra <= 0;
      if (extra > 0) agyExtra.textContent = `+${extra}`;
    }

    const termLines = q("termLines");
    if (termLines) {
      const hist = s && s.termHistory && s.termHistory.length ? s.termHistory : s && s.termCmd ? [`$ ${s.termCmd}`] : ["$ ready"];
      termLines.innerHTML = hist
        .slice(-2)
        .map((line) => `<div class="so-lbl-term-row">${safeEsc(line)}</div>`)
        .join("");
    }

    const stack = q("stack");
    const stackTag = q("stackTag");
    if (stack && stackTag) {
      const calls = s ? s.toolCalls : 0;
      const turns = s ? s.turns : 0;
      let sh;
      if (backend === "claude") {
        sh = Math.min(34, 4 + turns * 4 + calls * 2);
        stackTag.textContent = turns > 0 ? `${turns} ${turns === 1 ? "turn" : "turns"}` : `${calls} ${calls === 1 ? "tool" : "tools"}`;
      } else {
        sh = Math.min(34, 4 + calls * 3);
        stackTag.textContent = `${calls} ${calls === 1 ? "tool" : "tools"}`;
      }
      m.stackH = sh;
      stack.style.setProperty("--so-h", String(sh));
    }

    const sec = elapsedSecFor(s);
    const clockDig = q("clockDig");
    const clockHand = q("clockHand");
    if (clockDig) clockDig.textContent = fmtTime(sec);
    if (clockHand) clockHand.style.transform = `rotate(${(sec * 12) % 360}deg)`;

    layoutStageLabels(box);
  }

  // ---------- Details Pane ----------

  function renderDiffHtml(oldStr, newStr) {
    const mkLines = (str, cls, sign) =>
      String(str ?? "")
        .split("\n")
        .map((line) => `<div class="so-diff-line ${cls}">${sign} ${safeEsc(line)}</div>`)
        .join("");
    return `<div class="so-det-diff">${mkLines(oldStr, "so-diff-del", "-")}${mkLines(newStr, "so-diff-add", "+")}</div>`;
  }

  function renderInputSection(entry) {
    const inp = entry.input;
    if (!inp || typeof inp !== "object") {
      if (entry.fullArg) {
        return `<div class="so-det-sec"><div class="so-det-sec-h"><span>Input</span></div><pre class="so-det-pre">${safeEsc(entry.fullArg)}</pre></div>`;
      }
      return "";
    }

    const name = entry.tool || "";
    let body = "";

    if (name === "Bash") {
      const cmd = inp.command ?? inp.cmd ?? "";
      const desc = inp.description ? `<div class="so-det-kv"><span class="so-det-k">Description</span><span class="so-det-v">${safeEsc(inp.description)}</span></div>` : "";
      body = `${desc}<pre class="so-det-pre">${safeEsc(cmd)}</pre>`;
    } else if (name === "Read" || name === "LS") {
      const fp = inp.file_path ?? inp.path ?? "";
      body = `<div class="so-det-path">${safeEsc(fp)}</div>`;
      if (inp.offset != null || inp.limit != null) {
        body += `<div class="so-det-kv"><span class="so-det-k">Range</span><span class="so-det-v">offset ${safeEsc(inp.offset ?? 0)}, limit ${safeEsc(inp.limit ?? "")}</span></div>`;
      }
    } else if (name === "Edit") {
      const fp = inp.file_path ?? inp.path ?? "";
      body = fp ? `<div class="so-det-path">${safeEsc(fp)}</div>` : "";
      if ("old_string" in inp || "new_string" in inp) {
        body += renderDiffHtml(inp.old_string ?? "", inp.new_string ?? "");
      } else {
        body += `<pre class="so-det-pre">${safeEsc(JSON.stringify(inp, null, 2))}</pre>`;
      }
    } else if (name === "MultiEdit" && Array.isArray(inp.edits)) {
      const fp = inp.file_path ?? inp.path ?? "";
      body = fp ? `<div class="so-det-path">${safeEsc(fp)}</div>` : "";
      body += inp.edits.map((ed) => renderDiffHtml(ed?.old_string ?? "", ed?.new_string ?? "")).join("");
    } else if (name === "Write") {
      const fp = inp.file_path ?? inp.path ?? "";
      body = fp ? `<div class="so-det-path">${safeEsc(fp)}</div>` : "";
      if (typeof inp.content === "string") {
        body += `<pre class="so-det-pre">${safeEsc(capStr(inp.content, 4000))}</pre>`;
      }
    } else if (name === "Grep" || name === "Glob") {
      const pat = inp.pattern ?? "";
      const path = inp.path ?? "";
      body =
        `<div class="so-det-kv"><span class="so-det-k">Pattern</span><code class="so-det-code">${safeEsc(pat)}</code></div>` +
        (path ? `<div class="so-det-kv"><span class="so-det-k">Path</span><code class="so-det-code">${safeEsc(path)}</code></div>` : "");
    } else if (name === "WebFetch" || name === "WebSearch") {
      const target = inp.url ?? inp.query ?? "";
      const k = inp.url ? "URL" : "Query";
      body = `<div class="so-det-kv"><span class="so-det-k">${k}</span><code class="so-det-code">${safeEsc(target)}</code></div>`;
      if (inp.prompt) {
        body += `<div class="so-det-kv"><span class="so-det-k">Prompt</span><span class="so-det-v">${safeEsc(inp.prompt)}</span></div>`;
      }
    } else if (name === "Agent" || name === "Task") {
      if (inp.description) {
        body += `<div class="so-det-kv"><span class="so-det-k">Description</span><span class="so-det-v">${safeEsc(inp.description)}</span></div>`;
      }
      if (inp.prompt) {
        body += `<pre class="so-det-pre">${safeEsc(inp.prompt)}</pre>`;
      }
      if (!body) {
        body = `<pre class="so-det-pre">${safeEsc(JSON.stringify(inp, null, 2))}</pre>`;
      }
    } else {
      body = `<pre class="so-det-pre">${safeEsc(JSON.stringify(inp, null, 2))}</pre>`;
    }

    return `<div class="so-det-sec"><div class="so-det-sec-h"><span>Input</span></div>${body}</div>`;
  }

  function renderDetailsPane(s) {
    if (!viewRoot) return;
    const pane = viewRoot.querySelector("#soDetailsPane");
    if (!pane) return;

    if (!selectedLogId || !s) {
      pane.removeAttribute("open");
      pane.hidden = true;
      return;
    }

    const entry = s.logs.find((x) => x.id === selectedLogId);
    if (!entry) {
      selectedLogId = null;
      pane.removeAttribute("open");
      pane.hidden = true;
      return;
    }

    const ic = KIND_ICON[entry.isAgyCall ? "agy" : entry.kind] || "\u2022";
    const statusLabel = entry.status === "error" ? "Error" : entry.status === "running" ? "Running" : "Done";
    const statusCls = entry.status === "error" ? "so-st-err" : entry.status === "running" ? "so-st-work" : "so-st-done";
    const durStr = entry.durationMs != null ? fmtDuration(entry.durationMs) : entry.status === "running" && entry.startedAt ? fmtDuration(Date.now() - entry.startedAt) : "";

    let bodyHtml = "";

    if (entry.isAgyCall && entry.agyMeta) {
      const am = entry.agyMeta;
      const modelKind = am.model || am.kind || "default";
      const bgStatus = entry.taskDoneStatus || (entry.status === "running" ? "running" : entry.status);
      bodyHtml +=
        '<div class="so-det-sec so-det-agy-card">' +
        '<div class="so-det-sec-h"><span>agy Call</span></div>' +
        `<div class="so-det-kv"><span class="so-det-k">Model / Kind</span><code class="so-det-code">${safeEsc(modelKind)}</code></div>` +
        (am.briefPath ? `<div class="so-det-kv"><span class="so-det-k">Brief</span><code class="so-det-code">${safeEsc(am.briefPath)}</code></div>` : "") +
        (am.label ? `<div class="so-det-kv"><span class="so-det-k">Label</span><code class="so-det-code">${safeEsc(am.label)}</code></div>` : "") +
        `<div class="so-det-kv"><span class="so-det-k">Status</span><span class="so-det-v">${safeEsc(bgStatus)}${durStr ? ` \u00b7 ${safeEsc(durStr)}` : ""}</span></div>` +
        "</div>";
    }

    if (entry.kind === "think" || entry.kind === "reply") {
      const txt = entry.fullText || entry.arg || "";
      bodyHtml +=
        '<div class="so-det-sec">' +
        '<div class="so-det-sec-h"><span>Text</span><button type="button" class="so-det-copy" data-so-copy="text" aria-label="Copy output">Copy</button></div>' +
        `<pre class="so-det-pre so-det-text">${safeEsc(txt)}</pre>` +
        "</div>";
    } else if (entry.kind === "busy" || entry.kind === "done" || (entry.kind === "error" && !entry.toolUseId)) {
      bodyHtml +=
        '<div class="so-det-sec">' +
        '<div class="so-det-sec-h"><span>Details</span></div>' +
        `<pre class="so-det-pre so-det-text">${safeEsc(entry.fullText || entry.arg || "")}</pre>` +
        "</div>";
    } else {
      bodyHtml += renderInputSection(entry);
      const outText = entry.hasResult
        ? entry.resultContent || "(no output)"
        : entry.status === "running"
          ? "Running\u2026"
          : "(no output)";
      bodyHtml +=
        '<div class="so-det-sec">' +
        '<div class="so-det-sec-h"><span>Output</span><button type="button" class="so-det-copy" data-so-copy="output" aria-label="Copy output">Copy</button></div>' +
        `<pre class="so-det-pre so-det-out${entry.isError ? " so-is-err" : ""}">${safeEsc(outText)}</pre>` +
        "</div>";
    }

    pane.innerHTML =
      '<div class="so-det-head">' +
      '<button type="button" class="so-det-back" data-so-back aria-label="Back to events">\u2190 Back</button>' +
      '<div class="so-det-title-wrap">' +
      `<span class="so-det-ic" aria-hidden="true">${ic}</span>` +
      `<span class="so-det-title">${safeEsc(entry.tool)}</span>` +
      `<span class="so-det-badge ${statusCls}">${safeEsc(statusLabel)}</span>` +
      (durStr ? `<span class="so-det-dur">${safeEsc(durStr)}</span>` : "") +
      "</div>" +
      "</div>" +
      `<div class="so-det-body">${bodyHtml}</div>`;

    pane.hidden = false;
    pane.setAttribute("open", "");

    pane.querySelector("[data-so-back]")?.addEventListener("click", () => {
      closeDetails();
    });

    pane.querySelectorAll("[data-so-copy]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.soCopy;
        const text = mode === "text" ? entry.fullText || entry.arg || "" : entry.resultContent || "";
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(
            () => {
              btn.textContent = "Copied";
              addTimer(() => {
                if (btn.isConnected) btn.textContent = "Copy";
              }, 1400);
            },
            () => {},
          );
        }
      });
    });
  }

  function closeDetails() {
    selectedLogId = null;
    if (!viewRoot) return;
    const pane = viewRoot.querySelector("#soDetailsPane");
    if (pane) {
      pane.removeAttribute("open");
      pane.hidden = true;
    }
    viewRoot.querySelectorAll("#soLogList .so-log-row.so-selected").forEach((r) => {
      r.classList.remove("so-selected");
      r.removeAttribute("aria-current");
    });
  }

  function renderRoom(instant) {
    if (!viewRoot) return;
    const sid = activeSid;
    const s = sid ? getOrCreateSession(sid) : null;
    const backend = s ? s.backend : getBackend(sid, apiRef?.state?.backend);
    const status = s ? s.status : "idle";

    // Now bar
    const nowBar = viewRoot.querySelector("#soNowBar");
    if (nowBar) {
      const info = buildNowBarContent(sid, s);
      if (!info) {
        nowBar.hidden = true;
      } else {
        nowBar.hidden = false;
        nowBar.className = `so-now-bar ${info.cls}`;
        nowBar.innerHTML =
          `<span class="so-now-ic" aria-hidden="true">${info.icon}</span>` +
          '<div class="so-now-text">' +
          `<span class="so-now-tool">${safeEsc(info.title)}</span>` +
          (info.arg ? ` <span class="so-now-arg">${safeEsc(info.arg)}</span>` : "") +
          "</div>";
      }
    }

    const stage = viewRoot.querySelector("#soRoomStage");
    if (stage) {
      applyRoomStateToDom(stage, sid, s, instant);
    }

    const emptyHint = viewRoot.querySelector("#soEmptyHint");
    if (emptyHint) emptyHint.hidden = !!sid;

    const headDot = viewRoot.querySelector("#soHeadDot");
    if (headDot) headDot.className = `so-dot so-dot-${backend}`;

    const headTitle = viewRoot.querySelector("#soHeadTitle");
    if (headTitle) headTitle.textContent = resolveTitle(sid, s);

    const headState = viewRoot.querySelector("#soHeadState");
    if (headState) {
      const perm = sid ? findPendingPermForSid(sid) : null;
      let cls = "so-stage-state";
      let label = "Idle";
      if (perm || status === "permission") {
        cls += " so-st-perm";
        label = "Waiting for permission";
      } else if (status === "error") {
        cls += " so-st-err";
        label = "Error";
      } else if (waitingForAgy(s)) {
        cls += " so-st-work";
        label = "Waiting for agy\u2026";
      } else if (status === "done") {
        cls += " so-st-done";
        label = "Done";
      } else if (status === "thinking") {
        cls += " so-st-work";
        label = "Thinking\u2026";
      } else if (status === "working") {
        cls += " so-st-work";
        label = s && s.activeTool ? `Running: ${s.activeTool}` : "Running";
      }
      headState.className = cls;
      headState.textContent = label;
    }

    // Permission card
    const permCard = viewRoot.querySelector("#soPermCard");
    const permCmd = viewRoot.querySelector("#soPermCmd");
    const perm = sid ? findPendingPermForSid(sid) : null;
    if (permCard && permCmd) {
      if (perm) {
        permCard.dataset.permId = perm.id || "";
        const cmdText = perm.command ? `${perm.name}: ${perm.command}` : perm.name;
        permCmd.textContent = cmdText;
        permCard.hidden = false;
        permCard.classList.add("so-show");
      } else {
        delete permCard.dataset.permId;
        permCard.classList.remove("so-show");
        permCard.hidden = true;
      }
    }

    // Stats
    const stat1Label = viewRoot.querySelector("#soStat1Label");
    const stat1Val = viewRoot.querySelector("#soStat1Val");
    const stat2Label = viewRoot.querySelector("#soStat2Label");
    const stat2Val = viewRoot.querySelector("#soStat2Val");
    const statElapsed = viewRoot.querySelector("#soStatElapsed");
    if (stat1Label && stat1Val && stat2Label && stat2Val) {
      if (backend === "claude") {
        stat1Label.textContent = "Cost";
        stat1Val.textContent = `$${(s ? s.cost : 0).toFixed(4)}`;
        stat2Label.textContent = "Turns";
        stat2Val.textContent = String(s ? s.turns : 0);
      } else {
        stat1Label.textContent = "Tool calls";
        stat1Val.textContent = String(s ? s.toolCalls : 0);
        stat2Label.textContent = "Plan";
        stat2Val.textContent = backend === "free" ? "Free" : "Flat fee";
      }
    }
    if (statElapsed) statElapsed.textContent = fmtTime(elapsedSecFor(s));

    // Log header & rows
    const logTag = viewRoot.querySelector("#soLogBackendTag");
    if (logTag) logTag.textContent = resolvePlate(sid, s);

    const logList = viewRoot.querySelector("#soLogList");
    if (logList) {
      const logs = s ? s.logs : [];
      if (!logs.length) {
        logList.innerHTML = `<div class="so-log-empty">${sid ? "Waiting for events\u2026" : "Start or open a session to see live events."}</div>`;
      } else {
        const wasNearBottom = logList.scrollHeight - logList.scrollTop - logList.clientHeight < 40;
        logList.innerHTML = logs
          .map((ev, i) => {
            const isSel = selectedLogId === ev.id;
            const cls = [
              "so-log-row",
              i === logs.length - 1 ? "so-cur" : "",
              isSel ? "so-selected" : "",
              ev.isPerm ? "so-is-perm" : "",
              ev.isError ? "so-is-err" : "",
              ev.isDone ? "so-is-done" : "",
            ]
              .filter(Boolean)
              .join(" ");
            const ic = KIND_ICON[ev.isAgyCall ? "agy" : ev.kind] || "\u2022";
            const agyBadge = ev.isAgyCall ? '<span class="so-log-badge so-badge-agy">agy</span>' : "";
            return (
              `<button type="button" class="${cls}" data-log-id="${safeEsc(ev.id)}"${isSel ? ' aria-current="true"' : ""}>` +
              `<span class="so-log-ic" aria-hidden="true">${ic}</span>` +
              `<span class="so-log-main"><span class="so-log-tool">${safeEsc(ev.tool)}</span>${agyBadge}<span class="so-log-arg">${safeEsc(ev.arg || "")}</span></span>` +
              `<span class="so-log-ts">${safeEsc(ev.ts || "")}</span>` +
              "</button>"
            );
          })
          .join("");
        if (wasNearBottom && !selectedLogId) {
          logList.scrollTop = logList.scrollHeight;
        }
      }
    }

    if (selectedLogId) {
      renderDetailsPane(s);
    } else {
      const pane = viewRoot.querySelector("#soDetailsPane");
      if (pane && !pane.hidden) {
        pane.removeAttribute("open");
        pane.hidden = true;
      }
    }
  }

  function getFloorSids() {
    const set = new Set();
    if (apiRef && apiRef.runs) {
      for (const sid of apiRef.runs.keys()) set.add(sid);
    }
    if (apiRef && apiRef.perms) {
      for (const sid of apiRef.perms.values()) {
        if (sid) set.add(sid);
      }
    }
    if (activeSid) set.add(activeSid);
    return [...set];
  }

  function getFloorBadge(sid, s) {
    const hasPerm = !!findPendingPermForSid(sid);
    if (hasPerm || (s && s.status === "permission")) {
      return { text: "Waiting for permission", cls: "so-st-perm" };
    }
    if (s && s.status === "error") {
      return { text: "Error", cls: "so-st-err" };
    }
    const isRunning =
      (apiRef && apiRef.runs && apiRef.runs.has(sid)) ||
      (s && (s.status === "working" || s.status === "thinking"));
    if (waitingForAgy(s)) {
      return { text: "Waiting for agy", cls: "so-st-work" };
    }
    if (isRunning) {
      return { text: "Running", cls: "so-st-work" };
    }
    return { text: "Done", cls: "so-st-done" };
  }

  function updateFloorCountBadge() {
    if (!viewRoot) return;
    const el = viewRoot.querySelector("#soFloorCount");
    if (el) el.textContent = String(getFloorSids().length);
  }

  function renderFloor() {
    if (!viewRoot) return;
    const grid = viewRoot.querySelector("#soFloorGrid");
    const empty = viewRoot.querySelector("#soFloorEmpty");
    const title = viewRoot.querySelector("#soFloorHeading");
    if (!grid || !empty) return;

    const sids = getFloorSids();
    if (title) {
      title.textContent = `Floor \u00b7 ${sids.length} ${sids.length === 1 ? "session" : "sessions"}`;
    }

    if (!sids.length) {
      grid.innerHTML = "";
      empty.hidden = false;
      return;
    }

    empty.hidden = true;
    grid.innerHTML = "";

    for (const sid of sids) {
      rebuildFromRunIfNeeded(sid);
      const s = getOrCreateSession(sid);
      const backend = s.backend;
      const badge = getFloorBadge(sid, s);
      const roomTitle = resolveTitle(sid, s);
      const plate = resolvePlate(sid, s);
      const agyCount = Array.isArray(s.agyCalls) ? s.agyCalls.filter((c) => !c.leaving).length : 0;
      const agyBadgeHtml = agyCount > 0 ? `<span class="so-mini-agy-badge">agy \u00d7${agyCount}</span>` : "";

      const card = document.createElement("button");
      card.type = "button";
      card.className = `so-mini-card ${badge.cls}`;
      card.dataset.sid = sid;
      card.innerHTML =
        `<div class="so-mini-stage"><div class="so-mini-badges">${agyBadgeHtml}<span class="so-mini-badge">${safeEsc(badge.text)}</span></div>${buildRoomHTML(backend, roomTitle, plate)}</div>` +
        `<div class="so-mini-meta"><div class="so-mini-info"><div class="so-mini-title">${safeEsc(roomTitle)}</div><div class="so-mini-sub">${safeEsc(plate)}</div></div><span class="so-mini-action">Open \u2192</span></div>`;

      applyRoomStateToDom(card, sid, s, true);
      card.addEventListener("click", () => {
        const row = apiRef?.state?.sessions?.find((x) => x.id === sid);
        const cwd = row?.cwd || s.cwd || "";
        const branch = row?.branch || "";
        activeSid = sid;
        selectedLogId = null;
        if (cwd) activeCwd = cwd;
        if (typeof openSession === "function") {
          Promise.resolve(openSession(sid, cwd, branch)).catch(() => {});
        }
        switchTab("room");
      });
      grid.appendChild(card);
      if (resizeObserver) {
        const stage = card.querySelector(".so-mini-stage");
        if (stage) resizeObserver.observe(stage);
      }
    }

    scheduleFit();
  }

  function switchTab(tab) {
    currentTab = tab === "floor" ? "floor" : "room";
    if (!viewRoot) return;
    const roomEl = viewRoot.querySelector("#soRoomView");
    const floorEl = viewRoot.querySelector("#soFloorView");
    const headWho = viewRoot.querySelector("#soStageHeadWho");
    const headState = viewRoot.querySelector("#soHeadState");
    if (roomEl) roomEl.hidden = currentTab !== "room";
    if (floorEl) floorEl.hidden = currentTab !== "floor";
    if (headWho) headWho.hidden = currentTab !== "room";
    if (headState) headState.hidden = currentTab !== "room";

    viewRoot.querySelectorAll(".so-tab").forEach((btn) => {
      const on = btn.dataset.soTab === currentTab;
      btn.classList.toggle("so-on", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
    });
    if (currentTab === "room") {
      renderRoom(true);
    } else {
      closeDetails();
      renderFloor();
    }
    scheduleFit();
  }

  function tickClocks() {
    if (!viewOpen || !viewRoot || document.hidden) return;
    if (currentTab === "room" && activeSid) {
      const s = sessions.get(activeSid);
      if (s && (s.status === "working" || s.status === "thinking" || s.status === "permission")) {
        const sec = elapsedSecFor(s);
        const txt = fmtTime(sec);
        const el = viewRoot.querySelector("#soStatElapsed");
        if (el) el.textContent = txt;
        const dig = viewRoot.querySelector('#soRoomStage [data-el="clockDig"]');
        if (dig) dig.textContent = txt;
        const hand = viewRoot.querySelector('#soRoomStage [data-el="clockHand"]');
        if (hand) hand.style.transform = `rotate(${(sec * 12) % 360}deg)`;
      }
    }
  }

  function syncVisibility() {
    if (!viewRoot) return;
    viewRoot.classList.toggle("so-paused", document.hidden);
    if (document.hidden) {
      cancelAllWalks();
    } else if (viewOpen) {
      if (currentTab === "room") renderRoom(true);
      else renderFloor();
      scheduleFit();
    }
  }

  function cleanupView() {
    viewOpen = false;
    selectedLogId = null;
    clearAllTimers();
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (onResizeBound) {
      window.removeEventListener("resize", onResizeBound);
      onResizeBound = null;
    }
    if (onVisBound) {
      document.removeEventListener("visibilitychange", onVisBound);
      onVisBound = null;
    }
    if (onKeyDownBound) {
      window.removeEventListener("keydown", onKeyDownBound);
      onKeyDownBound = null;
    }
    viewRoot = null;
  }

  function renderView(container) {
    cleanupView();
    viewOpen = true;
    currentTab = "room";

    if (apiRef && apiRef.runs) {
      for (const sid of apiRef.runs.keys()) {
        rebuildFromRunIfNeeded(sid);
      }
    }
    if (activeSid) {
      rebuildFromRunIfNeeded(activeSid);
    }

    const initBackend = activeSid
      ? getOrCreateSession(activeSid).backend
      : getBackend(null, apiRef?.state?.backend);
    const initTitle = resolveTitle(activeSid, activeSid ? sessions.get(activeSid) : null);
    const initPlate = resolvePlate(activeSid, activeSid ? sessions.get(activeSid) : null);

    container.innerHTML =
      '<div class="so-root" data-plugin="session-office">' +
      '<div class="so-toolbar">' +
      '<div class="so-toolbar-left">' +
      '<div class="so-tabs" role="tablist" aria-label="Session Office views">' +
      '<button type="button" class="so-tab so-on" role="tab" aria-selected="true" data-so-tab="room">Room</button>' +
      '<button type="button" class="so-tab" role="tab" aria-selected="false" data-so-tab="floor">Floor <span class="so-tab-count" id="soFloorCount">0</span></button>' +
      "</div>" +
      '<div class="so-stage-who" id="soStageHeadWho">' +
      `<span class="so-dot so-dot-${safeEsc(initBackend)}" id="soHeadDot"></span>` +
      `<span class="so-stage-title" id="soHeadTitle">${safeEsc(initTitle)}</span>` +
      "</div>" +
      '<span class="so-stage-state" id="soHeadState">Idle</span>' +
      "</div>" +
      '<span class="so-meta-pill">0 tokens \u00b7 live SSE replay</span>' +
      "</div>" +
      '<section class="so-room-view" id="soRoomView" aria-label="Session room">' +
      '<div class="so-stage-card">' +
      '<div class="so-stage-viewport" id="soRoomStage">' +
      '<div class="so-now-bar" id="soNowBar" hidden></div>' +
      buildRoomHTML(initBackend, initTitle, initPlate) +
      '<div class="so-empty-hint" id="soEmptyHint">Start or open a session</div>' +
      '<div class="so-perm-card" id="soPermCard" role="dialog" aria-label="Permission request" hidden>' +
      '<div class="so-perm-title">\u26a0 Permission required</div>' +
      '<div class="so-perm-cmd" id="soPermCmd"></div>' +
      '<div class="so-perm-actions">' +
      '<button type="button" class="so-perm-btn so-deny" id="soBtnDeny">Deny</button>' +
      '<button type="button" class="so-perm-btn so-allow" id="soBtnAllow">Allow</button>' +
      "</div>" +
      "</div>" +
      '<div class="so-stage-chips" aria-label="Station legend">' +
      '<span class="so-chip">Desk: Edit</span>' +
      '<span class="so-chip">Files: Read/Grep</span>' +
      '<span class="so-chip">Terminal: Bash</span>' +
      '<span class="so-chip">Window: Web</span>' +
      "</div>" +
      "</div>" +
      "</div>" +
      '<div class="so-log-card" aria-label="Session event log">' +
      '<div class="so-stats-grid">' +
      '<div class="so-stat-box"><div class="so-stat-k" id="soStat1Label">Cost</div><div class="so-stat-v" id="soStat1Val">$0.0000</div></div>' +
      '<div class="so-stat-box"><div class="so-stat-k" id="soStat2Label">Turns</div><div class="so-stat-v" id="soStat2Val">0</div></div>' +
      '<div class="so-stat-box"><div class="so-stat-k">Elapsed</div><div class="so-stat-v" id="soStatElapsed">00:00</div></div>' +
      "</div>" +
      '<div class="so-log-head">' +
      "<span>Events</span>" +
      `<span class="so-log-sub" id="soLogBackendTag">${safeEsc(initPlate)}</span>` +
      "</div>" +
      '<div class="so-log-list" id="soLogList"></div>' +
      '<dialog class="so-details-pane" id="soDetailsPane" aria-label="Event details" hidden></dialog>' +
      "</div>" +
      "</section>" +
      '<section class="so-floor-view" id="soFloorView" hidden aria-label="Office floor">' +
      '<div class="so-floor-head">' +
      '<h3 id="soFloorHeading">Floor</h3>' +
      "<span>Click a room to open that session</span>" +
      "</div>" +
      '<div class="so-floor-empty" id="soFloorEmpty" hidden>No active sessions. Start or open a session to see it on the floor.</div>' +
      '<div class="so-floor-grid" id="soFloorGrid"></div>' +
      "</section>" +
      "</div>";

    viewRoot = container.firstElementChild;
    if (document.hidden) viewRoot.classList.add("so-paused");

    // Tab clicks
    viewRoot.querySelectorAll(".so-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.soTab));
    });

    // Event log row clicks -> open details pane
    viewRoot.querySelector("#soLogList")?.addEventListener("click", (ev) => {
      const row = ev.target.closest(".so-log-row[data-log-id]");
      if (!row) return;
      selectedLogId = row.dataset.logId;
      const s = activeSid ? sessions.get(activeSid) : null;
      viewRoot.querySelectorAll("#soLogList .so-log-row").forEach((r) => {
        const on = r.dataset.logId === selectedLogId;
        r.classList.toggle("so-selected", on);
        if (on) r.setAttribute("aria-current", "true");
        else r.removeAttribute("aria-current");
      });
      renderDetailsPane(s);
    });

    // Esc closes details pane when open (dialog[open] prevents plugins.js from closing the whole view)
    onKeyDownBound = (ev) => {
      if (ev.key === "Escape" && selectedLogId && viewOpen && viewRoot) {
        ev.preventDefault();
        ev.stopPropagation();
        closeDetails();
      }
    };
    window.addEventListener("keydown", onKeyDownBound);

    // Permission card buttons
    const onPermAnswer = (key) => {
      const card = viewRoot?.querySelector("#soPermCard");
      const permId = card?.dataset.permId;
      if (!permId) return;
      if (typeof answer === "function") answer(permId, key);
      if (activeSid) {
        const s = sessions.get(activeSid);
        if (s && s.pendingPerm && s.pendingPerm.id === permId) {
          s.pendingPerm = null;
          if (s.status === "permission") s.status = "working";
        }
      }
      renderRoom(false);
    };
    viewRoot.querySelector("#soBtnAllow")?.addEventListener("click", () => onPermAnswer("y"));
    viewRoot.querySelector("#soBtnDeny")?.addEventListener("click", () => onPermAnswer("n"));

    // Responsive fit + visibility + 1s elapsed clock
    onResizeBound = () => scheduleFit();
    window.addEventListener("resize", onResizeBound);
    onVisBound = () => syncVisibility();
    document.addEventListener("visibilitychange", onVisBound);

    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => scheduleFit());
      const stageEl = viewRoot.querySelector("#soRoomStage");
      if (stageEl) resizeObserver.observe(stageEl);
    }

    clockTimer = setInterval(tickClocks, 1000);

    renderRoom(true);
    updateFloorCountBadge();
    fitStages();
    scheduleFit();
  }

  Plugins.register(PLUGIN_ID, {
    mount(api) {
      apiRef = api;
      activeSid = api.state?.sessionId || null;
      activeCwd = api.state?.cwd || "";

      api.on("event", handleSseEvent);
      api.on("session", handleSessionChange);

      api.addHeaderButton({
        id: "office",
        icon: BUILDING_SVG,
        title: "Session Office",
        onClick() {
          api.openView({
            id: "office",
            title: "Session Office",
            render: renderView,
            onClose: cleanupView,
          });
        },
      });
    },
    unmount() {
      cleanupView();
      sessions.clear();
      apiRef = null;
      activeSid = null;
      activeCwd = "";
    },
  });
})();
