// Reviewers ("meeting"): composer reviewer mode, @ picker rows, context chips, sending to /review.
// Classic script: shares globals with the other public/js files; load order is in index.html.
const REVIEW_ENVS = ["agy", "go", "claude"];
const review = { target: null, model: "", full: false, chips: { conversation: true, diff: true }, ctx: null };

function reviewAvailable(env) {
  if (env === "claude") return true;
  if (env === "agy") return state.backends?.agy?.available !== false;
  if (env === "go") return state.backends?.go?.available !== false && !isGoBlocked(state.cwd);
  return false;
}

function reviewModelFor(env) {
  let saved = "";
  try { saved = localStorage.getItem("reviewModel." + env) || ""; } catch {}
  if (env === "agy") {
    const list = state.backends?.agy?.models || [];
    if (saved && (!list.length || list.some((m) => m.id === saved))) return saved;
    return state.lastAcpModel.agy || defaultAcpModel("agy");
  }
  if (env === "go") {
    const list = state.backends?.go?.models || [];
    if (saved && (!list.length || list.includes(saved))) return saved;
    return state.lastAcpModel.go || defaultAcpModel("go");
  }
  return saved && MODEL_INFO[saved] ? saved : $("model").value || "opus";
}

function reviewModelLabel(env, id) {
  if (env === "agy") {
    const m = (state.backends?.agy?.models || []).find((x) => x.id === id);
    return m ? m.name : id || getAcpModelObj("agy").name;
  }
  if (env === "go") return id || GO_DEFAULT_MODEL;
  return (MODEL_INFO[id] || [id || "Opus"])[0];
}

// "Review only" (notes folder) or "Full access" (edits and commands, unasked), remembered per agent.
function savedFullAccess(env) {
  try { return localStorage.getItem("reviewAccess." + env) === "full"; } catch { return false; }
}
function setFullAccess(full) {
  review.full = full;
  try { localStorage.setItem("reviewAccess." + review.target, full ? "full" : "review"); } catch {}
  reviewPlaceholder();
  renderReviewState();
}
const reviewPlaceholder = () => { $("prompt").placeholder = review.full ? "Tell the agent what to do" : "Ask the reviewer: what to check"; };

// Picker subtitle: what the reviewer runs with.
function reviewPickerSub(env) {
  if (env === "agy") return `Antigravity · ${reviewModelLabel("agy", reviewModelFor("agy"))}`;
  if (env === "go") return `claude-go · ${reviewModelFor("go")}`;
  if (state.env === "claude") return "fresh eyes · same env, new session";
  return `Claude · ${reviewModelLabel("claude", reviewModelFor("claude"))}`;
}

function setReviewTarget(env) {
  if (!REVIEW_ENVS.includes(env) || !reviewAvailable(env)) return;
  review.target = env;
  review.model = reviewModelFor(env);
  review.full = savedFullAccess(env);
  review.ctx = null;
  review.chips = { conversation: true, diff: true };
  const p = $("prompt");
  reviewPlaceholder();
  loadReviewContext();
  if (typeof render === "function") render();
  p?.focus();
}

function clearReviewTarget() {
  if (!review.target) return;
  review.target = null;
  review.model = "";
  review.ctx = null;
  const p = $("prompt");
  if (p) p.placeholder = `Ask ${AGENT_NAME}`;
  if (typeof render === "function") render();
}

async function loadReviewContext() {
  const target = review.target;
  if (!target) return;
  const q = new URLSearchParams({ host: state.sessionId || "", reviewer: target, cwd: state.cwd || "" });
  try {
    const d = await getJson("/review/context?" + q);
    if (review.target !== target) return;
    review.ctx = d;
    renderReviewState();
  } catch { /* keep the toggle chips without counts */ }
}

