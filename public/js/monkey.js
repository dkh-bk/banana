// Mascot image, turn state and turn status row. Classic script: shares globals with the other public/js files; load order is in index.html.

function monkeyHTML(size = 56) {
  const px = Number(size) || 56, logo = (window.AGENT && window.AGENT.logo) || "/icons/monkey.svg";
  return `<img class="monkey" src="${esc(logo)}" width="${px}" height="${px}" alt="">`;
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
  if (info.state === "idle") {
    el.hidden = true;
    el.removeAttribute("data-state");
    if (turnInterval) { clearInterval(turnInterval); turnInterval = null; }
    return;
  }
  el.hidden = false;
  el.dataset.state = info.state;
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
