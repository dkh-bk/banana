// live events (SSE) and the input box. Classic script: shares globals with the other public/js files; load order is in index.html.
const QUOTA_RE = /quota|resource.?exhausted|exhausted|rate.?limit|\b429\b|too many requests|usage limit|limit reached/i;

function showQuotaBanner() {
  const claudeViaAgy = (state.backends?.agy?.models || []).find((m) => m.id.toLowerCase().includes("claude"));
  add(`<div class="quota-banner">
    <span class="qb-ic">${icon("alert-triangle", 16)}</span>
    <span class="qb-txt"><b>Antigravity quota reached</b> · switch backend to continue</span>
    <div class="qb-acts">
      <button type="button" class="btn primary" data-qact="claude-sonnet">Switch to Claude Sonnet</button>
      ${claudeViaAgy ? `<button type="button" class="btn" data-qact="agy-claude">Use Claude via agy</button>` : ""}
    </div>
  </div>`);
}

function adoptAcpId(oldId, newId) {
  if (!oldId || !newId || oldId === newId) return;
  const oldRun = runs.get(oldId);
  const newRun = runs.get(newId);
  if (oldRun) {
    runs.delete(oldId);
    if (newRun) {
      newRun.startedAt = Math.min(oldRun.startedAt || Date.now(), newRun.startedAt || Date.now());
    } else {
      runs.set(newId, oldRun);
    }
  }
  if (queued.has(oldId)) {
    const q = queued.get(oldId);
    queued.delete(oldId);
    if (!queued.has(newId)) queued.set(newId, q);
  }
  for (const [pid, s] of perms) {
    if (s === oldId) perms.set(pid, newId);
  }
  if (state.sessionId === oldId) {
    state.sessionId = newId;
    const activeRun = runs.get(newId);
    if (activeRun?.events?.length) {
      for (const ev of activeRun.events) {
        if (!ev._shown) show(ev);
      }
    }
    render();
  }
}

