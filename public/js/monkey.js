// Monkey mascot SVG, state derivation, and Now bar. Classic script: shares globals with the other public/js files; load order is in index.html.

const MONKEY_STATES = new Set([
  "idle", "thinking", "reading", "editing", "bash", "web", "subagent", "permission", "error", "done",
]);

const MONKEY_SVG = `<svg class="monkey-svg" viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <ellipse cx="60" cy="109" rx="25" ry="4.5" fill="#000" opacity="0.14"/>
  <g class="mk-prop mk-prop-perm"><circle cx="60" cy="58" r="38" fill="#f5c542" opacity="0.15"/></g>
  <g class="mk-prop mk-prop-subagents">
    <g class="mk-sub-l">
      <ellipse cx="19" cy="104" rx="10" ry="3" fill="#000" opacity="0.12"/>
      <circle cx="11" cy="76" r="4" fill="#9c5e31"/><circle cx="27" cy="76" r="4" fill="#9c5e31"/>
      <ellipse cx="19" cy="92" rx="8.5" ry="9" fill="#8f562b"/><ellipse cx="19" cy="93" rx="5" ry="5.5" fill="#f6dfc4"/>
      <circle cx="19" cy="77" r="10" fill="#9c5e31"/><ellipse cx="19" cy="79" rx="7.2" ry="6" fill="#f8e3ca"/>
      <circle cx="16" cy="77" r="1.7" fill="#2b1b12"/><circle cx="22" cy="77" r="1.7" fill="#2b1b12"/>
      <path d="M16.5 81.5 Q19 83.5 21.5 81.5" stroke="#6b3e1d" stroke-width="1.4" stroke-linecap="round"/>
    </g>
    <g class="mk-sub-r">
      <ellipse cx="101" cy="104" rx="10" ry="3" fill="#000" opacity="0.12"/>
      <circle cx="93" cy="76" r="4" fill="#9c5e31"/><circle cx="109" cy="76" r="4" fill="#9c5e31"/>
      <ellipse cx="101" cy="92" rx="8.5" ry="9" fill="#8f562b"/><ellipse cx="101" cy="93" rx="5" ry="5.5" fill="#f6dfc4"/>
      <circle cx="101" cy="77" r="10" fill="#9c5e31"/><ellipse cx="101" cy="79" rx="7.2" ry="6" fill="#f8e3ca"/>
      <circle cx="98" cy="77" r="1.7" fill="#2b1b12"/><circle cx="104" cy="77" r="1.7" fill="#2b1b12"/>
      <path d="M98.5 81.5 Q101 83.5 103.5 81.5" stroke="#6b3e1d" stroke-width="1.4" stroke-linecap="round"/>
    </g>
  </g>
  <g class="mk-whole">
    <g class="mk-tail">
      <path d="M75 91 C92 92, 104 82, 102 68 C100 58, 91 57, 89 64" stroke="#7d4a23" stroke-width="6.5" stroke-linecap="round" fill="none"/>
    </g>
    <g class="mk-body">
      <ellipse cx="60" cy="87" rx="20" ry="18" fill="#8f562b"/>
      <ellipse cx="60" cy="89" rx="12.5" ry="12.5" fill="#f6dfc4"/>
      <ellipse cx="46" cy="102" rx="7.5" ry="5" fill="#7d4a23"/><ellipse cx="46" cy="102.5" rx="4" ry="2.6" fill="#e9c4a0"/>
      <ellipse cx="74" cy="102" rx="7.5" ry="5" fill="#7d4a23"/><ellipse cx="74" cy="102.5" rx="4" ry="2.6" fill="#e9c4a0"/>
    </g>
    <g class="mk-arm-left">
      <path d="M43 79 Q32 85 35 94" stroke="#8f562b" stroke-width="8" stroke-linecap="round"/>
      <circle cx="35" cy="94" r="4.6" fill="#f6dfc4"/>
    </g>
    <g class="mk-arm-right">
      <path d="M77 79 Q88 85 85 94" stroke="#8f562b" stroke-width="8" stroke-linecap="round"/>
      <circle cx="85" cy="94" r="4.6" fill="#f6dfc4"/>
    </g>
    <g class="mk-head">
      <circle cx="33" cy="52" r="10.5" fill="#8f562b"/><circle cx="33" cy="52" r="6" fill="#f0b69e"/>
      <circle cx="87" cy="52" r="10.5" fill="#8f562b"/><circle cx="87" cy="52" r="6" fill="#f0b69e"/>
      <path d="M55 30 Q59 20 63 29 Q67 23 67 31 Z" fill="#9c5e31"/>
      <ellipse cx="60" cy="52" rx="25.5" ry="22.5" fill="#9c5e31"/>
      <ellipse cx="50" cy="49" rx="11.2" ry="10.2" fill="#f8e3ca"/>
      <ellipse cx="70" cy="49" rx="11.2" ry="10.2" fill="#f8e3ca"/>
      <ellipse cx="60" cy="58.5" rx="19" ry="12.5" fill="#f8e3ca"/>
      <ellipse cx="42.5" cy="57.5" rx="4.2" ry="2.5" fill="#f2998d" opacity="0.55"/>
      <ellipse cx="77.5" cy="57.5" rx="4.2" ry="2.5" fill="#f2998d" opacity="0.55"/>
      <ellipse cx="60" cy="55.5" rx="2.7" ry="1.8" fill="#6b3e1d"/>
      <g class="mk-eyes">
        <g class="mk-eyes-open">
          <g class="mk-pupils">
            <circle cx="50" cy="49" r="5" fill="#2b1b12"/>
            <circle cx="51.7" cy="47.2" r="1.7" fill="#ffffff"/>
            <circle cx="48.5" cy="50.7" r="0.85" fill="#ffffff"/>
            <circle cx="70" cy="49" r="5" fill="#2b1b12"/>
            <circle cx="71.7" cy="47.2" r="1.7" fill="#ffffff"/>
            <circle cx="68.5" cy="50.7" r="0.85" fill="#ffffff"/>
          </g>
          <g class="mk-eyelids">
            <ellipse cx="50" cy="49" rx="5.5" ry="5.5" fill="#f8e3ca"/>
            <ellipse cx="70" cy="49" rx="5.5" ry="5.5" fill="#f8e3ca"/>
          </g>
        </g>
        <g class="mk-eyes-happy">
          <path d="M45 50 Q50 44 55 50" stroke="#2b1b12" stroke-width="2.6" stroke-linecap="round"/>
          <path d="M65 50 Q70 44 75 50" stroke="#2b1b12" stroke-width="2.6" stroke-linecap="round"/>
        </g>
        <g class="mk-brows-sad">
          <path d="M45 43 L54 41" stroke="#6b3e1d" stroke-width="2.2" stroke-linecap="round"/>
          <path d="M75 43 L66 41" stroke="#6b3e1d" stroke-width="2.2" stroke-linecap="round"/>
        </g>
      </g>
      <g class="mk-mouth">
        <path class="mk-mouth-smile" d="M54 61 Q60 66 66 61" stroke="#6b3e1d" stroke-width="2.2" stroke-linecap="round"/>
        <path class="mk-mouth-think" d="M56.5 62.5 Q60.5 61 64.5 63" stroke="#6b3e1d" stroke-width="2.2" stroke-linecap="round"/>
        <g class="mk-mouth-open">
          <path d="M54 60 Q60 68.5 66 60 Z" fill="#6b3e1d"/>
          <ellipse cx="60" cy="64" rx="3.4" ry="2" fill="#e87a7a"/>
        </g>
        <path class="mk-mouth-sad" d="M54.5 65 Q60 60.5 65.5 65" stroke="#6b3e1d" stroke-width="2.2" stroke-linecap="round"/>
        <g class="mk-mouth-joy">
          <path d="M53 60 Q60 69.5 67 60 Z" fill="#6b3e1d"/>
          <ellipse cx="60" cy="64.5" rx="3.8" ry="2.2" fill="#f0837e"/>
        </g>
      </g>
      <g class="mk-prop mk-prop-glasses">
        <circle cx="50" cy="49" r="7.4" fill="#93c5fd" fill-opacity="0.22" stroke="#3b3632" stroke-width="2.2"/>
        <circle cx="70" cy="49" r="7.4" fill="#93c5fd" fill-opacity="0.22" stroke="#3b3632" stroke-width="2.2"/>
        <path d="M57.4 49 H62.6" stroke="#3b3632" stroke-width="2.2"/>
      </g>
      <g class="mk-prop mk-prop-error">
        <path class="mk-sweat" d="M79 38 C79 38 82.5 42.5 82.5 44.5 A3.5 3.5 0 1 1 75.5 44.5 C75.5 42.5 79 38 79 38 Z" fill="#60a5fa"/>
      </g>
    </g>
    <g class="mk-prop mk-arm-wave">
      <path d="M77 79 Q96 71 102 47" stroke="#8f562b" stroke-width="8.5" stroke-linecap="round"/>
      <circle cx="102" cy="46" r="5.4" fill="#f6dfc4"/>
      <path d="M93 38 Q95 34 99 34" stroke="#f5c542" stroke-width="2" stroke-linecap="round"/>
      <path d="M109 39 Q113 42 113 47" stroke="#f5c542" stroke-width="2" stroke-linecap="round"/>
    </g>
    <g class="mk-prop mk-prop-binoculars">
      <rect x="40" y="42" width="16" height="14" rx="6" fill="#334155"/>
      <rect x="64" y="42" width="16" height="14" rx="6" fill="#334155"/>
      <rect x="55" y="46" width="10" height="6" rx="2" fill="#475569"/>
      <circle cx="48" cy="49" r="5" fill="#38bdf8"/><circle cx="72" cy="49" r="5" fill="#38bdf8"/>
      <circle cx="46.5" cy="47.5" r="1.7" fill="#e0f2fe"/><circle cx="70.5" cy="47.5" r="1.7" fill="#e0f2fe"/>
    </g>
    <g class="mk-prop mk-prop-book">
      <path d="M36 84 Q48 80 60 85 L60 105 Q48 100 36 104 Z" fill="#3b82f6"/>
      <path d="M84 84 Q72 80 60 85 L60 105 Q72 100 84 104 Z" fill="#2563eb"/>
      <path d="M39 85 Q49 82 59 86 L59 102 Q49 98 39 101 Z" fill="#fef9ef"/>
      <path class="mk-page-flip" d="M61 86 Q71 82 81 85 L81 101 Q71 98 61 102 Z" fill="#fffdf7"/>
      <line x1="43" y1="90" x2="54" y2="91" stroke="#cbd5e1" stroke-width="1.6" stroke-linecap="round"/>
      <line x1="43" y1="94" x2="54" y2="95" stroke="#cbd5e1" stroke-width="1.6" stroke-linecap="round"/>
      <line x1="65" y1="91" x2="76" y2="90" stroke="#cbd5e1" stroke-width="1.6" stroke-linecap="round"/>
      <line x1="65" y1="95" x2="76" y2="94" stroke="#cbd5e1" stroke-width="1.6" stroke-linecap="round"/>
    </g>
    <g class="mk-prop mk-prop-laptop">
      <rect x="37" y="80" width="46" height="24" rx="5" fill="#334155"/>
      <rect class="mk-laptop-glow" x="40" y="83" width="40" height="17" rx="3" fill="#0f172a"/>
      <rect x="43" y="86" width="16" height="2.2" rx="1" fill="#f5c542"/>
      <rect x="43" y="90.5" width="24" height="2.2" rx="1" fill="#6cc28f"/>
      <rect x="43" y="95" width="12" height="2.2" rx="1" fill="#60a5fa"/>
      <path d="M32 104 H88 L85 107.5 H35 Z" fill="#64748b"/>
    </g>
    <g class="mk-prop mk-prop-wrench">
      <path d="M87 79 L101 65" stroke="#94a3b8" stroke-width="5.5" stroke-linecap="round"/>
      <path d="M98 62 A6 6 0 1 1 104 68 L101 65 Z" fill="#cbd5e1"/>
      <circle cx="86" cy="80" r="3.2" fill="#cbd5e1"/>
    </g>
    <g class="mk-prop mk-prop-banana">
      <path d="M32 76 C28 66, 36 58, 46 62 C41 66, 39 72, 41 78 C37 80, 34 79, 32 76 Z" fill="#f5c542"/>
      <path d="M45 61 L48 60" stroke="#7c4a21" stroke-width="2.4" stroke-linecap="round"/>
      <path d="M32 76 L31 78" stroke="#7c4a21" stroke-width="2" stroke-linecap="round"/>
    </g>
  </g>
  <g class="mk-prop mk-prop-think">
    <circle cx="86" cy="34" r="3" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1"/>
    <circle cx="91" cy="27" r="4.2" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1"/>
    <rect x="86" y="7" width="29" height="17" rx="8.5" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1"/>
    <circle class="mk-dot-1" cx="94.5" cy="15.5" r="2" fill="#64748b"/>
    <circle class="mk-dot-2" cx="100.5" cy="15.5" r="2" fill="#64748b"/>
    <circle class="mk-dot-3" cx="106.5" cy="15.5" r="2" fill="#64748b"/>
  </g>
  <g class="mk-prop mk-prop-terminal">
    <rect x="6" y="10" width="35" height="23" rx="6" fill="#18181b" stroke="#3f3f46" stroke-width="1.2"/>
    <circle cx="11.5" cy="15" r="1.4" fill="#ef4444"/><circle cx="15.5" cy="15" r="1.4" fill="#f59e0b"/><circle cx="19.5" cy="15" r="1.4" fill="#22c55e"/>
    <path d="M11 22 L14.5 24.5 L11 27" stroke="#4ade80" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
    <rect class="mk-term-cursor" x="17" y="25.5" width="7" height="2" rx="1" fill="#4ade80"/>
  </g>
  <g class="mk-prop mk-prop-perm">
    <circle class="mk-perm-ring" cx="99" cy="19" r="9.5" fill="#f5c542" opacity="0.45"/>
    <circle class="mk-perm-dot" cx="99" cy="19" r="9" fill="#f5c542"/>
    <rect x="97.7" y="13.5" width="2.6" height="6.2" rx="1.3" fill="#1f1606"/>
    <circle cx="99" cy="22.8" r="1.4" fill="#1f1606"/>
  </g>
  <g class="mk-prop mk-prop-error">
    <path d="M52 17 L56 12 L60 17 L64 12 L68 17" stroke="#e57a6e" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
  </g>
  <g class="mk-prop mk-prop-confetti">
    <g class="mk-confetti-1"><rect x="20" y="18" width="6" height="6" rx="1.5" fill="#f5c542" transform="rotate(18 23 21)"/><circle cx="96" cy="28" r="3.2" fill="#4ade80"/></g>
    <g class="mk-confetti-2"><rect x="86" y="12" width="6.5" height="4" rx="1.5" fill="#f472b6" transform="rotate(-24 89 14)"/><circle cx="28" cy="34" r="2.8" fill="#60a5fa"/></g>
    <g class="mk-confetti-3"><rect x="57" y="10" width="5.5" height="5.5" rx="1.5" fill="#fb923c" transform="rotate(35 60 13)"/><circle cx="104" cy="46" r="2.6" fill="#f5c542"/></g>
  </g>
</svg>`;

