// Side chat: tabs forked from the current main session, rendered in #sidechat (next to Terminal/Files).
// Each tab has its own sid and log; its events never touch the main conversation (main stays on state.sessionId).
// Classic script: shares globals with the other public/js files; load order is in index.html.
const sc = {
  tabs: new Map(), // sid -> { sid, from, title, el, busy, ended, started, at }
  active: null,
  sids: new Set(), // every side sid this page knows, so its events never reach the main view
  closed: null, // { sid, title } of the last closed tab (reopenable until another tab of this session closes)
  orphanFrom: null,
};
let scSession = null; // main session the loaded tabs belong to
let scLoadTok = 0;
let scLoads = 0, scHeld = []; // events that arrive while the logs are loading wait until the logs are in

window.isSideChatSid = (sid) => !!sid && sc.sids.has(sid);
window.isAuxSid = (sid) => !!sid && ((typeof window.isQuickChatSid === "function" && window.isQuickChatSid(sid)) || window.isSideChatSid(sid));
window.noteSideChatSid = (sid) => { if (sid) sc.sids.add(sid); };

const sideFrom = () => state.sessionId || (sc.orphanFrom ??= crypto.randomUUID());
const sideActive = () => (sc.active ? sc.tabs.get(sc.active) : null);
const sideTime = (at) => new Date(at).toTimeString().slice(0, 5);

function withSideTarget(tab, fn) {
  const prev = renderTarget;
  renderTarget = tab.el;
  try { return fn(); } finally { renderTarget = prev; }
}

function sideRender(tab, e) {
  withSideTarget(tab, () => {
    if (e.type !== "thinking") foldThinking();
    switch (e.type) {
      case "user": addUser(e.text, e.images ?? []); break;
      case "thinking": addThinking(e.text); break;
      case "text": addText(e.text); break;
      case "tool": addTool(e.id, e.name, e.input, e.kind); break;
      case "tool_result": setToolResult(e.id, e.content, e.isError); break;
      case "permission":
        if (!tab.el.querySelector(`[data-perm="${CSS.escape(e.id)}"]`)) addPermission(e);
        break;
      case "permission_done": tab.el.querySelector(`[data-perm="${CSS.escape(e.id)}"]`)?.remove(); break;
      case "result": {
        const status = e.interrupted
          ? `<span>Interrupted</span>`
          : `<span class="${e.subtype === "success" ? "okay" : "err"}">${e.subtype === "success" ? icon("check", 14) : "✗"} ${esc(e.subtype)}</span>`;
        add(`<div class="result">${status}<span>${e.turns} turns</span><span>$${(e.cost ?? 0).toFixed(4)}</span></div>`);
        break;
      }
      case "error": add(`<div class="err">✗ ${esc(e.message)}</div>`); break;
    }
  });
}

function replaySideLog(tab, { log, seq }) {
  const wasOpening = state.opening;
  state.opening = true;
  try {
    for (const e of log ?? []) {
      if (!e || typeof e !== "object") continue;
      if (!["user", "thinking", "text", "tool", "tool_result", "permission", "permission_done", "result", "error"].includes(e.type)) continue;
      sideRender(tab, e);
    }
    flushMarkdown(true);
  } finally {
    state.opening = wasOpening;
  }
  tab.seq = seq ?? 0;
  tab.el.scrollTop = tab.el.scrollHeight;
}

function renderSideChrome() {
  const tabs = [...sc.tabs.values()];
  const working = tabs.filter((t) => t.busy).length;
  $("scBtn").classList.toggle("busy", working > 0);
  const pill = $("scPill");
  const show = !!$("sidechat").hidden && tabs.length > 0;
  pill.hidden = !show;
  if (show) pill.innerHTML = `${icon("message-square", 14)}<span>${tabs.length} side chat${tabs.length === 1 ? "" : "s"}${working ? ` · ${working} working` : ""}</span>`;
}