// ---------- live events ----------
// Render one event of the session on screen (live, or replayed when it is opened mid-turn).
function show(e) {
  e._shown = true;
  if (e.review && typeof onReviewEvent === "function") return onReviewEvent(e);
  if (e.type === "queue" || e.type === "queue_restore") return;
  if (e.type !== "thinking") foldThinking();
  switch (e.type) {
    case "user": addUser(e.text, e.images, e.uuid); break;
    case "thinking": addThinking(e.text); break;
    case "text": addText(e.text); break;
    case "tool": addTool(e.id, e.name, e.input, e.kind); break;
    case "tool_result": setToolResult(e.id, e.content, e.isError); break;
    case "permission": if (perms.has(e.id) && !document.querySelector(`[data-perm="${CSS.escape(e.id)}"]`)) addPermission(e); break;
    case "permission_done": document.querySelector(`[data-perm="${CSS.escape(e.id)}"]`)?.remove(); break;
    case "result": {
      state.turns++;
      const isAcp = e.backend === "agy";
      if (isAcp) {
        if (e.model && state.sessionId) sessionModels.set(state.sessionId, e.model);
        const tok = e.usage?.totalTokens ? `<span>${fmtTok(e.usage.totalTokens)} tokens</span>` : "";
        add(`<div class="result"><span class="${e.subtype === "success" ? "okay" : "err"}">${e.subtype === "success" ? icon("check", 14) : "✗"} ${esc(e.subtype)}</span>${tok}<span>flat fee</span></div>`);
        if (e.subtype !== "success" && e.backend === "agy" && QUOTA_RE.test(String(e.subtype || ""))) showQuotaBanner();
      } else {
        state.cost += e.cost ?? 0;
        const status = e.interrupted
          ? `<span>Interrupted</span>`
          : `<span class="${e.subtype === "success" ? "okay" : "err"}">${e.subtype === "success" ? icon("check", 14) : "✗"} ${esc(e.subtype)}</span>`;
        const cont = e.interrupted ? `<button type="button" class="lnk cont-lnk" title='Send "tiếp tục"'>↻ Continue</button>` : "";
        const costLabel = state.backend === "go" ? "flat fee" : `$${(e.cost ?? 0).toFixed(4)}`;
        add(`<div class="result">${status}<span>${e.turns} turns</span><span>${costLabel}</span>${cont}</div>`);
      }
      if (!state.opening) {
        if (!e.interrupted) {
          if (typeof setMonkeyFlash === "function") setMonkeyFlash(e.subtype === "success" ? "done" : "error");
          if (typeof doneFeedback === "function") doneFeedback(e.subtype === "success");
        }
        const b = $("box");
        b.classList.remove("flash");
        void b.offsetWidth;
        b.classList.add("flash");
        setTimeout(() => b.classList.remove("flash"), 650);
      }
      render(); break;
    }
    case "context": setContext(e); break;
    case "error":
      add(`<div class="err">✗ ${esc(e.message)}</div>`);
      if ((state.backend === "agy" || sidBackend(state.sessionId) === "agy") && QUOTA_RE.test(String(e.message || ""))) {
        showQuotaBanner();
      }
      if (!state.opening && typeof setMonkeyFlash === "function") setMonkeyFlash("error");
      break;
  }
  if (!state.opening && typeof renderTurnStatus === "function") renderTurnStatus();
}
// On (re)connect the server sends hello, every running turn so far, then synced.
let syncing = false, connects = 0;
function onEvent(m) {
  const e = JSON.parse(m.data), sid = e.sid;
  if (e.review && typeof onReviewEvent === "function") return onReviewEvent(e);
  if (sid && (e.side || (typeof isSideChatSid === "function" && isSideChatSid(sid)))) {
    if (e.side && typeof noteSideChatSid === "function") noteSideChatSid(sid);
    return onSideEvent(e);
  }
  Plugins.emit("event", e);
  if (e.type === "busy" && e.clientId && sid && e.clientId !== sid) {
    if (runs.has(e.clientId) || state.sessionId === e.clientId) adoptAcpId(e.clientId, sid);
  }
  const here = !!sid && sid === state.sessionId;
  const aux = typeof isAuxSid === "function" && isAuxSid(sid);
  switch (e.type) {
    case "hello": syncing = true; connects++; runs.clear(); perms.clear(); queued.clear(); if (connects > 1) checkVersion(); return;
    case "synced":
      syncing = false;
      // running sessions move to the top once known, which can push the row of a just-opened page out of view
      loadSessions().then(() => { if (connects === 1) scrollToActive(); });
      if (state.sessionId && (runs.has(state.sessionId) || connects > 1 || state.pendingSyncLoad)) {
        state.pendingSyncLoad = false;
        openSession(state.sessionId, state.cwd, state.branch);
      }
      return;
    case "usage": return setUsage(e);
    case "suggestion":
      if (sid && !aux && !runs.has(sid) && typeof setNext === "function") setNext(sid, "suggest", e.text);
      return;
    case "external": { // a CLI session started, finished a turn or quit: its sidebar row / title may have changed
      const id = state.sessionId;
      const wasBusy = !!id && ext.get(id)?.status === "busy";
      ext = new Map(Object.entries(e.sessions ?? {}));
      const nextGo = new Map(Object.entries(e.go ?? {}));
      for (const gid of [...goRuns.keys()]) {
        if (nextGo.has(gid)) continue;
        goEnded.set(gid, { startedAt: goRuns.get(gid), endedAt: Date.now() });
        if (gid !== id && !runs.has(gid)) { unread.add(gid); saveUnread(); }
      }
      goRuns = nextGo;
      if (id && !isAcpSid(id) && !runs.has(id) && ext.get(id)?.status === "busy") startFollow();
      else if (wasBusy) { stopFollow(); followTick(false); }
      if (!syncing) loadSessions();
      return render();
    }
    case "busy":
      if (sid && typeof clearNext === "function") clearNext(sid);
      if (e.backend && e.model) {
        sessionModels.set(sid, e.model);
        if (here && e.backend === "agy") state.acpModel = e.model;
      }
      runs.set(sid, { before: e.before, events: runs.get(sid)?.events ?? [], startedAt: runs.get(sid)?.startedAt ?? Date.now() });
      if (!syncing && !aux) loadSessions(); // a brand-new session gets its sidebar row
      return render();
    case "idle":
      runs.delete(sid);
      queued.delete(sid);
      for (const [id, s] of perms) if (s === sid) perms.delete(id);
      if (here) { wrap.querySelectorAll(".tool.running").forEach((d) => setToolResult(d.dataset.id, "(no result)", true)); refreshFiles(); if (typeof syncBranch === "function") syncBranch(true); if (typeof renderNext === "function") renderNext(); }
      else if (!aux) { unread.add(sid); saveUnread(); }
      if (!aux && !syncing && typeof noteMainIdle === "function") noteMainIdle(sid);
      if (aux) return render();
      return loadSessions();
  }
  if (sid && !syncing && !state.opening && !aux) {
    if (e.type === "user" && typeof clearNext === "function") clearNext(sid);
    else if (e.type === "result") {
      if (e.interrupted || e.subtype !== "success") {
        if (typeof setNext === "function") setNext(sid, "continue", "tiếp tục");
      } else if (typeof clearNext === "function") clearNext(sid);
    } else if (e.type === "error" && typeof setNext === "function") setNext(sid, "continue", "tiếp tục");
  }
  if (e.type === "result" && e.backend && e.model) sessionModels.set(sid, e.model);
  if (e.type === "permission") perms.set(e.id, sid);
  if (e.type === "permission_done") perms.delete(e.id);
  if (e.type === "queue") {
    queued.set(sid, e.items);
    if (here && !syncing) renderQueue();
  }
  if (e.type === "queue_restore" && here && !syncing) {
    const t = (e.items ?? []).map((i) => i.text).filter(Boolean).join("\n\n");
    if (t) {
      const p = $("prompt");
      p.value = p.value ? t + "\n\n" + p.value : t;
      p.focus();
      render();
    }
  }
  runs.get(sid)?.events.push(e);
  if (here && !syncing) show(e);
  if (e.type.startsWith("permission")) render();
}