// Called at the end of render() in core.js.
function renderReviewState() {
  const box = $("box");
  const t = review.target;
  box.classList.toggle("to-claude", t === "claude");
  box.classList.toggle("to-agy", t === "agy");
  box.classList.toggle("to-go", t === "go");
  const bar = $("rvBar");
  if (!bar) return;
  bar.hidden = !t;
  if (!t) return;
  const tok = $("rvToken");
  tok.className = `rv-token ${t}`;
  tok.innerHTML = `<span class="envdot ${t}"></span>@${t}`;
  const c = review.ctx;
  const chips = [`<button type="button" class="rv-chip${review.full ? " full" : ""}" data-rv-access aria-pressed="${review.full}" title="${review.full
    ? "Edits files and runs commands without asking. Rewind does not undo its changes. Click for review only."
    : "Cannot edit the project or run commands that need permission. Click for full access."}">${review.full ? "Full access" : "Review only"}</button>`];
  const conv = c ? (c.newMessages != null ? `+${c.newMessages} new messages` : `Conversation · ${c.messages} messages`) : "Conversation";
  chips.push(`<button type="button" class="rv-chip${review.chips.conversation ? "" : " off"}" data-rv-chip="conversation">${review.chips.conversation ? "✓ " : ""}${esc(conv)}</button>`);
  if (c && c.diff) {
    const d = `git diff · ${c.diff.files} files +${c.diff.add} −${c.diff.del}`;
    chips.push(`<button type="button" class="rv-chip${review.chips.diff ? "" : " off"}" data-rv-chip="diff">${review.chips.diff ? "✓ " : ""}${esc(d)}</button>`);
  }
  $("rvChips").innerHTML = chips.join("");
  const btn = $("modelBtn");
  const label = reviewModelLabel(t, review.model);
  btn.textContent = label;
  btn.dataset.short = shortModelName(label) || label;
  btn.classList.remove("is-agy", "is-go");
  if (t === "agy") btn.classList.add("is-agy");
  else if (t === "go") btn.classList.add("is-go");
  btn.title = `${ENV_LABEL[t]} reviewer · ${label}`;
}

async function sendReview(text) {
  const reviewer = review.target;
  const ask = String(text || "").trim();
  if (!reviewer || !ask) return;
  const r = await post("/review", {
    host: state.sessionId,
    reviewer,
    text: ask,
    model: review.model || undefined,
    cwd: state.cwd,
    conversation: review.chips.conversation,
    diff: review.chips.diff,
    access: review.full ? "full" : "review",
  }).catch((err) => ({ ok: false, status: 0, json: async () => ({ error: err?.message }) }));
  const j = await r.json().catch(() => null);
  if (!r.ok) {
    toastBad(j?.error || `Review failed (HTTP ${r.status || "network error"})`);
    return;
  }
  try { if (review.model) localStorage.setItem("reviewModel." + reviewer, review.model); } catch {}
  $("prompt").value = "";
  images = [];
  if (typeof renderAttach === "function") renderAttach();
  clearReviewTarget();
  render();
}

$("rvChips").addEventListener("click", (e) => {
  if (review.target && e.target.closest("[data-rv-access]")) return setFullAccess(!review.full);
  const b = e.target.closest("[data-rv-chip]");
  if (!b || !review.target) return;
  const k = b.dataset.rvChip;
  if (k in review.chips) {
    review.chips[k] = !review.chips[k];
    renderReviewState();
  }
});

$("prompt").addEventListener("keydown", (e) => {
  if (!review.target || e.isComposing) return;
  const p = $("prompt");
  if (e.key === "Backspace" && !p.value && p.selectionStart === 0 && p.selectionEnd === 0) {
    e.preventDefault();
    clearReviewTarget();
  }
});

// ---------- review cards in the thread ----------
const reviewCards = new Map(); // review id -> card state
const RV_ENV_LABEL = { claude: "Claude", agy: "agy", go: "claude-go" };

function rvToolArg(input) {
  if (!input || typeof input !== "object") return "";
  for (const k of ["command", "file_path", "path", "pattern", "url", "query", "description", "Path"]) {
    const v = input[k];
    if (typeof v === "string" && v) return v.replace(/\s+/g, " ").trim().slice(0, 120);
  }
  return "";
}

function resetReviewCards() {
  reviewCards.clear();
  whoMeeting = false;
  if (notesEnv) closeNotes();
  if (typeof renderRoom === "function") renderRoom();
}

