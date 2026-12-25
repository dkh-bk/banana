// Quick Chat (agent assistant): floating temporary chat in an empty folder with minimal UI.
// Classic script: shares globals with core.js, icons.js, monkey.js, plugins.js, sidebar.js, composer.js.
(() => {
  const dock = $("qcDock");
  if (!dock) return;

  const pop = $("qcPop");
  const backdrop = $("qcBackdrop");
  const fab = $("qcFab");
  const fabMk = $("qcFabMk");
  const dot = $("qcDot");
  const ava = $("qcAva");
  const sub = $("qcSub");
  const envBar = $("qcEnvBar");
  const body = $("qcBody");
  const msgsEl = $("qcMsgs");
  const permsEl = $("qcPerms");
  const statusEl = $("qcStatus");
  const statusTxt = $("qcStatusTxt");
  const input = $("qcInput");
  const sendBtn = $("qcSend");
  const confirmEl = $("qcConfirm");
  const confirmTitle = $("qcConfirmTitle");
  const confirmTxt = $("qcConfirmTxt");
  const keepOpenBtn = $("qcKeepOpen");
  const cancelCloseBtn = $("qcCancelClose");
  const confirmDelBtn = $("qcConfirmDel");

  const SEND_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
  const STOP_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>';
  const ENV_SHORT = { claude: "Claude", agy: "agy", go: "Go" };

  const qc = {
    open: false,
    started: false,
    envPicked: false,
    env: "claude",
    lockedModelId: "",
    lockedModelLabel: "",
    sid: null,
    clientId: null,
    msgs: [], // { role: "user" | "asst" | "err", text: string, el?: HTMLElement }
    turnAsst: null,
    perms: [], // { id, name, input }
    busy: false,
    toolActive: false,
    statusLabel: "",
    unread: false,
    confirmMode: null, // null | "close" | "new"
    deleting: false,
    restoring: false, // rebuilding the messages from the server: live events are read from runs instead
    partial: false, // the server could not give the messages before the running turn
  };

  let streamRaf = 0;
  let restoreTok = 0;

  // The session outlives the page: remember it, so a reload brings the chat back instead of orphaning it.
  const QC_KEY = "qcSession";
  function saveSession() {
    try { localStorage.setItem(QC_KEY, JSON.stringify({ sid: qc.sid, env: qc.env, model: qc.lockedModelId, label: qc.lockedModelLabel })); } catch {}
  }
  function loadSaved() {
    try {
      const s = JSON.parse(localStorage.getItem(QC_KEY) || "null");
      if (!s?.sid || !ENV_SHORT[s.env]) return;
      Object.assign(qc, { sid: s.sid, env: s.env, lockedModelId: s.model || "", lockedModelLabel: s.label || "", started: true, restoring: true });
    } catch {}
  }

  // Transcript messages as the events a live turn sends (text only: tools are not shown here).
  function claudeEvents(items) {
    return items.flatMap((m) => {
      if (m.is_meta || m.isCompactSummary || m.parent_tool_use_id) return [];
      const c = m.message?.content;
      const text = (typeof c === "string" ? c : (Array.isArray(c) ? c : []).filter((b) => b?.type === "text").map((b) => b.text).join("\n\n")).replace(MODEL_ONLY, "").trim();
      return text ? [{ type: m.type === "user" ? "user" : "text", text }] : [];
    });
  }

  async function restore() {
    const sid = qc.sid, tok = ++restoreTok, run = runs.get(sid), acp = isAcpSid(sid);
    qc.restoring = true;
    let events = null, gone = false;
    try {
      const cwd = await ensureQuickCwd();
      const r = await checkAuth(await fetch(`/sessions/${encodeURIComponent(sid)}?limit=200&cwd=${encodeURIComponent(cwd)}${!acp && run?.before != null ? `&before=${run.before}` : ""}`));
      if (r.ok) {
        const d = await r.json();
        events = acp ? d.events : claudeEvents(d.items);
        gone = !run && !d.total;
      } else gone = r.status === 404;
    } catch { /* offline: keep what is on screen */ }
    if (tok !== restoreTok || sid !== qc.sid) return;
    if (runs.get(sid) !== run) return restore(); // a turn started or ended meanwhile
    qc.restoring = false;
    if (gone && !run) { resetConversation(); renderAll(); return; }
    qc.busy = !!run;
    qc.partial = !!run && !events;
    qc.toolActive = false;
    qc.statusLabel = run ? "Thinking…" : "";
    qc.perms = [];
    if (events || run) {
      if (streamRaf) { cancelAnimationFrame(streamRaf); streamRaf = 0; }
      qc.msgs = [];
      qc.turnAsst = null;
      for (const e of [...(events ?? []), ...(run?.events ?? [])]) {
        if (e.type === "user") { qc.msgs.push({ role: "user", text: e.text }); qc.turnAsst = null; }
        else if (e.type === "text" && qc.turnAsst) qc.turnAsst.text += e.text;
        else if (e.type === "text") qc.msgs.push((qc.turnAsst = { role: "asst", text: e.text }));
        else if (e.type === "error") qc.msgs.push({ role: "err", text: e.message || "Turn failed." });
        else if (e.type === "permission") qc.perms.push({ id: e.id, name: e.name, input: e.input });
        else if (e.type === "permission_done") qc.perms = qc.perms.filter((p) => p.id !== e.id);
      }
      if (!run) qc.turnAsst = null;
      msgsEl.innerHTML = "";
      qc.msgs.forEach(appendMsgDom);
    }
    renderAll();
    scrollBody(true);
  }

  window.isQuickChatSid = (id) => !!id && (id === qc.sid || id === qc.clientId);

  function isEnvAvailable(k) {
    if (k === "claude") return true;
    return state.backends?.[k]?.available !== false;
  }

  function syncDefaultEnv() {
    if (qc.started || qc.envPicked) return;
    const target = state.env === "agy" || state.env === "go" ? state.env : "claude";
    qc.env = isEnvAvailable(target) ? target : "claude";
  }

  function resolveEnvModel(env) {
    if (env === "claude") {
      const id = $("model")?.value || "opus";
      const label = (typeof MODEL_INFO === "object" && MODEL_INFO[id]?.[0]) || id;
      return { id, label };
    }
    const id = state.lastAcpModel?.[env] || defaultAcpModel(env) || "";
    const obj = getAcpModelObj(env, id);
    let label = obj?.name || "Antigravity";
    label = label.replace(/^Gemini\s+\d+\s+/i, "").replace(/^OpenCode\//i, "");
    return { id: obj?.id || id, label };
  }

  function resolveEnvMode(env) {
    if (env === "claude") return "auto";
    const modes = state.backends?.[env]?.modes || [];
    if (!modes.length) return "auto";
    if (modes.some((m) => m.id === "auto")) return "auto";
    return modes[0].id || "auto";
  }

  function quickToolStatus(name, kind) {
    const n = String(name || "").toLowerCase();
    const k = String(kind || "").toLowerCase();
    if (k === "execute" || /bash|command|terminal|exec/.test(n)) return "Running command…";
    if (k === "read" || /read|grep|glob|list|view/.test(n)) return "Reading…";
    if (k === "edit" || /edit|write|patch/.test(n)) return "Writing…";
    if (k === "fetch" || k === "search" || /web|search|fetch/.test(n)) return "Searching…";
    return "Working…";
  }

  function monkeyState() {
    if (qc.perms.length) return "permission";
    if (qc.busy) return qc.toolActive ? "bash" : "thinking";
    if (qc.msgs.some((m) => m.role === "err") && qc.msgs[qc.msgs.length - 1]?.role === "err") return "error";
    if (qc.msgs.some((m) => m.role === "asst")) return "done";
    return "idle";
  }

  const scrollBody = (force) => scrollEnd(body, force);

  function renderEnvBar() {
    syncDefaultEnv();
    if (!qc.started) {
      const m = resolveEnvModel(qc.env);
      envBar.innerHTML =
        `<div class="qc-seg" role="tablist" aria-label="Quick Chat environment">` +
        ["claude", "agy", "go"].map((k) => {
          const avail = isEnvAvailable(k);
          const on = qc.env === k;
          return `<button type="button" role="tab" aria-selected="${on}" class="${on ? `on is-${k}` : ""}" data-qc-env="${k}"${avail ? "" : ' disabled title="Backend unavailable"'}>${envSvg(k, 12)}${ENV_SHORT[k]}</button>`;
        }).join("") +
        `</div><span class="qc-model-pill" title="${esc(m.label)}">${esc(m.label)}</span>`;
    } else {
      envBar.innerHTML =
        `<div class="qc-locked-env">` +
          `<span class="qc-env-tag is-${esc(qc.env)}">${envSvg(qc.env, 12)}${esc(ENV_SHORT[qc.env])}</span>` +
          `<span title="${esc(qc.lockedModelLabel)}">${esc(qc.lockedModelLabel)}</span>` +
        `</div>` +
        `<button type="button" class="qc-new-btn" id="qcNewBtn" title="Delete and start a new quick chat">` +
          `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>New` +
        `</button>`;
    }
  }

  function renderEmptyOrMessages() {
    const emptyEl = body.querySelector(".qc-empty");
    if (!qc.started && !qc.msgs.length) {
      msgsEl.innerHTML = "";
      if (!emptyEl) {
        body.insertAdjacentHTML("afterbegin",
          `<div class="qc-empty">` +
            `${typeof monkeyHTML === "function" ? monkeyHTML("idle", 54) : ""}` +
            `<b>Ask anything quickly</b>` +
            `<p>Runs in an empty folder with auto mode. Session is deleted when you close this chat.</p>` +
            `<div class="qc-chips">` +
              `<button type="button" class="qc-chip" data-qc-q="Check current RAM and disk usage">Check RAM &amp; disk</button>` +
              `<button type="button" class="qc-chip" data-qc-q="Show top 5 processes by memory usage">Top memory processes</button>` +
              `<button type="button" class="qc-chip" data-qc-q="Summarize the text I paste next into 3 short bullets">Summarize text</button>` +
            `</div>` +
          `</div>`
        );
      }
      return;
    }
    emptyEl?.remove();
  }

  function appendMsgDom(msg) {
    body.querySelector(".qc-empty")?.remove();
    const div = document.createElement("div");
    div.className = `qc-msg ${msg.role}`;
    if (msg.role === "asst") {
      div.innerHTML = md(msg.text, true);
    } else {
      div.textContent = msg.text;
    }
    msg.el = div;
    msgsEl.append(div);
    scrollBody(msg.role === "user");
  }

  function scheduleAsstRender() {
    if (streamRaf) return;
    streamRaf = requestAnimationFrame(() => {
      streamRaf = 0;
      const target = qc.turnAsst;
      if (target?.el) {
        target.el.innerHTML = md(target.text, true);
        scrollBody();
      }
    });
  }

  function formatPermPreview(name, inp) {
    if (!inp || typeof inp !== "object") return esc(String(name || "Action"));
    if (typeof inp.command === "string" && inp.command) return esc(trunc(inp.command, 600));
    if (typeof inp.CommandLine === "string" && inp.CommandLine) return esc(trunc(inp.CommandLine, 600));
    const fp = typeof filePathOf === "function" ? filePathOf(inp) : (inp.file_path || inp.path || inp.Path || "");
    if (fp) return esc(tilde(String(fp)));
    return esc(trunc(JSON.stringify(inp, null, 2), 600));
  }

  function renderPerms() {
    if (!qc.perms.length) {
      permsEl.innerHTML = "";
      return;
    }
    permsEl.innerHTML = qc.perms.map((p) =>
      `<div class="qc-perm" data-qc-perm="${esc(p.id)}">` +
        `<div class="qc-perm-head">${icon("alert-triangle", 15)}<span>Allow ${esc(p.name || "action")}?</span></div>` +
        `<div class="qc-perm-cmd">${formatPermPreview(p.name, p.input)}</div>` +
        `<div class="qc-perm-act">` +
          `<button type="button" class="qc-btn" data-qc-ans="n">Deny</button>` +
          `<button type="button" class="qc-btn pri" data-qc-ans="y">Allow</button>` +
        `</div>` +
      `</div>`
    ).join("");
    scrollBody();
  }

  function renderChrome() {
    const isMobile = matchMedia("(max-width: 760px)").matches;
    pop.hidden = !qc.open;
    dock.classList.toggle("is-open", qc.open);
    backdrop.hidden = !(qc.open && isMobile);

    const mk = monkeyState();
    if (typeof monkeyHTML === "function") {
      fabMk.innerHTML = monkeyHTML(mk, 54);
      ava.innerHTML = monkeyHTML(mk, 30);
    }

    const hasPerm = qc.perms.length > 0;
    fab.classList.toggle("is-busy", qc.busy && !qc.open && !hasPerm);
    fab.classList.toggle("is-perm", hasPerm && !qc.open);
    dot.hidden = !((qc.unread || hasPerm) && !qc.open);

    if (hasPerm) sub.textContent = "Waiting for approval";
    else if (qc.busy) sub.textContent = qc.statusLabel || "Running…";
    else if (qc.started) {
      const n = qc.msgs.filter((m) => m.role === "user" || m.role === "asst").length;
      sub.textContent = `${n} ${n === 1 ? "message" : "messages"}`;
    } else {
      sub.textContent = "Temporary · empty folder";
    }

    statusEl.hidden = !(qc.busy && !hasPerm);
    statusTxt.textContent = qc.statusLabel || "Thinking…";

    if (qc.busy) {
      sendBtn.classList.add("stop");
      sendBtn.innerHTML = STOP_SVG;
      sendBtn.disabled = false;
      sendBtn.title = "Stop";
      sendBtn.setAttribute("aria-label", "Stop");
    } else {
      sendBtn.classList.remove("stop");
      sendBtn.innerHTML = SEND_SVG;
      sendBtn.disabled = hasPerm || qc.deleting;
      sendBtn.title = "Send";
      sendBtn.setAttribute("aria-label", "Send");
    }
    input.disabled = qc.deleting;

    if (qc.confirmMode) {
      confirmEl.hidden = false;
      const label = ENV_SHORT[qc.env] || qc.env;
      if (qc.confirmMode === "new") {
        confirmTitle.textContent = "Start a new quick chat?";
        confirmTxt.innerHTML = `Delete this temporary <b>${esc(label)}</b> session and start fresh?`;
        confirmDelBtn.textContent = qc.deleting ? "Deleting…" : "Delete & start new";
        keepOpenBtn.hidden = true;
      } else {
        confirmTitle.textContent = "Close & delete quick chat?";
        confirmTxt.innerHTML = `This temporary <b>${esc(label)}</b> session will be permanently deleted.`;
        confirmDelBtn.textContent = qc.deleting ? "Deleting…" : "Delete & close";
        keepOpenBtn.hidden = !qc.sid || qc.busy || qc.deleting;
      }
      confirmDelBtn.disabled = qc.deleting;
      cancelCloseBtn.disabled = qc.deleting;
    } else {
      confirmEl.hidden = true;
    }
  }

  function renderAll() {
    renderEnvBar();
    renderEmptyOrMessages();
    renderPerms();
    renderChrome();
  }

  function resetConversation() {
    if (streamRaf) { cancelAnimationFrame(streamRaf); streamRaf = 0; }
    qc.started = false;
    qc.envPicked = false;
    qc.lockedModelId = "";
    qc.lockedModelLabel = "";
    qc.sid = null;
    qc.clientId = null;
    qc.msgs = [];
    qc.turnAsst = null;
    qc.perms = [];
    qc.busy = false;
    qc.toolActive = false;
    qc.statusLabel = "";
    qc.unread = false;
    qc.confirmMode = null;
    qc.deleting = false;
    qc.restoring = false;
    qc.partial = false;
    try { localStorage.removeItem(QC_KEY); } catch {}
    msgsEl.innerHTML = "";
    permsEl.innerHTML = "";
  }

  async function ensureQuickCwd() {
    if (state.quickChatCwd) return state.quickChatCwd;
    const d = await getJson("/sessions");
    if (d.quickChatCwd) state.quickChatCwd = d.quickChatCwd;
    return state.quickChatCwd || state.cwd || state.home;
  }

  async function sendQuickPrompt(rawText) {
    const text = String(rawText || "").trim();
    if (!text || qc.busy || qc.deleting || qc.restoring) return;

    syncDefaultEnv();
    let cwd;
    try {
      cwd = await ensureQuickCwd();
    } catch (err) {
      const m = { role: "err", text: err?.message || "Failed to prepare quick chat folder." };
      qc.msgs.push(m);
      appendMsgDom(m);
      renderChrome();
      return;
    }

    const isNew = !qc.started;
    if (isNew) {
      const m = resolveEnvModel(qc.env);
      qc.started = true;
      qc.lockedModelId = m.id;
      qc.lockedModelLabel = m.label;
    }

    input.value = "";
    const userMsg = { role: "user", text };
    qc.msgs.push(userMsg);
    appendMsgDom(userMsg);

    const reqSid = qc.sid || crypto.randomUUID();
    const isGo = qc.env === "go";
    const isAcp = qc.env === "agy";
    if (!isAcp && !qc.sid) qc.sid = reqSid;
    if (isAcp && !qc.sid) qc.clientId = reqSid;

    qc.busy = true;
    qc.toolActive = false;
    qc.statusLabel = "Thinking…";
    qc.turnAsst = null;
    renderEnvBar();
    renderChrome();

    const mode = resolveEnvMode(qc.env);
    const payload = isAcp
      ? (isNew
          ? { backend: qc.env, isNew: true, sessionId: reqSid, text, images: [], cwd, model: qc.lockedModelId || undefined, mode }
          : { sessionId: qc.sid, text, images: [], cwd, model: qc.lockedModelId || undefined, mode })
      : isGo
        ? { backend: "go", isNew, sessionId: qc.sid, text, images: [], cwd, model: qc.lockedModelId || undefined, effort: state.lastEffort?.go || "low", mode }
        : { text, images: [], sessionId: qc.sid, isNew, cwd, model: qc.lockedModelId || "opus", effort: $("effort")?.value || "medium", mode };

    const r = await post("/prompt", payload).catch((err) => ({ ok: false, status: 0, json: async () => ({ error: err?.message }) }));
    if (!r.ok) {
      qc.busy = false;
      qc.toolActive = false;
      qc.statusLabel = "";
      if (isNew) {
        qc.started = false;
        qc.sid = null;
        qc.clientId = null;
      }
      const j = await r.json().catch(() => null);
      const errMsg = { role: "err", text: j?.error || `Send failed (HTTP ${r.status || "network error"})` };
      qc.msgs.push(errMsg);
      appendMsgDom(errMsg);
      renderEnvBar();
      renderChrome();
      return;
    }

    if (isAcp && isNew) {
      const j = await r.json().catch(() => null);
      if (j?.sessionId) {
        qc.sid = j.sessionId;
        qc.clientId = null;
      }
    }
    if (qc.sid) saveSession();
  }

  async function stopQuickRun() {
    const sid = qc.sid || qc.clientId;
    if (!sid) return;
    const j = await post("/interrupt", { sid }).then((r) => r.json(), () => null).catch(() => null);
    if (j && j.running === false) {
      qc.busy = false;
      qc.toolActive = false;
      qc.statusLabel = "";
      qc.perms = [];
      renderPerms();
      renderChrome();
    }
  }

  async function deleteActiveQuickSession() {
    const sid = qc.sid;
    if (!sid) return;
    if (qc.busy) {
      await post("/interrupt", { sid }).catch(() => {});
      for (let i = 0; i < 20 && qc.busy; i++) {
        await new Promise((res) => setTimeout(res, 100));
      }
    }
    for (let attempt = 0; attempt < 15; attempt++) {
      const r = await post(`/sessions/${encodeURIComponent(sid)}/delete`, {}).catch(() => null);
      if (!r || r.status !== 409) break;
      await new Promise((res) => setTimeout(res, 120));
    }
    runs.delete(sid);
  }

  async function confirmDeleteAndFinish() {
    if (qc.deleting) return;
    const mode = qc.confirmMode;
    qc.deleting = true;
    renderChrome();
    try {
      await deleteActiveQuickSession();
    } finally {
      resetConversation();
      if (mode === "close") {
        qc.open = false;
      } else {
        qc.open = true;
      }
      renderAll();
      if (qc.open) input.focus();
    }
  }

  async function promoteToMainView() {
    const sid = qc.sid;
    if (!sid || qc.busy || qc.deleting) return;
    const cwd = await ensureQuickCwd();
    await post("/quick-chat/keep", { sid }).catch(() => {});
    resetConversation();
    qc.open = false;
    renderAll();
    await loadSessions();
    await openSession(sid, cwd, null);
  }

  function toggleOpen(force) {
    const next = typeof force === "boolean" ? force : !qc.open;
    qc.open = next;
    if (qc.open) {
      qc.unread = false;
      renderAll();
      input.focus();
      scrollBody(true);
    } else {
      qc.confirmMode = null;
      renderChrome();
    }
  }

  function requestClose() {
    if (!qc.started && !qc.sid && !qc.msgs.length) {
      resetConversation();
      qc.open = false;
      renderAll();
      return;
    }
    qc.confirmMode = "close";
    renderChrome();
  }

  // Subscribe to shared SSE stream via Plugins bus
  Plugins.on("event", (e) => {
    if (e.type === "busy" && e.clientId && qc.clientId && e.clientId === qc.clientId && e.sid) {
      qc.sid = e.sid;
      qc.clientId = null;
    }
    // On (re)connect the server replays the running turns between hello and synced.
    if (e.type === "hello") qc.restoring = !!qc.sid;
    if (e.type === "synced" && qc.sid) restore();
    const sid = e.sid;
    if (qc.restoring && sid) return;
    if (!window.isQuickChatSid(sid)) {
      if (!qc.started && !qc.envPicked && qc.open && e.type === "synced") renderEnvBar();
      return;
    }

    switch (e.type) {
      case "busy":
        qc.busy = true;
        if (!qc.statusLabel) qc.statusLabel = "Thinking…";
        renderChrome();
        break;
      case "thinking":
        qc.busy = true;
        qc.toolActive = false;
        qc.statusLabel = "Thinking…";
        renderChrome();
        break;
      case "tool":
        qc.busy = true;
        qc.toolActive = true;
        qc.statusLabel = quickToolStatus(e.name, e.kind);
        renderChrome();
        break;
      case "tool_result":
        if (qc.busy) {
          qc.toolActive = false;
          qc.statusLabel = "Thinking…";
          renderChrome();
        }
        break;
      case "text": {
        const chunk = typeof e.text === "string" ? e.text : "";
        if (!chunk) break;
        if (!qc.turnAsst) {
          const msg = { role: "asst", text: chunk };
          qc.msgs.push(msg);
          qc.turnAsst = msg;
          appendMsgDom(msg);
        } else {
          qc.turnAsst.text += chunk;
          scheduleAsstRender();
        }
        break;
      }
      case "permission":
        if (!qc.perms.some((p) => p.id === e.id)) {
          qc.perms.push({ id: e.id, name: e.name, input: e.input });
          renderPerms();
          renderChrome();
        }
        break;
      case "permission_done":
        qc.perms = qc.perms.filter((p) => p.id !== e.id);
        renderPerms();
        renderChrome();
        break;
      case "error": {
        const errMsg = { role: "err", text: e.message || "Turn failed." };
        qc.msgs.push(errMsg);
        appendMsgDom(errMsg);
        if (!qc.open) qc.unread = true;
        renderChrome();
        break;
      }
      case "result":
        if (qc.turnAsst?.el) {
          qc.turnAsst.el.innerHTML = md(qc.turnAsst.text, true);
        }
        qc.turnAsst = null;
        if (!qc.open) qc.unread = true;
        renderChrome();
        break;
      case "idle":
        if (qc.turnAsst?.el) {
          qc.turnAsst.el.innerHTML = md(qc.turnAsst.text, true);
        }
        qc.turnAsst = null;
        qc.busy = false;
        qc.toolActive = false;
        qc.statusLabel = "";
        qc.perms = [];
        if (!qc.open && qc.msgs.some((m) => m.role === "asst" || m.role === "err")) qc.unread = true;
        if (qc.partial) setTimeout(restore); // once events.js has dropped the run
        renderPerms();
        renderChrome();
        break;
    }
  });

  // Sync default env badge when user changes main env before Quick Chat has started
  $("envSwitch")?.addEventListener("click", () => {
    if (!qc.started && !qc.envPicked && qc.open) setTimeout(renderEnvBar, 0);
  });
  $("modelPop")?.addEventListener("click", () => {
    if (!qc.started && qc.open) setTimeout(renderEnvBar, 0);
  });

  fab.addEventListener("click", (e) => {
    if (fabDragged) { fabDragged = false; e.stopImmediatePropagation(); return; }
    toggleOpen();
  });
  backdrop.addEventListener("click", () => toggleOpen(false));
  $("qcMin").addEventListener("click", () => toggleOpen(false));
  $("qcClose").addEventListener("click", requestClose);
  cancelCloseBtn.addEventListener("click", () => { qc.confirmMode = null; renderChrome(); });
  confirmDelBtn.addEventListener("click", confirmDeleteAndFinish);
  keepOpenBtn.addEventListener("click", promoteToMainView);

  envBar.addEventListener("click", (e) => {
    const pick = e.target.closest("[data-qc-env]");
    if (pick && !pick.disabled && !qc.started) {
      qc.env = pick.dataset.qcEnv;
      qc.envPicked = true;
      renderEnvBar();
      return;
    }
    if (e.target.closest("#qcNewBtn") && !qc.deleting) {
      qc.confirmMode = "new";
      renderChrome();
    }
  });

  body.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-qc-q]");
    if (chip) {
      sendQuickPrompt(chip.dataset.qcQ);
      return;
    }
    const ansBtn = e.target.closest("[data-qc-ans]");
    if (ansBtn) {
      const card = ansBtn.closest("[data-qc-perm]");
      const id = card?.dataset.qcPerm;
      const ans = ansBtn.dataset.qcAns;
      if (id && ans) {
        qc.perms = qc.perms.filter((p) => p.id !== id);
        renderPerms();
        renderChrome();
        post("/permission", { id, answer: ans });
      }
    }
  });

  sendBtn.addEventListener("click", () => {
    if (qc.busy) stopQuickRun();
    else sendQuickPrompt(input.value);
  });

  input.addEventListener("keydown", (e) => {
    if (enterSends(e) && !e.isComposing) {
      e.preventDefault();
      if (!qc.busy) sendQuickPrompt(input.value);
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === "KeyM") {
      e.preventDefault();
      toggleOpen();
      return;
    }
    if (e.key === "Escape" && qc.open) {
      if (qc.confirmMode && !qc.deleting) {
        e.preventDefault();
        e.stopPropagation();
        qc.confirmMode = null;
        renderChrome();
        return;
      }
      if (e.target?.closest?.("#qcDock")) {
        e.preventDefault();
        e.stopPropagation();
        if (qc.busy) stopQuickRun();
        else toggleOpen(false);
      }
    }
  });

  // Drag-to-resize on desktop (left edge, top edge, top-left corner); double-click resets.
  const QC_SIZE_KEY = "qcSize";
  function clampSize(w, h) {
    const maxW = Math.max(340, Math.min(880, innerWidth - 36));
    const maxH = Math.max(360, innerHeight - 120);
    return {
      w: Math.round(Math.max(340, Math.min(maxW, w))),
      h: Math.round(Math.max(360, Math.min(maxH, h))),
    };
  }
  function applySavedSize() {
    if (matchMedia("(max-width: 760px)").matches) return;
    try {
      const raw = JSON.parse(localStorage.getItem(QC_SIZE_KEY) || "null");
      if (raw && typeof raw.w === "number" && typeof raw.h === "number") {
        const { w, h } = clampSize(raw.w, raw.h);
        pop.style.width = w + "px";
        pop.style.height = h + "px";
      }
    } catch {}
  }
  function resetSize() {
    pop.style.width = "";
    pop.style.height = "";
    try { localStorage.removeItem(QC_SIZE_KEY); } catch {}
  }
  pop.querySelectorAll("[data-qc-rz]").forEach((handle) => {
    handle.addEventListener("dblclick", (e) => {
      e.preventDefault();
      resetSize();
    });
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || matchMedia("(max-width: 760px)").matches) return;
      e.preventDefault();
      const dir = handle.dataset.qcRz;
      const rect = pop.getBoundingClientRect();
      const startX = e.clientX, startY = e.clientY;
      const startW = rect.width, startH = rect.height;
      let curW = startW, curH = startH;
      handle.setPointerCapture(e.pointerId);
      pop.classList.add("resizing");

      const onMove = (ev) => {
        const nextW = dir === "l" || dir === "tl" ? startW + (startX - ev.clientX) : startW;
        const nextH = dir === "t" || dir === "tl" ? startH + (startY - ev.clientY) : startH;
        const clamped = clampSize(nextW, nextH);
        curW = clamped.w;
        curH = clamped.h;
        if (dir === "l" || dir === "tl") pop.style.width = curW + "px";
        if (dir === "t" || dir === "tl") pop.style.height = curH + "px";
      };
      const onUp = () => {
        pop.classList.remove("resizing");
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        handle.removeEventListener("pointercancel", onUp);
        try { localStorage.setItem(QC_SIZE_KEY, JSON.stringify({ w: Math.round(curW), h: Math.round(curH) })); } catch {}
      };
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
      handle.addEventListener("pointercancel", onUp);
    });
  });

  // ---------- drag the monkey anywhere; position kept per layout as a fraction of the area ----------
  const isMobile = () => matchMedia("(max-width: 760px)").matches;
  const posKey = () => (isMobile() ? "qc-pos-m" : "qc-pos-d");
  let fabDragged = false;
  function area() {
    const host = getComputedStyle(dock).position === "fixed" ? null : dock.offsetParent;
    const r = host ? host.getBoundingClientRect() : { left: 0, top: 0, width: innerWidth, height: innerHeight };
    return { left: r.left, top: r.top, w: r.width, h: r.height };
  }
  function placeDock(pos) {
    const props = ["--qc-l", "--qc-r", "--qc-t", "--qc-b", "--qc-room"];
    if (!pos) { props.forEach((p) => dock.style.removeProperty(p)); dock.classList.remove("qc-moved", "qc-left", "qc-top"); return; }
    const { w, h } = area(), half = fab.offsetWidth / 2 || 32, pad = 8;
    const cx = Math.max(half + pad, Math.min(w - half - pad, pos.x * w));
    const cy = Math.max(half + pad, Math.min(h - half - pad, pos.y * h));
    const left = cx < w / 2, top = cy < h / 2;
    dock.style.setProperty("--qc-l", left ? cx - half + "px" : "auto");
    dock.style.setProperty("--qc-r", left ? "auto" : w - cx - half + "px");
    dock.style.setProperty("--qc-t", top ? cy - half + "px" : "auto");
    dock.style.setProperty("--qc-b", top ? "auto" : h - cy - half + "px");
    dock.style.setProperty("--qc-room", Math.round(top ? h - (cy - half) : cy + half) + "px");
    dock.classList.add("qc-moved");
    dock.classList.toggle("qc-left", left);
    dock.classList.toggle("qc-top", top);
  }
  function savedPos() {
    try { const p = JSON.parse(localStorage.getItem(posKey()) || "null"); return p && typeof p.x === "number" && typeof p.y === "number" ? p : null; } catch { return null; }
  }
  fab.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const sx = e.clientX, sy = e.clientY;
    let pos = null;
    fab.setPointerCapture(e.pointerId);
    const onMove = (ev) => {
      if (!pos && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
      if (!pos) fab.classList.add("dragging");
      const a = area();
      pos = { x: (ev.clientX - a.left) / a.w, y: (ev.clientY - a.top) / a.h };
      placeDock(pos);
    };
    const onUp = () => {
      fab.removeEventListener("pointermove", onMove);
      fab.removeEventListener("pointerup", onUp);
      fab.removeEventListener("pointercancel", onUp);
      fab.classList.remove("dragging");
      if (!pos) return;
      fabDragged = true;
      setTimeout(() => { fabDragged = false; }, 0); // pointer capture may swallow the click
      try { localStorage.setItem(posKey(), JSON.stringify({ x: +pos.x.toFixed(4), y: +pos.y.toFixed(4) })); } catch {}
    };
    fab.addEventListener("pointermove", onMove);
    fab.addEventListener("pointerup", onUp);
    fab.addEventListener("pointercancel", onUp);
  });
  fab.title = `${AGENT_NAME} · drag to move`;
  addEventListener("resize", () => placeDock(savedPos()));

  loadSaved();
  applySavedSize();
  placeDock(savedPos());
  renderAll();
})();