function monkeyHTML(st, size = 56) {
  const s = MONKEY_STATES.has(st) ? st : "idle";
  const px = Number(size) || 56;
  const logo = window.AGENT && window.AGENT.logo;
  if (logo) return `<img class="monkey agent-logo" data-state="${s}" src="${esc(logo)}" width="${px}" height="${px}" alt="">`;
  return `<span class="monkey" data-state="${s}" style="width:${px}px;height:${px}px">${MONKEY_SVG}</span>`;
}

// Temporary done / error flash after a turn completes (expires after 4s).
let monkeyFlash = null; // { sid, state: "done" | "error", until, elapsed }
let monkeyFlashTimer = null;

function setMonkeyFlash(st) {
  if (st !== "done" && st !== "error") return;
  const run = state.sessionId && runs.get(state.sessionId);
  const elapsed = run?.startedAt ? Math.max(0, Math.floor((Date.now() - run.startedAt) / 1000)) : 0;
  monkeyFlash = { sid: state.sessionId, state: st, until: Date.now() + 4000, elapsed };
  clearTimeout(monkeyFlashTimer);
  monkeyFlashTimer = setTimeout(() => {
    monkeyFlash = null;
    render();
  }, 4000);
}

const READ_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "NotebookRead"]);
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const BASH_TOOLS = new Set(["Bash", "BashOutput", "KillShell"]);
const WEB_TOOLS = new Set(["WebSearch", "WebFetch"]);
const SUBAGENT_TOOLS = new Set(["Task", "Agent"]);