function rvHostLabel() {
  return state.env === "go" ? "Go" : state.env === "agy" ? "agy" : "Claude";
}

// ---------- meeting look: a session that has had a reviewer reads like a meeting ----------
const MR_LETTER = { claude: "C", agy: "A", go: "G" };
const hostEnv = () => (state.env === "go" || state.env === "agy" ? state.env : "claude");
const rvTime = (ms) => (ms ? new Date(ms).toTimeString().slice(0, 5) : "");
const mrAvatar = (env, size = 20, speaking = false) =>
  `<span class="mr-av ${esc(env)}${speaking ? " speaking" : ""}" style="width:${size}px;height:${size}px">${MR_LETTER[env] || "?"}</span>`;
function sessionCards() {
  return [...reviewCards.values()].filter((c) => c.host === state.sessionId).sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
}
const inMeeting = () => !!state.sessionId && sessionCards().length > 0;
function whoHTML() {
  if (!inMeeting()) return `${monkeyHTML("idle", 24)}<span>${esc(AGENT_NAME)}</span>`;
  const env = hostEnv();
  return `${mrAvatar(env, 24)}<b>${esc(rvHostLabel())}</b><span class="mr-role">host</span>`;
}
// Participants bar: host, every reviewer env that spoke here, dashed invites for the other available envs.
function renderRoom() {
  const room = $("room");
  if (!room) return;
  const cards = sessionCards();
  room.hidden = !cards.length;
  if (!cards.length) { room.innerHTML = ""; return; }
  const host = hostEnv();
  const spoke = REVIEW_ENVS.filter((env) => cards.some((c) => c.reviewer === env));
  const chip = (env, inner, cls = "") => `<button type="button" class="mr-pp${cls}" data-env="${esc(env)}">${inner}</button>`;
  room.innerHTML = `<span class="mr-lbl">In this meeting</span>`
    + chip(host, `${mrAvatar(host)}<span class="mr-n">${esc(rvHostLabel())}</span><span class="r">host</span>`, " mr-host")
    + spoke.map((env) => {
      const mine = cards.filter((c) => c.reviewer === env);
      const n = mine.length;
      return chip(env, `${mrAvatar(env, 20, mine.some((c) => c.status === "running"))}<span class="mr-n">${esc(RV_ENV_LABEL[env] || env)}</span><span class="r">${n} turn${n === 1 ? "" : "s"}</span>`);
    }).join("")
    + REVIEW_ENVS.filter((env) => env !== host && !spoke.includes(env) && reviewAvailable(env))
      .map((env) => chip(env, `${mrAvatar(env)}<span class="mr-n">+ ${esc(RV_ENV_LABEL[env] || env)}</span>`, " mr-ghost")).join("");
}

function askToSpeak(env) {
  setReviewTarget(env);
  $("prompt").focus();
}

$("room")?.addEventListener("click", (e) => {
  const pp = e.target.closest(".mr-pp");
  if (!pp || pp.classList.contains("mr-host")) return;
  const env = pp.dataset.env;
  if (pp.classList.contains("mr-ghost")) return askToSpeak(env);
  const reopen = menuEl?._chip === pp;
  closeMenu();
  if (reopen) return;
  const label = RV_ENV_LABEL[env] || env;
  const model = reviewModelLabel(env, reviewModelFor(env));
  menuEl = document.createElement("div");
  menuEl.className = "menu";
  menuEl.innerHTML = `<div class="head">${esc(label)}${model ? " · " + esc(model) : ""} · reviewer</div>`
    + `<div class="mi" data-k="speak"><span>Ask to speak</span></div>`
    + `<div class="mi" data-k="notes"><span>Open ${esc(label)}'s notes</span></div>`;
  menuEl._chip = pp;
  menuEl._run = () => {}; // the session menu's letter shortcuts mean nothing here
  document.body.append(menuEl);
  if (matchMedia("(min-width: 761px)").matches) {
    const b = pp.getBoundingClientRect();
    menuEl.style.left = Math.min(b.left, innerWidth - menuEl.offsetWidth - 8) + "px";
    menuEl.style.top = b.bottom + 4 + "px";
  }
  menuEl.addEventListener("click", (ev) => {
    const k = ev.target.closest(".mi")?.dataset.k;
    if (!k) return;
    closeMenu();
    if (k === "speak") askToSpeak(env);
    else if (typeof openNotes === "function") openNotes(env);
  });
});