function renderSide() {
  const tabs = [...sc.tabs.values()];
  if (sc.active && !sc.tabs.has(sc.active)) sc.active = tabs[0]?.sid ?? sc.active;
  if (!sc.active && tabs.length) sc.active = tabs[0].sid;
  $("sTabs").innerHTML = tabs.map((t) => {
    const on = t.sid === sc.active;
    return `<span class="stab${on ? " on" : ""}" data-sid="${esc(t.sid)}" title="${esc(t.title || "New side chat")}">`
      + (t.busy ? `<span class="run"></span>` : "")
      + `<span>${esc(t.title || "New side chat")}</span>`
      + `<button type="button" class="x" data-x="1" aria-label="Close">${icon("x", 12)}</button></span>`;
  }).join("") + `<button type="button" class="pbtn sc-new" id="sNew" title="New side chat" aria-label="New side chat">${icon("plus", 16)}</button>`;
  for (const t of tabs) t.el.hidden = t.sid !== sc.active;
  const active = sideActive();
  $("sEmpty").hidden = !!active;
  if (!active) {
    $("sEmpty").innerHTML = `${icon("message-square", 26)}<span>No messages yet</span>`
      + (sc.closed ? `<button type="button" class="pill sc-reopen" data-reopen="${esc(sc.closed.sid)}">Reopen “${esc(sc.closed.title)}”</button>` : "");
  }
  $("sFork").hidden = !active;
  if (active) $("sFork").innerHTML = `${icon("git-compare", 13)}Forked from main at ${sideTime(active.at)} · not saved · same folder as main`;
  renderSideComposer();
  renderSideChrome();
}

function renderSideComposer() {
  const tab = sideActive();
  const busyTab = !!tab?.busy;
  $("sPrompt").placeholder = tab?.ended ? "This side chat ended" : busyTab ? "Ctrl+Enter to queue" : "Ask anything about this session";
  $("sPrompt").disabled = !!tab?.ended;
  const send = $("sSend");
  send.disabled = !!tab?.ended;
  send.classList.toggle("stop", busyTab);
  send.innerHTML = busyTab ? icon("square", 13) : icon("arrow-up", 15);
  send.title = busyTab ? "Stop" : "Send";
  send.setAttribute("aria-label", busyTab ? "Stop" : "Send");
}

function newSideTab(from, { sid = crypto.randomUUID(), title = "", at = Date.now(), started = false } = {}) {
  const el = document.createElement("div");
  el.className = "sc-log";
  el.hidden = true;
  $("sLogs").append(el);
  const tab = { sid, from, title, el, busy: false, ended: false, started, at, seq: 0 };
  sc.tabs.set(sid, tab);
  sc.sids.add(sid);
  sc.active = sid;
  if (state.sessionId) scSession = state.sessionId;
  renderSide();
  return tab;
}

async function sendSide(raw) {
  const text = String(raw ?? "").trim();
  if (!text || !claudeLike()) return;
  let tab = sideActive();
  if (tab?.ended) return;
  const isNew = !tab || !tab.started;
  if (!tab) tab = newSideTab(sideFrom());
  if (isNew) tab.title = text.slice(0, 40);
  tab.started = true;
  $("sPrompt").value = "";
  renderSide();
  const r = await post("/prompt", {
    sessionId: tab.sid, isNew, sideOf: tab.from, text,
    cwd: state.cwd, ...(state.backend === "go" ? { backend: "go", model: state.acpModel || undefined } : { model: $("model").value }), effort: $("effort").value, mode: $("mode").value,
  }).catch((err) => ({ ok: false, status: 0, json: async () => ({ error: err?.message }) }));
  if (!r.ok) {
    if (isNew) tab.started = false;
    if (r.status === 410) tab.ended = true;
    const j = await r.json().catch(() => null);
    withSideTarget(tab, () => add(`<div class="err">✗ ${esc(j?.error || `Send failed (HTTP ${r.status || "network error"})`)}</div>`));
    renderSide();
  }
}