function shortTarget(input, preferBase) {
  if (!input || typeof input !== "object") return "";
  const raw = argOf(input);
  if (!raw || raw === "{}") return "";
  let s = String(raw).replace(/\s+/g, " ").trim();
  if (preferBase && (input.file_path || input.notebook_path || s.includes("/"))) {
    const clean = s.replace(/\/+$/, "");
    s = clean.split("/").pop() || s;
  }
  return s.length > 28 ? s.slice(0, 27) + "…" : s;
}

// The turn ended but the run stays busy while a background task (Bash run_in_background, agent…)
// it started has not reported task_done yet: show that wait instead of "Done!".
const AGY_RUN_RE = /(^|[\s\/])(agy\/run\.sh|run\.sh\s+.*agy|agy\s+-p|agy\s+run)\b/;
function pendingBackgroundTask(events) {
  const ended = new Set();
  for (const e of events) if (e && e.type === "task_done" && e.toolUseId) ended.add(e.toolUseId);
  let agy = false;
  let other = false;
  for (const e of events) {
    if (!e || e.type !== "tool" || !e.id || ended.has(e.id)) continue;
    if (!e.input || e.input.run_in_background !== true) continue;
    if (AGY_RUN_RE.test(String(e.input.command || ""))) agy = true;
    else other = true;
  }
  if (agy) return { state: "subagent", label: "Waiting for agy…", chip: "agy" };
  if (other) return { state: "subagent", label: "Waiting for background task…", chip: "Background" };
  return null;
}