// ---------- a participant's notes (right pane, like side chat) ----------
let notesEnv = null;
function openNotes(env) {
  notesEnv = env;
  if (!$("files").hidden && typeof showFiles === "function") showFiles(false);
  if (!$("term").hidden && typeof showTerm === "function") showTerm(false);
  if (!$("sidechat").hidden) { $("sidechat").hidden = true; $("scBtn")?.classList.remove("on"); }
  $("notes").hidden = false;
  syncSide();
  renderNotes();
  loadNotesContext();
  $("nPrompt").focus();
}
function closeNotes() {
  notesEnv = null;
  $("notes").hidden = true;
  syncSide();
}
function renderNotes() {
  if (!notesEnv || $("notes").hidden) return;
  const env = notesEnv, label = RV_ENV_LABEL[env] || env;
  const mine = sessionCards().filter((c) => c.reviewer === env);
  const model = mine.at(-1)?.model ? reviewModelLabel(env, mine.at(-1).model) : reviewModelLabel(env, reviewModelFor(env));
  $("nHead").innerHTML = `${mrAvatar(env)}<b>${esc(label)}'s notes</b>`;
  $("nMeta").innerHTML = `Reviewer in this meeting${model ? " · " + esc(model) : ""} · asks from here write only .agent-tmp/reviewer/${esc(env)}/<br>${mine.length} turn${mine.length === 1 ? "" : "s"} · same ${esc(label)} session each time`;
  $("nBody").innerHTML = mine.map((c) => `<div class="mr-q"><span class="from">You · ${rvTime(c.startedAt)}</span>${esc(c.ask)}</div>`
    + `<div class="mr-a"><span class="when">${esc(label)} · ${c.status === "running" ? "speaking…" : esc(rvFoldText(c))}</span>${c.text ? md(c.text, true) : ""}</div>`).join("");
  $("nPrompt").placeholder = `Ask ${label} (follow-up, notes only)`;
  const busy = mine.some((c) => c.status === "running");
  const send = $("nSend");
  send.innerHTML = busy ? icon("square", 13) : icon("arrow-up", 15);
  send.className = `sc-send ${env}${busy ? " stop" : ""}`;
  send.title = busy ? "Stop" : "Send";
  send.setAttribute("aria-label", busy ? "Stop" : "Send");
}
async function loadNotesContext() {
  const env = notesEnv;
  $("nChip").textContent = "";
  if (!env) return;
  try {
    const d = await getJson("/review/context?" + new URLSearchParams({ host: state.sessionId || "", reviewer: env, cwd: state.cwd || "" }));
    if (notesEnv === env && d.newMessages) $("nChip").textContent = `+${d.newMessages} new messages`;
  } catch { /* no chip */ }
}
async function sendNotes() {
  const env = notesEnv, ask = $("nPrompt").value.trim();
  const running = sessionCards().filter((c) => c.reviewer === env && c.status === "running");
  if ($("nSend").classList.contains("stop") && running.length) return running.forEach(stopReviewCard);
  if (!env || !ask) return;
  const r = await post("/review", { host: state.sessionId, reviewer: env, text: ask, model: reviewModelFor(env) || undefined, cwd: state.cwd, conversation: true, diff: true })
    .catch((err) => ({ ok: false, status: 0, json: async () => ({ error: err?.message }) }));
  const j = await r.json().catch(() => null);
  if (!r.ok) return toastBad(j?.error || `Review failed (HTTP ${r.status || "network error"})`);
  $("nPrompt").value = "";
  $("nChip").textContent = "";
}
$("nClose")?.addEventListener("click", closeNotes);
$("nSend")?.addEventListener("click", sendNotes);
$("nPrompt")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !matchMedia("(pointer: coarse)").matches) { e.preventDefault(); sendNotes(); }
});