async function stopSideChatTab() {
  const tab = sideActive();
  if (!tab?.busy) return;
  const sid = tab.sid;
  const j = await post("/interrupt", { sid }).then((r) => r.json(), () => null).catch(() => null);
  if (j && j.running === false) onSideEvent({ type: "idle", sid });
}

function onSideEvent(e) {
  if (scLoads) return void scHeld.push(e);
  const tab = sc.tabs.get(e.sid);
  if (!tab) return;
  if (e.seq) {
    if (e.seq <= tab.seq) return; // already in the log this tab was built from
    tab.seq = e.seq;
  }
  switch (e.type) {
    case "busy":
      tab.busy = true;
      renderSide();
      return;
    case "idle":
      tab.busy = false;
      withSideTarget(tab, () => tab.el.querySelectorAll(".tool.running").forEach((d) => setToolResult(d.dataset.id, "(no result)", true)));
      renderSide();
      return;
    case "queue": case "context": case "suggestion": return;
    case "result":
      sideRender(tab, e);
      renderSide();
      return;
    default:
      sideRender(tab, e);
  }
}

// A side chat is a fork: it never sees what main does after it opened. Say so when main ends a turn.
// shortcut: the note lives in the page only (not in the side log), so a reload drops it; store it server-side if that matters.
function noteMainIdle(from) {
  for (const tab of sc.tabs.values()) {
    if (tab.from !== from || !tab.started || tab.ended) continue;
    withSideTarget(tab, () => add(`<div class="sc-mainnote">Main finished a turn at ${sideTime(Date.now())}. This side chat only knows main up to when it was opened.</div>`));
  }
}

async function closeSideTab(sid) {
  const tab = sc.tabs.get(sid);
  if (!tab) return;
  sc.tabs.delete(sid);
  tab.el.remove();
  if (sc.active === sid) sc.active = [...sc.tabs.keys()].pop() ?? null;
  if (tab.started) {
    sc.closed = { sid, title: tab.title || "Side chat" };
    await post("/side-chat/close", { sid }).catch(() => {});
  }
  renderSide();
}

function clearSideTabs() {
  for (const t of sc.tabs.values()) t.el.remove();
  sc.tabs.clear();
  sc.active = null;
  sc.closed = null;
  renderSide();
}

async function getSideChats(from) {
  scLoads++;
  try { return await getJson(`/side-chats?from=${encodeURIComponent(from)}`).catch(() => null); }
  finally { setTimeout(releaseSideEvents); } // after the caller has rebuilt its tabs
}
function releaseSideEvents() {
  if (--scLoads) return;
  for (const e of scHeld.splice(0)) onSideEvent(e);
}

async function loadSideChats() {
  const from = sideFrom();
  const tok = ++scLoadTok;
  const list = await getSideChats(from);
  if (!list || tok !== scLoadTok) return;
  if ((state.sessionId || null) !== scSession) return;
  const open = list.filter((d) => !d.closed);
  const openSids = new Set(open.map((d) => d.sid));
  for (const [sid, tab] of [...sc.tabs]) {
    if (tab.started && !openSids.has(sid)) {
      sc.tabs.delete(sid);
      tab.el.remove();
      if (sc.active === sid) sc.active = null;
    }
  }
  for (const d of open) {
    let tab = sc.tabs.get(d.sid);
    if (!tab) {
      tab = newSideTab(d.from, { sid: d.sid, title: d.title, started: true });
      tab.busy = !!d.busy;
      tab.ended = !!d.ended;
      replaySideLog(tab, d);
    } else {
      tab.from = d.from;
      tab.title = d.title || tab.title;
      tab.busy = !!d.busy;
      tab.ended = !!d.ended;
      tab.started = true;
      if (d.seq !== tab.seq) { // events were missed while disconnected
        tab.el.innerHTML = "";
        replaySideLog(tab, d);
      }
    }
  }
  if (sc.active && !sc.tabs.has(sc.active)) sc.active = [...sc.tabs.keys()].pop() ?? null;
  if (!sc.active && sc.tabs.size) sc.active = [...sc.tabs.keys()][0];
  const closed = list.filter((d) => d.closed);
  const last = closed[closed.length - 1];
  sc.closed = last ? { sid: last.sid, title: last.title } : null;
  renderSide();
}