function monkeyState() {
  const sid = state.sessionId;
  const run = sid ? runs.get(sid) : null;

  if (sid) {
    for (const s of perms.values()) {
      if (s === sid) {
        let chip = "Permission";
        if (run?.events) {
          for (let i = run.events.length - 1; i >= 0; i--) {
            if (run.events[i].type === "permission" && run.events[i].name) {
              chip = run.events[i].name;
              break;
            }
          }
        }
        return { state: "permission", label: `${AGENT_NAME} needs your OK!`, chip };
      }
    }
  }

  if (!busy()) {
    if (monkeyFlash && monkeyFlash.sid === sid && Date.now() < monkeyFlash.until) {
      return monkeyFlash.state === "done"
        ? { state: "done", label: "Done!", chip: "Done" }
        : { state: "error", label: "Hit an error", chip: "Error" };
    }
    return { state: "idle", label: "Ready", chip: "" };
  }

  const events = run?.events || [];
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (!e || !e.type) continue;
    if (e.type.startsWith("queue") || e.type === "context" || e.type === "permission_done" || e.type === "user" || e.type === "task_done") continue;
    if (e.type === "result") {
      const waiting = e.subtype === "success" ? pendingBackgroundTask(events) : null;
      if (waiting) return waiting;
      return e.subtype === "success"
        ? { state: "done", label: "Done!", chip: "Done" }
        : { state: "error", label: "Hit an error", chip: "Error" };
    }
    if (e.type === "error") return { state: "error", label: "Hit an error", chip: "Error" };
    if (e.type === "thinking") return { state: "thinking", label: `${AGENT_NAME} is thinking…`, chip: "Thinking" };
    if (e.type === "text") return { state: "thinking", label: "Writing a reply…", chip: "Reply" };
    if (e.type === "tool_result") return { state: "thinking", label: `${AGENT_NAME} is thinking…`, chip: "Thinking" };
    if (e.type === "tool") {
      const name = e.name || "tool";
      if (READ_TOOLS.has(name)) {
        const t = shortTarget(e.input, true);
        return { state: "reading", label: t ? `${AGENT_NAME} is reading ${t}…` : `${AGENT_NAME} is reading…`, chip: name };
      }
      if (EDIT_TOOLS.has(name)) {
        const t = shortTarget(e.input, true);
        return { state: "editing", label: t ? `${AGENT_NAME} is editing ${t}…` : `${AGENT_NAME} is editing…`, chip: name };
      }
      if (BASH_TOOLS.has(name)) {
        const t = shortTarget(e.input, false);
        return { state: "bash", label: t ? `${AGENT_NAME} is running ${t}…` : `${AGENT_NAME} is running a command…`, chip: name };
      }
      if (WEB_TOOLS.has(name)) {
        const t = shortTarget(e.input, false);
        return { state: "web", label: t ? `${AGENT_NAME} is searching ${t}…` : `${AGENT_NAME} is searching the web…`, chip: name };
      }
      if (SUBAGENT_TOOLS.has(name)) {
        return { state: "subagent", label: `${AGENT_NAME} launched a helper…`, chip: name };
      }
      return { state: "thinking", label: `${AGENT_NAME} is using ${name}…`, chip: name };
    }
  }
  return { state: "thinking", label: `${AGENT_NAME} is thinking…`, chip: "Thinking" };
}