let whoMeeting = false; // what the .who labels in #wrap currently show
function paintMeeting() {
  if (inMeeting() !== whoMeeting) {
    whoMeeting = inMeeting();
    const html = whoHTML();
    for (const el of wrap.querySelectorAll(":scope > .who")) el.innerHTML = html;
  }
  renderRoom();
}

function rvDuration(c) {
  const end = c.endedAt ?? Date.now();
  return dur(Math.max(0, end - (c.startedAt || end)));
}

function rvFoldText(c) {
  const n = c.tools.length;
  const tools = n ? `${n} tool${n === 1 ? "" : "s"} · ` : "";
  return `${tools}${rvDuration(c)}`;
}

function rvHtml(c) {
  const env = c.reviewer || "agy";
  const running = c.status === "running";
  const model = c.model ? reviewModelLabel(env, c.model) : "";
  const tools = c.tools.map((t) => `<div class="tl">${esc(t.name)}${t.arg ? " " + esc(t.arg) : ""}</div>`).join("");
  const statusBit = running
    ? `<span class="t">speaking…</span><span class="g"></span><span class="dots" aria-hidden="true"><span></span><span></span><span></span></span><button type="button" class="stopb" data-rv-stop="${esc(c.id)}">Stop</button>`
    : c.status === "stopped"
      ? `<span class="rv-st">stopped</span>`
      : c.status === "error"
        ? `<span class="rv-st err">error</span>`
        : "";
  const fold = !running && c.tools.length
    ? `<button type="button" class="fold" data-rv-fold="${esc(c.id)}" aria-expanded="${c.expanded ? "true" : "false"}">${esc(rvFoldText(c))}</button>`
    : !running ? `<span class="fold">${esc(rvFoldText(c))}</span>` : "";
  const toolsBlock = !running && c.tools.length
    ? (c.expanded ? `<div class="rv-tools">${tools}</div>` : `<div class="rv-tools" hidden>${tools}</div>`)
    : running ? `<div class="rv-tools">${tools}</div>` : "";
  const text = c.text ? `<div class="text rv-text">${md(c.text, true)}</div>` : "";
  const one = c.text ? `<div class="rv-one">${esc(c.text.replace(/\s+/g, " ").trim().slice(0, 300))}</div>` : "";
  const err = c.status === "error" && c.error ? `<div class="err">✗ ${esc(c.error)}</div>` : "";
  const acts = !running
    ? `<div class="acts"><button type="button" class="b pri ${env}" data-rv-send="${esc(c.id)}">↩ Send to ${esc(rvHostLabel())}</button><button type="button" class="b" data-rv-again="${esc(c.id)}">Reply to ${esc(env)}</button><button type="button" class="b" data-rv-copy="${esc(c.id)}">Copy</button></div>`
    : "";
  const before = sessionCards().filter((x) => x !== c && x.reviewer === env && (x.startedAt || 0) < (c.startedAt || 0)).length;
  const label = esc(RV_ENV_LABEL[env] || env);
  const sys = `<div class="mr-sys">${mrAvatar(env, 14)}You asked ${label} ${before ? "again" : c.full ? "to work" : "to review"}${c.startedAt ? " · " + rvTime(c.startedAt) : ""}</div>`;
  const ask = c.ask ? `<div class="user ask">@${esc(env)} ${esc(c.ask)}</div>` : "";
  const meta = [model, running ? "" : rvTime(c.startedAt)].filter(Boolean).join(" · ");
  return sys + ask
    + `<div class="rh">${mrAvatar(env, 24, running)}<b>${label}</b>${c.full
      ? `<span class="ro full" title="Could edit files and run commands without asking">full access</span>`
      : `<span class="ro" title="Read-only, except .md/.html notes in .agent-tmp/reviewer/${esc(env)}/">reviewer · notes only</span>`}${meta ? `<span class="t">${esc(meta)}</span>` : ""}<button type="button" class="rv-open" data-rv-open="${esc(c.id)}" aria-label="Open chat with ${label}">${icon("chevron-right", 14)}<span class="lb">Open chat</span></button>${running ? "" : `<span class="g"></span>`}${statusBit}${fold}</div>`
    + `<div class="say">${toolsBlock}${text}${one}${err}${acts}</div>`;
}