function onMainSession(sid) {
  if (sid === scSession) return;
  scSession = sid;
  scLoadTok++;
  clearSideTabs();
  if (sid && !isAcpSid(sid)) loadSideChats();
}

async function reopenSideChat() {
  const c = sc.closed;
  if (!c) return;
  const r = await post("/side-chat/reopen", { sid: c.sid }).catch(() => null);
  if (!r || !r.ok) { sc.closed = null; renderSide(); return; }
  const list = (await getSideChats(sideFrom())) ?? [];
  const d = list.find((x) => x.sid === c.sid);
  if (!d) { sc.closed = null; renderSide(); return; }
  sc.closed = null;
  const tab = newSideTab(d.from, { sid: d.sid, title: d.title, started: true });
  tab.busy = !!d.busy;
  tab.ended = !!d.ended;
  replaySideLog(tab, d);
  renderSide();
}

function showSidePane(on) {
  if (on) {
    if (!$("files").hidden && typeof showFiles === "function") showFiles(false);
    if (!$("term").hidden && typeof showTerm === "function") showTerm(false);
    if ($("notes") && !$("notes").hidden) $("notes").hidden = true;
  }
  $("sidechat").hidden = !on;
  $("scBtn").classList.toggle("on", on);
  syncSide();
  if (on) { renderSide(); $("sPrompt").focus(); }
  else renderSideChrome();
}

function openSideChat(question) {
  if (!claudeLike()) return;
  showSidePane(true);
  if (question && question.trim()) sendSide(question);
  else $("sPrompt").focus();
}

function toggleSideChat() {
  if (!claudeLike()) return;
  showSidePane($("sidechat").hidden);
}

$("scBtn").addEventListener("click", toggleSideChat);
$("scPill").addEventListener("click", () => showSidePane(true));
$("sMin").addEventListener("click", () => showSidePane(false));
$("sMax").addEventListener("click", () => document.body.classList.toggle("fmax"));
$("sTabs").addEventListener("click", (e) => {
  const tabEl = e.target.closest(".stab");
  if (tabEl && e.target.closest("[data-x]")) return closeSideTab(tabEl.dataset.sid);
  if (e.target.closest("#sNew")) { newSideTab(sideFrom()); $("sPrompt").focus(); return; }
  if (tabEl) { sc.active = tabEl.dataset.sid; renderSide(); $("sPrompt").focus(); }
});
$("sEmpty").addEventListener("click", (e) => {
  if (e.target.closest("[data-reopen]")) reopenSideChat();
});
$("sSend").addEventListener("click", () => {
  if (sideActive()?.busy) stopSideChatTab();
  else sendSide($("sPrompt").value);
});
$("sPrompt").addEventListener("keydown", (e) => {
  if (enterSends(e) && !e.isComposing) {
    e.preventDefault();
    const tab = sideActive();
    if (tab?.busy && !(e.ctrlKey || e.metaKey)) return;
    sendSide($("sPrompt").value);
  }
});
addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || (e.key !== ";" && e.code !== "Semicolon")) return;
  if (e.target?.closest?.("#qcDock")) return;
  e.preventDefault();
  toggleSideChat();
});
$("prompt").addEventListener("input", () => $("box").classList.toggle("btw", claudeLike() && /^\/btw(\s|$)/.test($("prompt").value)));

Plugins.on("session", ({ sid }) => onMainSession(sid || null));
Plugins.on("event", (e) => {
  if (e.type !== "synced") return;
  if ((state.sessionId || null) !== scSession) {
    scSession = state.sessionId || null;
    scLoadTok++;
    clearSideTabs();
  }
  if (scSession && !isAcpSid(scSession)) loadSideChats();
});