// Stop the current turn. If the server has no turn for it, the "idle" that ended it was lost
// (stream dropped): clear the stale busy state here instead of waiting forever.
async function stopRun(sid) {
  if (!sid) return;
  const j = await post("/interrupt", { sid }).then((r) => r.json(), () => null).catch(() => null);
  if (j && j.running === false && runs.has(sid)) onEvent({ data: JSON.stringify({ type: "idle", sid }) });
}

// ---------- input ----------
$("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("prompt").value.trim();
  if (typeof review !== "undefined" && review.target) {
    if (text) return sendReview(text);
    if (busy()) return stopRun(state.sessionId);
    return;
  }
  if (busy() && !text && !images.length) return stopRun(state.sessionId);
  if (extOpen() || (!text && !images.length)) return;
  if (!images.length && runLocalCommand(text)) { $("prompt").value = ""; render(); return; }
  if (typeof warnFullAccess === "function") warnFullAccess();
  state.lastUserPrompt = text;
  const sent = images.filter((i) => i.text == null), body = withFiles(text, images), queueing = busy();
  if (!queueing && typeof armFlight === "function") armFlight();
  $("prompt").value = ""; images = []; renderAttach();
  // A new session gets its id here, so its events can be told apart from the start. The prompt bubble
  // comes back as the turn's first event.
  const isNew = !state.sessionId, sid = state.sessionId ?? crypto.randomUUID();
  goEnded.delete(sid);
  if (typeof clearNext === "function") clearNext(sid);
  const isGo = state.backend === "go";
  const isAcp = state.backend === "agy" || isAcpSid(sid);
  if (!queueing) { state.sessionId = sid; runs.set(sid, { before: 0, events: [], startedAt: Date.now() }); }
  render();
  const payload = isAcp
    ? (isNew
        ? { backend: state.backend, isNew: true, sessionId: sid, text: body, images: sent.map(({ mediaType, data }) => ({ mediaType, data })), cwd: state.cwd, model: state.acpModel || undefined, mode: $("mode").value || undefined }
        : { sessionId: sid, text: body, images: sent.map(({ mediaType, data }) => ({ mediaType, data })), cwd: state.cwd, model: state.acpModel || undefined, mode: $("mode").value || undefined })
    : { text: body, images: sent.map(({ mediaType, data }) => ({ mediaType, data })), sessionId: sid, isNew, cwd: state.cwd, ...(isGo ? { backend: "go", model: state.acpModel || undefined } : { model: $("model").value }), effort: $("effort").value, mode: $("mode").value };
  // A pending scratch folder is created on its first send; a failed POST /scratch takes the failed-send path below.
  let r = null;
  if (isNew && state.scratchDir && state.cwd === state.scratchDir) {
    const sr = await post("/scratch").catch((err) => ({ ok: false, status: 0, json: async () => ({ error: err?.message }) }));
    const j = sr.ok ? await sr.json().catch(() => null) : null;
    if (j?.cwd) {
      payload.cwd = j.cwd;
      if (state.sessionId === sid) { state.cwd = j.cwd; render(); }
    } else {
      r = sr.ok ? { ok: false, status: 0, json: async () => ({ error: "No folder returned." }) } : sr;
    }
  }
  // A failed send must always clear the busy state, even when the reply is not JSON (proxy error page) or the
  // request never got an answer.
  if (!r) r = await post("/prompt", payload).catch((err) => ({ ok: false, status: 0, json: async () => ({ error: err?.message }) }));
  if (!r.ok) {
    if (!queueing) { runs.delete(sid); if (isNew && state.sessionId === sid) state.sessionId = null; }
    const j = await r.json().catch(() => null);
    add(`<div class="err">✗ ${esc(j?.error || `Send failed (HTTP ${r.status || "network error"})`)}</div>`); render();
  } else if (isAcp && isNew) {
    const j = await r.json().catch(() => null);
    if (j?.sessionId && j.sessionId !== sid) adoptAcpId(sid, j.sessionId);
  }
});
$("prompt").addEventListener("keydown", (e) => {
  if (enterSends(e)) { e.preventDefault(); $("form").requestSubmit(); }
  else if (
    !e.isComposing &&
    (e.key === "Tab" || e.key === "ArrowRight") &&
    !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey &&
    $("slashPop").hidden && $("atPop").hidden &&
    !$("prompt").value &&
    typeof acceptSuggestion === "function" && acceptSuggestion()
  ) {
    e.preventDefault();
  }
  else if (e.key === "ArrowUp" && !$("prompt").value && state.sessionId) {
    const list = queued.get(state.sessionId);
    if (!list?.length) return;
    e.preventDefault();
    const last = list.pop();
    $("prompt").value = last.text;
    render();
    post("/queue/cancel", { sid: state.sessionId, id: last.id });
  }
});
$("mode").addEventListener("change", () => { state.lastMode[state.backend] = $("mode").value; render(); });
addEventListener("keydown", (e) => {
  if (e.target?.closest?.("#qcDock")) return;
  const inSide = !!document.activeElement?.closest?.("#sidechat");
  if (e.key === "Escape") {
    if (inSide) return stopSideChatTab();
    if (busy()) return stopRun(state.sessionId);
  }
  if (e.key === "Tab" && e.shiftKey) {
    e.preventDefault();
    const m = $("mode");
    const n = claudeLike() ? m.options.length - 1 : m.options.length; // Bypass is never reached by cycling on Claude or Go
    if (n > 0) { m.selectedIndex = (m.selectedIndex + 1) % n; state.lastMode[state.backend] = m.value; }
    return render();
  }
  const sideCard = inSide ? $("sidechat").querySelector("[data-perm]:not([data-ask])") : null;
  const card = sideCard ?? $("log").querySelector("[data-perm]:not([data-ask])");
  if (card && "yna".includes(e.key) && document.activeElement !== $("prompt") && document.activeElement !== $("sPrompt")) answer(card.dataset.perm, e.key);
});