function paintReviewCard(c) {
  // streamed text and tools repaint only the card; the room, labels and notes follow new cards and status changes
  const key = `${c.reviewer}|${c.status}`, changed = c.paintKey !== key;
  c.paintKey = key;
  if (!c.el) {
    if (renderTarget !== wrap) return;
    wrap.querySelector(".empty")?.remove();
    c.el = add(`<div class="rv ${esc(c.reviewer || "agy")}" data-review="${esc(c.id)}" data-status="${esc(c.status)}"></div>`);
  }
  c.el.className = `rv ${c.reviewer || "agy"}${c.collapsed ? " collapsed" : ""}`;
  c.el.dataset.status = c.status;
  c.el.innerHTML = rvHtml(c);
  if (!changed) return;
  paintMeeting();
  if (notesEnv === c.reviewer) renderNotes();
}

function loadReviewCardMeta(c) {
  const host = c.host;
  getJson(`/reviews?host=${encodeURIComponent(host)}`).then((d) => {
    const r = (d.reviews || []).find((x) => x.id === c.id);
    if (!r || reviewCards.get(c.id) !== c) return;
    c.reviewer = r.reviewer || c.reviewer;
    c.model = r.model || c.model;
    c.ask = r.ask || c.ask;
    c.full = r.full;
    if (r.startedAt) c.startedAt = r.startedAt;
    paintReviewCard(c);
    scroll();
  }).catch(() => {});
}

function ensureReviewCard(id, host) {
  let c = reviewCards.get(id);
  if (c) return c;
  c = { id, host, reviewer: "", model: "", ask: "", text: "", tools: [], status: "running", startedAt: Date.now(), endedAt: undefined, expanded: false, el: null, live: true };
  reviewCards.set(id, c);
  paintReviewCard(c);
  loadReviewCardMeta(c);
  return c;
}

function onReviewEvent(e) {
  if (!e.host || e.host !== state.sessionId) return;
  const c = ensureReviewCard(e.review, e.host);
  switch (e.type) {
    case "busy":
    case "user":
    case "thinking":
    case "tool_result":
    case "context":
    case "idle":
      break;
    case "text":
      c.text += e.text || "";
      paintReviewCard(c);
      break;
    case "tool":
      c.tools.push({ name: e.name || "tool", arg: rvToolArg(e.input) });
      paintReviewCard(c);
      break;
    case "error":
      if (c.status === "running") {
        c.status = e.message === "Interrupted." ? "stopped" : "error";
        if (c.status === "error") c.error = e.message || "Error";
        c.endedAt = Date.now();
      }
      paintReviewCard(c);
      break;
    case "result":
      if (c.status === "running") {
        const sub = e.subtype || "";
        if (e.interrupted || sub === "cancelled") c.status = "stopped";
        else if (sub === "success") c.status = "done";
        else {
          c.status = "error";
          c.error = `Turn ended: ${sub || "error"}`;
        }
        c.endedAt = Date.now();
      }
      paintReviewCard(c);
      break;
  }
  scroll();
}

// After reload (or switching to the session): stored cards come back folded, placed by placeReviewCards.
async function loadReviewCards(host, tok) {
  if (!host) return;
  let d;
  try {
    d = await getJson(`/reviews?${new URLSearchParams({ host, cwd: state.cwd || "" })}`);
  } catch { return; }
  if (state.sessionId !== host || (tok != null && tok !== state.openTok)) return;
  for (const r of d.reviews || []) {
    if (reviewCards.has(r.id)) continue;
    const c = {
      id: r.id, host: r.host || host, reviewer: r.reviewer, model: r.model || "", ask: r.ask || "",
      text: r.text || "", tools: Array.isArray(r.tools) ? r.tools.slice() : [],
      status: r.status, error: r.error, startedAt: r.startedAt, endedAt: r.endedAt,
      expanded: false, el: null, live: false,
    };
    c.at = r.at;
    c.full = r.full;
    c.collapsed = c.status !== "running";
    reviewCards.set(c.id, c);
    paintReviewCard(c);
  }
  placeReviewCards();
}