// ---------- Turn status row (inside the composer box) ----------
let turnRenderedState = null;
let turnInterval = null;

function formatElapsed(sec) {
  const s = Math.max(0, sec | 0);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function updateTurnTimer() {
  const timeEl = $("turnTime");
  if (!timeEl) return;
  const run = state.sessionId && runs.get(state.sessionId);
  if (run) {
    if (!run.startedAt) run.startedAt = Date.now();
    timeEl.textContent = formatElapsed(Math.floor((Date.now() - run.startedAt) / 1000));
  } else if (monkeyFlash && monkeyFlash.sid === state.sessionId) {
    timeEl.textContent = formatElapsed(monkeyFlash.elapsed);
  } else {
    timeEl.textContent = "00:00";
  }
}

function renderTurnStatus() {
  const el = $("turnStatus");
  if (!el) return;
  const info = monkeyState();
  if (typeof setAura === "function") setAura(info.state);
  if (info.state === "idle") {
    el.hidden = true;
    el.removeAttribute("data-state");
    if (turnInterval) { clearInterval(turnInterval); turnInterval = null; }
    return;
  }
  el.hidden = false;
  el.dataset.state = info.state;
  const mount = $("turnMonkey");
  if (mount && (turnRenderedState !== info.state || !mount.firstElementChild)) {
    mount.innerHTML = monkeyHTML(info.state, 18);
    turnRenderedState = info.state;
  }
  const labelEl = $("turnLabel");
  if (labelEl) labelEl.textContent = info.label;
  updateTurnTimer();
  if (busy()) {
    if (!turnInterval) turnInterval = setInterval(updateTurnTimer, 1000);
  } else if (turnInterval) {
    clearInterval(turnInterval);
    turnInterval = null;
  }
}