// Each stored card goes before the first prompt bubble at or after its history index (server's `at`). A spot in
// history not loaded yet keeps the card just under "Load older" until that page arrives; no later prompt: the end.
function placeReviewCards() {
  const p = state.paging, start = p?.sid === state.sessionId ? p.nextBefore ?? 0 : 0;
  const users = [...wrap.querySelectorAll(":scope > .user[data-idx]")];
  let top = wrap.querySelector(":scope > .older-bar");
  for (const c of sessionCards()) {
    if (!c.el?.isConnected || c.at == null) continue;
    if (c.at < start) {
      if (top) top.after(c.el);
      else wrap.prepend(c.el);
      top = c.el;
      continue;
    }
    const anchor = users.find((u) => +u.dataset.idx >= c.at);
    if (anchor) wrap.insertBefore(c.el, anchor);
  }
}

// The host may edit the same files: say so, but let the message through.
function warnFullAccess() {
  const c = sessionCards().find((x) => x.full && x.status === "running");
  if (c) toastBad(`${RV_ENV_LABEL[c.reviewer] || c.reviewer} is still working with full access in this folder: both may edit the same files.`);
}

function stopReviewCard(c) {
  c.status = "stopped";
  c.endedAt = Date.now();
  paintReviewCard(c);
  post("/review/stop", { id: c.id }).catch(() => {});
}

log.addEventListener("click", async (e) => {
  const stop = e.target.closest("[data-rv-stop]");
  if (stop) {
    const c = reviewCards.get(stop.dataset.rvStop);
    if (c) stopReviewCard(c);
    return;
  }
  const open = e.target.closest("[data-rv-open]");
  if (open) {
    const c = reviewCards.get(open.dataset.rvOpen);
    if (c) openNotes(c.reviewer || "agy");
    return;
  }
  const head = !e.target.closest("button") && e.target.closest(".rv .rh");
  if (head) {
    const c = reviewCards.get(head.closest(".rv").dataset.review);
    if (!c) return;
    c.collapsed = !c.collapsed;
    paintReviewCard(c);
    return;
  }
  const fold = e.target.closest("[data-rv-fold]");
  if (fold) {
    const c = reviewCards.get(fold.dataset.rvFold);
    if (!c) return;
    c.expanded = !c.expanded;
    paintReviewCard(c);
    return;
  }
  const send = e.target.closest("[data-rv-send]");
  if (send) {
    const c = reviewCards.get(send.dataset.rvSend);
    if (!c) return;
    const model = c.model ? reviewModelLabel(c.reviewer, c.model) : c.reviewer;
    const quote = String(c.text || "").trim().split("\n").map((l) => "> " + l).join("\n");
    clearReviewTarget();
    $("prompt").value = c.full
      ? `${c.reviewer} (${model}) worked in this folder and reported:\n${quote}\nCheck its changes in the git diff before you continue.`
      : `Review from ${c.reviewer} (${model}) on your work:\n${quote}\nAddress these points.`;
    $("prompt").focus();
    render();
    return;
  }
  const again = e.target.closest("[data-rv-again]");
  if (again) {
    const c = reviewCards.get(again.dataset.rvAgain);
    if (!c) return;
    $("prompt").value = "";
    setReviewTarget(c.reviewer);
    return;
  }
  const copy = e.target.closest("[data-rv-copy]");
  if (copy) {
    const c = reviewCards.get(copy.dataset.rvCopy);
    if (!c) return;
    navigator.clipboard?.writeText(c.text || "").then(() => {
      copy.textContent = "Copied";
      setTimeout(() => { if (copy.isConnected) copy.textContent = "Copy"; }, 1500);
    }).catch(() => {});
  }
});
