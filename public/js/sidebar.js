// plan usage, sessions grouped by project, session "⋯" menu. Classic script: shares globals with the other public/js files; load order is in index.html.
// ---------- context + plan usage ----------
const kTok = (n) => n >= 1000 ? Math.round(n / 1000) + "k" : String(n);
function fmtK(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v) || v <= 0) return "0";
  if (v >= 950_000 && v <= 1_060_000) return "1M";
  if (v >= 1_000_000) return (v / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
  if (v >= 1000) return (v / 1000).toFixed(1).replace(/\.0$/, "") + "K";
  return String(Math.round(v));
}
const CTX_COLORS = {
  messages: "#4b88e8",
  system_tools: "#e8833a",
  memory_files: "#14a38b",
  mcp_tools: "#e5a50a",
  skills: "#8b6fd6",
  custom_agents: "#c0607a",
  system_prompt: "#6b6962",
  mcp_instructions: "#9a9890",
};
function updateCtxRing(c) {
  const ring = $("ctxRing");
  const fg = $("ctxRingFg");
  let pct = null, used = 0, max = 0;
  if (c) {
    used = Number(c.used ?? 0);
    max = Number(c.max ?? c.size ?? 0);
    if (c.pct != null) {
      pct = Math.min(100, Math.max(0, Math.round(c.pct)));
    } else if (max > 0) {
      pct = Math.min(100, Math.max(0, Math.round((used / max) * 100)));
    }
  }
  if (pct == null) {
    if (ring) ring.title = used > 0 ? `Context · ${fmtK(used)}` : "Context usage";
    if (fg) {
      fg.style.width = "0%";
      fg.style.background = "var(--muted)";
    }
    return;
  }
  if (ring) ring.title = max > 0 ? `Context ${pct}% · ${fmtK(used)} / ${fmtK(max)}` : `Context ${pct}%`;
  if (fg) {
    fg.style.width = Math.max(pct, 4) + "%"; // a sliver stays visible at 0-3%
    fg.style.background = pct >= 85 ? "var(--bad)" : pct >= 70 ? "#e5a50a" : "#4b88e8";
  }
}
function setContext(c) {
  state.ctx = c;
  updateCtxRing(c);
  const el = $("ctx");
  if (!c) { el.textContent = "–"; el.className = ""; return; }
  if (c.pct != null) {
    el.textContent = `${c.pct}% · ${kTok(c.used)}/${kTok(c.max)}${c.pct >= 85 ? " — /compact soon" : ""}`;
    el.className = c.pct >= 85 ? "bad" : c.pct >= 70 ? "warn" : "";
    return;
  }
  const used = Number(c.used ?? 0), max = Number(c.max ?? c.size ?? 0);
  if (!used && !max) { el.textContent = "–"; el.className = ""; return; }
  if (!max) { el.textContent = fmtTok(used); el.className = ""; return; }
  const pct = Math.round((used / max) * 100);
  el.textContent = `${fmtTok(used)} / ${fmtTok(max)}`;
  el.className = pct >= 85 ? "bad" : pct >= 70 ? "warn" : "";
}
const COMPACT_WINDOWS = [1_000_000, 500_000, 400_000, 300_000];
function compactRow(full) {
  const max = Number(full.max ?? 0), auto = !!full.compactAuto;
  if (state.backend !== "claude" || !max) return "";
  const sizes = auto || COMPACT_WINDOWS.includes(max) ? COMPACT_WINDOWS : [...COMPACT_WINDOWS, max].sort((a, b) => b - a);
  return `<div class="top"><label for="compactAt">Auto-compact at</label><select class="chip" id="compactAt"${extOpen() ? " disabled" : ""}>` +
    `<option value="auto"${auto ? " selected" : ""}>Auto${auto ? ` (${esc(fmtK(max))})` : ""} · Recommended</option>` +
    sizes.map((n) => `<option value="${n}"${!auto && n === max ? " selected" : ""}>${esc(fmtK(n))}</option>`).join("") +
    `</select></div><div class="note">Lower uses less of your plan, but older messages are summarized sooner. Saved for this model, also in the terminal.</div><hr>`;
}
// The CLI's own command: it applies to this session at once and saves the choice in the user settings, without a model call.
async function setCompactAt(value) {
  $("ctxPop").hidden = true;
  const r = await post("/prompt", { text: `/autocompact ${value}`, sessionId: state.sessionId, cwd: state.cwd, model: $("model").value, effort: $("effort").value, mode: $("mode").value }).catch(() => null);
  if (!r?.ok) toastBad((await r?.json().catch(() => null))?.error || "Could not change auto-compact.");
}
function renderCtxPop(full, note) {
  const pop = $("ctxPop");
  if (!pop) return;
  if (!state.sessionId) {
    pop.innerHTML = `<h4>Context</h4><div class="note">No session yet</div>`;
    return;
  }
  if (full && Array.isArray(full.categories)) {
    const used = Number(full.used ?? 0), max = Number(full.max ?? 0);
    const pct = full.pct != null ? Math.min(100, Math.max(0, Math.round(full.pct))) : (max > 0 ? Math.min(100, Math.max(0, Math.round((used / max) * 100))) : 0);
    const usedCats = full.categories.filter((r) => r.kind === "used" && Number(r.tokens) > 0);
    const tailCats = full.categories.filter((r) =>
      (r.kind === "buffer" && Number(r.tokens) > 0) ||
      r.kind === "free" ||
      (r.kind === "deferred" && Number(r.tokens) > 0)
    );
    const catColor = (r) => {
      if (r.kind === "free") return "var(--hover)";
      if (r.kind === "buffer" || r.kind === "deferred") return "color-mix(in srgb, var(--text) 22%, transparent)";
      return CTX_COLORS[r.id] || "#8a8a8a";
    };
    const barSegs = max > 0
      ? usedCats.map((r) => `<i style="width:${Math.max(0, (Number(r.tokens) / max) * 100).toFixed(2)}%;background:${catColor(r)}"></i>`).join("")
      : "";
    const rowHtml = (r, dim) => {
      const col = catColor(r);
      const swStyle = r.kind === "free" ? `background:${col};border:1px solid var(--line)` : `background:${col}`;
      const pctTxt = r.kind === "deferred" ? "–" : (max > 0 ? `${((Number(r.tokens) / max) * 100).toFixed(1)}%` : "–");
      return `<div class="crow${dim ? " dim" : ""}"><span class="sw" style="${swStyle}"></span><span class="n">${esc(r.name)}</span><span class="t">${esc(fmtK(r.tokens))}</span><span class="p">${esc(pctTxt)}</span></div>`;
    };
    let html = `<h4>Context</h4>` +
      `<div class="top"><span><b>${pct}% used</b></span><small>${esc(fmtK(used))} / ${esc(fmtK(max))}</small></div>` +
      `<div class="cbar">${barSegs}</div>` +
      compactRow(full) +
      usedCats.map((r) => rowHtml(r, false)).join("");
    if (tailCats.length) {
      html += `<hr>` + tailCats.map((r) => rowHtml(r, true)).join("");
    }
    const lists = [
      ["MCP tools", (full.mcpTools ?? []).map((m) => [m.serverName ? `${m.serverName} · ${m.name}` : m.name, m.tokens])],
      ["Memory files", (full.memoryFiles ?? []).map((f) => [typeof tilde === "function" ? tilde(f.path) : f.path, f.tokens])],
      ["Custom agents", (full.agents ?? []).map((a) => [a.name, a.tokens])],
      ["Skills", (full.skills ?? []).map((s) => [s.name, s.tokens])],
    ].filter(([, items]) => items.length > 0);
    if (lists.length) {
      html += `<hr>` + lists.map(([title, items]) =>
        `<details><summary><span>${esc(title)}</span><small>${items.length}</small></summary>` +
        `<div class="sub">${items.map(([lbl, tok]) => `<span>${esc(lbl)}</span><span>${esc(fmtK(tok))}</span>`).join("")}</div></details>`
      ).join("");
    }
    html += `<div class="note">${esc(note || "Exact count")}</div>`;
    pop.innerHTML = html;
    return;
  }
  const c = state.ctx;
  const used = Number(c?.used ?? 0), max = Number(c?.max ?? c?.size ?? 0);
  const pct = c?.pct != null ? Math.min(100, Math.max(0, Math.round(c.pct))) : (max > 0 ? Math.min(100, Math.max(0, Math.round((used / max) * 100))) : null);
  let html = `<h4>Context</h4>`;
  if (pct != null) {
    const col = pct >= 85 ? "var(--bad)" : pct >= 70 ? "#e5a50a" : "#4b88e8";
    html += `<div class="top"><span><b>${pct}% used</b></span><small>${max > 0 ? `${esc(fmtK(used))} / ${esc(fmtK(max))}` : esc(fmtK(used))}</small></div>` +
      `<div class="cbar"><i style="width:${pct}%;background:${col}"></i></div>`;
  } else if (used > 0) {
    html += `<div class="top"><span><b>${esc(fmtK(used))} used</b></span><small></small></div>`;
  } else if (!note) {
    html += `<div class="note">No context data yet</div>`;
  }
  if (note) html += `<div class="note">${esc(note)}</div>`;
  pop.innerHTML = html;
}
let ctxPopTok = 0;
async function openCtxPop() {
  const pop = $("ctxPop");
  if (!pop) return;
  if (!pop.hidden) { pop.hidden = true; return; }
  if ($("projPop")) $("projPop").hidden = true;
  if ($("modelPop")) $("modelPop").hidden = true;
  if ($("usagePop")) $("usagePop").hidden = true;
  pop.hidden = false;
  const sid = state.sessionId;
  if (!sid || isAcpSid(sid)) {
    renderCtxPop(null, "");
    return;
  }
  const tok = ++ctxPopTok;
  renderCtxPop(null, "Loading…");
  const url = `/context?id=${encodeURIComponent(sid)}&model=${encodeURIComponent($("model").value)}&detail=full`;
  try {
    const full = await getJson(url);
    if (tok !== ctxPopTok || pop.hidden || state.sessionId !== sid) return;
    if (full && full.pct != null) setContext({ pct: full.pct, used: full.used, max: full.max });
    renderCtxPop(full, "Exact count");
  } catch {
    if (tok !== ctxPopTok || pop.hidden || state.sessionId !== sid) return;
    renderCtxPop(null, "Last known numbers, a turn is running");
  }
}
$("ctxRing")?.addEventListener("click", openCtxPop);
$("ctxPop")?.addEventListener("change", (e) => { if (e.target.id === "compactAt") setCompactAt(e.target.value); });
$("ctxPop")?.addEventListener("click", (e) => {
  if (e.target === e.currentTarget) $("ctxPop").hidden = true; // sheet backdrop
});
let lastUsage = null;
let lastAgyUsage = null;
let agyLoading = false;

function formatReset(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const now = new Date();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === now.toDateString()
    ? time
    : `${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
}

function cleanGroup(g) {
  if (!g) return "";
  if (/gemini.*argon/i.test(g) || /argon/i.test(g)) return "Argon";
  if (/claude.*gpt/i.test(g) || /claude and gpt/i.test(g)) return "Claude & GPT";
  if (/gemini/i.test(g)) return "Gemini";
  return g.replace(/\s+models$/i, "").trim();
}

function renderUsageRow(name, w) {
  if (!w || w.pct == null) {
    return `<div class="urow"><div class="umeta"><span>${esc(name)}</span><small>–</small></div><div class="ubar"><div class="ufill" style="width:0%"></div></div></div>`;
  }
  const pct = Math.min(100, Math.max(0, Math.round(w.pct)));
  const resetStr = formatReset(w.resetsAt);
  const color = pct >= 90 ? "var(--bad)" : pct >= 75 ? "#e5a50a" : "#4b88e8";
  return `<div class="urow">` +
    `<div class="umeta">` +
      `<span>${esc(name)}</span>` +
      `<small>${resetStr ? `Resets ${esc(resetStr)}  ` : ""}<b>${pct}%</b></small>` +
    `</div>` +
    `<div class="ubar"><div class="ufill" style="width:${pct}%;background:${color}"></div></div>` +
  `</div>`;
}

function renderUsagePop() {
  const pop = $("usagePop");
  if (!pop) return;
  const u = lastUsage;
  let html = `<div class="ulabel">Your usage limits · Claude</div>` +
    renderUsageRow("5-hour limit", u?.fiveHour) +
    renderUsageRow("Weekly · all models", u?.week) +
    `<hr><div class="ulabel">Antigravity (agy)</div>`;
  if (agyLoading) {
    html += `<div class="unote">Loading…</div>`;
  } else if (!lastAgyUsage || !lastAgyUsage.rows || !lastAgyUsage.rows.length) {
    html += `<div class="unote">Not available</div>`;
  } else {
    for (const r of lastAgyUsage.rows) {
      const used = Math.min(100, Math.max(0, 100 - r.remaining));
      const label = `${cleanGroup(r.group)} · ${r.window === "5h" ? "5-hour" : "Weekly"}`;
      html += renderUsageRow(label, { pct: used, resetsAt: r.resetsAt });
    }
  }
  pop.innerHTML = html;
}

function setUsage(u) {
  lastUsage = u;
  // drawer #mUsage line
  const f5 = u?.fiveHour, fw = u?.week;
  const left5 = f5?.pct != null ? Math.max(0, 100 - Math.round(f5.pct)) : null;
  const leftW = fw?.pct != null ? Math.max(0, 100 - Math.round(fw.pct)) : null;
  const cls5 = left5 == null ? "" : left5 <= 10 ? "bad" : left5 <= 25 ? "warn" : "";
  const clsW = leftW == null ? "" : leftW <= 10 ? "bad" : leftW <= 25 ? "warn" : "";
  const txt5 = left5 == null ? "5h –" : `5h <b>${left5}%</b> left`;
  const txtW = leftW == null ? "Week –" : `Week <b>${leftW}%</b> left`;
  const mUsage = $("mUsage");
  if (mUsage) mUsage.innerHTML = `Plan: <span class="${cls5}">${txt5}</span> · <span class="${clsW}">${txtW}</span>`;

  // usage ring
  const p5 = f5?.pct != null ? f5.pct : null;
  const pw = fw?.pct != null ? fw.pct : null;
  let higher = null;
  if (p5 != null && pw != null) {
    higher = p5 > pw ? { name: "5-hour limit", w: f5 } : { name: "Weekly · all models", w: fw };
  } else if (p5 != null) {
    higher = { name: "5-hour limit", w: f5 };
  } else if (pw != null) {
    higher = { name: "Weekly · all models", w: fw };
  }

  const ring = $("usageRing");
  const fg = $("usageRingFg");
  const C = 47.12;
  if (!higher) {
    if (ring) ring.title = "Usage limits";
    if (fg) {
      fg.style.strokeDashoffset = String(C);
      fg.style.stroke = "var(--muted)";
    }
  } else {
    const pct = Math.min(100, Math.max(0, Math.round(higher.w.pct)));
    const offset = Math.max(0, C - (C * pct / 100));
    const resetStr = formatReset(higher.w.resetsAt);
    if (ring) ring.title = `${higher.name}: ${pct}%${resetStr ? " · Resets " + resetStr : ""}`;
    if (fg) {
      fg.style.strokeDashoffset = String(offset);
      fg.style.stroke = pct >= 90 ? "var(--bad)" : pct >= 75 ? "#e5a50a" : "#4b88e8";
    }
  }

  renderUsagePop();
}

async function refreshUsage() {
  try { setUsage(await getJson("/usage")); } catch {}
}

async function openUsagePop() {
  const pop = $("usagePop");
  if (!pop) return;
  if (!pop.hidden) { pop.hidden = true; return; }
  if ($("projPop")) $("projPop").hidden = true;
  if ($("modelPop")) $("modelPop").hidden = true;
  if ($("ctxPop")) $("ctxPop").hidden = true;
  pop.hidden = false;
  agyLoading = true;
  renderUsagePop();
  getJson("/usage").then((u) => setUsage(u)).catch(() => {});
  getJson("/usage/agy").then((d) => { lastAgyUsage = d; }).catch(() => { lastAgyUsage = null; }).finally(() => {
    agyLoading = false;
    renderUsagePop();
  });
}
$("usageRing")?.addEventListener("click", openUsagePop);
$("usagePop")?.addEventListener("click", (e) => {
  if (e.target === e.currentTarget) $("usagePop").hidden = true; // sheet backdrop
});
addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if ($("usagePop") && !$("usagePop").hidden) $("usagePop").hidden = true;
    if ($("ctxPop") && !$("ctxPop").hidden) $("ctxPop").hidden = true;
  }
});
let ctxAbort = null, ctxTimer = 0;
async function loadContext(id) {
  clearTimeout(ctxTimer);
  ctxAbort?.abort();
  setContext(null);
  ctxTimer = setTimeout(async () => {
    if (state.sessionId !== id) return;
    ctxAbort = new AbortController();
    const url = isAcpSid(id)
      ? `/context?id=${encodeURIComponent(id)}`
      : `/context?id=${encodeURIComponent(id)}&model=${encodeURIComponent($("model").value)}`;
    try { const c = await getJson(url, { signal: ctxAbort.signal }); if (state.sessionId === id) setContext(c); } catch {}
  }, 250);
}

function greetingByHour() {
  const h = new Date().getHours();
  return h < 5 ? "Burning the midnight oil" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : h < 23 ? "Good evening" : "Burning the midnight oil";
}
function emptyView() {
  const pmap = new Map();
  for (const s of state.sessions) {
    if (s.cwd && !inScratch(s.cwd) && (!pmap.has(s.cwd) || s.lastModified > pmap.get(s.cwd))) pmap.set(s.cwd, s.lastModified);
  }
  const isFav = state.favorites.length > 0;
  const list = isFav
    ? state.favorites.map((cwd) => [cwd, pmap.get(cwd) ?? null]).sort((a, b) => (b[1] ?? -1) - (a[1] ?? -1))
    : [...pmap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
  const projsHtml = list.length
    ? `<div class="empty-sec">` +
        `<div class="empty-label">${isFav ? "Favorite projects" : "Recent projects"}</div>` +
        `<div class="empty-projs">` +
          list.map(([cwd, ts]) => {
            const on = cwd === state.cwd;
            return `<button type="button" class="empty-proj${on ? " active" : ""}" data-cwd="${esc(cwd)}" title="${esc(tilde(cwd))}">` +
              `<span class="ep-top">${isFav ? icon("star", 15, "star") : icon("folder", 15)}<span class="ep-name">${esc(base(cwd))}</span></span>` +
              `<span class="ep-time">${ts != null ? esc(ago(ts)) : ""}</span>` +
            `</button>`;
          }).join("") +
        `</div>` +
        (isFav ? "" : `<div class="empty-hint">Star a folder in the sidebar to pin it here.</div>`) +
      `</div>`
    : "";
  const today = new Date().setHours(0, 0, 0, 0), todays = state.sessions.filter((s) => s.lastModified >= today);
  const nProj = new Set(todays.map((s) => (inScratch(s.cwd) ? state.scratchDir : s.cwd))).size;
  const pendingScratch = !!state.scratchDir && state.cwd === state.scratchDir;
  const statHtml = todays.length
    ? `<div class="empty-stat">Today: <b>${todays.length}</b> ${todays.length === 1 ? "session" : "sessions"} · <b>${nProj}</b> ${nProj === 1 ? "project" : "projects"}</div>`
    : "";
  wrap.innerHTML = `<div class="empty">` +
    `<div class="empty-hero">` +
      `<div class="empty-mk">${monkeyHTML(76)}</div>` +
      `<b class="empty-greet">${esc(greetingByHour())}</b>` +
      `<div class="empty-sub"><span>New session</span><span class="sep">·</span>${pendingScratch ? `<span>new empty folder</span>` : `<span class="mono">${esc(tilde(state.cwd))}</span>`}</div>` +
      statHtml +
    `</div>` +
    projsHtml +
  `</div>`;
}
wrap.addEventListener("click", (e) => {
  const p = e.target.closest(".empty-proj[data-cwd]");
  if (p) return void newSession(p.dataset.cwd);
});
async function newSession(cwd) {
  hideHandoffChip();
  if (typeof clearReviewTarget === "function") clearReviewTarget();
  state.openTok++;
  openAbort?.abort();
  clearTimeout(skelTimer);
  clearTimeout(ctxTimer);
  ctxAbort?.abort();
  state.paging = null;
  state.pendingSyncLoad = false;
  Object.assign(state, { sessionId: null, turns: 0, cost: 0 }); setContext(null);
  if (typeof resetReviewCards === "function") resetReviewCards();
  if (state.backend !== "claude") {
    state.acpModel = state.lastAcpModel[state.backend] || defaultAcpModel(state.backend);
  }
  if (cwd) {
    try { const d = await getJson("/dirs?path=" + encodeURIComponent(cwd)); state.cwd = d.path; state.branch = d.branch; }
    catch (e) { alert(e.message); }
  }
  emptyView(); render(); $("prompt").focus();
  Plugins.emit("session", { sid: state.sessionId, cwd: state.cwd });
}

// ---------- sidebar: sessions grouped by project ----------
const groupKey = (s) => s.groupCwd || s.cwd;
// Nested sessions: the server gives `parent`; one that this environment does not list leaves the session at the top level.
const isNested = (s, ids) => !!s.parent && ids.has(s.parent);
let foldedNests = new Set();
try { foldedNests = new Set(JSON.parse(localStorage.getItem("nestFolded") || "[]")); } catch {}
function setFolded(id, on) {
  on ? foldedNests.add(id) : foldedNests.delete(id);
  const listed = new Set(state.sessions.map((s) => s.id));
  foldedNests = new Set([...foldedNests].filter((x) => listed.has(x)));
  try { localStorage.setItem("nestFolded", JSON.stringify([...foldedNests])); } catch {}
}
let popFav = null;
// Callers during a load share one more load, started after it, so each still sees its own change.
let sessLoad = null, sessAgain = null;
// The session the page was opened on stays listed while it is open, even when it is archived.
let linkedSid = null; // set by main.js
// acp=1 lets the server start agy to list its sessions; other environments must not pay for that process.
const sessionsUrl = (sid = linkedSid === state.sessionId ? linkedSid : null) => {
  const q = new URLSearchParams();
  if (sid && !isAcpSid(sid)) q.set("with", sid);
  if (state.env === "agy" || (sid && isAcpSid(sid))) q.set("acp", "1");
  return "/sessions" + (q.size ? "?" + q : "");
};
async function loadSessions(d) {
  if (d) return applySessions(d);
  if (sessLoad) return (sessAgain ??= sessLoad.catch(() => {}).then(() => { sessAgain = null; return loadSessions(); }));
  return (sessLoad = getJson(sessionsUrl()).then(applySessions).finally(() => { sessLoad = null; }));
}
function rowHtml(s, picking, nested = 0, away = false) {
  const badge = s.backend === "agy"
    ? `<span class="agy-badge"><span class="agy-mark">${agySvg(11)}</span>agy</span>`
    : s.backend === "go"
      ? `<span class="go-badge"><span class="go-mark">${goSvg(11)}</span>go</span>`
      : "";
  const folded = nested > 0 && foldedNests.has(s.id);
  const info = nested
    ? `<button type="button" class="nest" aria-expanded="${!folded}" title="Show or hide nested sessions">${icon("chevron-right", 11)}${nested} nested<i class="dot"></i></button>`
    : away
      ? `<span class="from" title="${esc(tilde(s.cwd))}">${icon("folder", 11)}${esc(folderName(groupKey(s)))}</span>`
      : "";
  return `<div class="s${picking && sel.ids.has(s.id) ? " picked" : ""}${folded ? " folded" : ""}" data-id="${esc(s.id)}" data-cwd="${esc(s.cwd)}" data-branch="${esc(s.branch ?? "")}" data-backend="${esc(s.backend || "claude")}">
        <span class="t">${picking ? '<span class="ck"></span>' : ""}<span class="st"></span>${s.pinned ? `<span class="pin">${icon("pin", 12)}</span>` : ""}${badge}${esc(s.title || "(untitled)")}</span>
        <button class="more" title="More" aria-label="More">${icon("ellipsis")}</button>
        <span class="sub"><span>${ago(s.lastModified)}</span>${s.archived ? "<span>Archived</span>" : ""}${info}</span></div>`;
}
function applySessions(d) {
  state.home = d.home; state.sessions = d.sessions;
  if (d.quickChatCwd) state.quickChatCwd = d.quickChatCwd;
  if ("scratchDir" in d) state.scratchDir = d.scratchDir ?? "";
  state.favorites = d.favorites ?? state.favorites;
  state.quickActions = d.quickActions ?? state.quickActions;
  renderQuickActions();
  if (d.backends) {
    state.backends = d.backends;
    if (state.env !== "claude" && state.backends[state.env]?.available === false) {
      setBackend("claude");
    }
    if (state.backend !== "claude") {
      const bm = state.backends[state.backend];
      if (!state.acpModel && bm?.models?.length) {
        state.acpModel = defaultAcpModel(state.backend);
        state.lastAcpModel[state.backend] = state.acpModel;
      }
      if (bm?.modes?.length) {
        const cur = [...$("mode").options].map((o) => o.value).join(",");
        const next = bm.modes.map((m) => m.id).join(",");
        if (cur !== next) syncModeSelect(state.backend);
      }
    }
  }
  const filtered = d.sessions.filter((s) => matchesEnv(s));
  const groups = new Map();
  // running (or waiting for an answer) sessions first, then New ones, then pinned, then the server's recency order
  const live = (id) => runs.has(id) || [...perms.values()].includes(id);
  const rank = (id) => (live(id) || goRuns.has(id) ? 2 : unread.has(id) ? 1 : 0);
  const ids = new Set(filtered.map((s) => s.id));
  // a family (parent + nested) takes the place of its first member; each folder's list keeps the parent before its nested ones
  const families = new Map();
  for (const s of [...filtered].sort((a, b) => rank(b.id) - rank(a.id) || b.pinned - a.pinned)) {
    const id = isNested(s, ids) ? s.parent : s.id;
    (families.get(id) ?? families.set(id, []).get(id)).push(s);
  }
  for (const [id, fam] of families) {
    const top = fam.find((s) => s.id === id), key = groupKey(top);
    (groups.get(key) ?? groups.set(key, []).get(key)).push(top, ...fam.filter((s) => s !== top));
  }
  const favSet = new Set(state.favorites);
  for (const f of state.favorites) if (f && !groups.has(f)) groups.set(f, []);
  // the current folder's group: the one showing the open session, else holding a session of state.cwd (a nested one may be
  // shown in another folder, so it does not count), else state.cwd itself (the scratch root for a scratch folder)
  const groupWith = (test) => [...groups].find(([key, list]) => list.some((s) => test(s, key)))?.[0];
  const curGroup = groupWith((s) => s.id === state.sessionId) ?? groupWith((s, key) => s.cwd === state.cwd && groupKey(s) === key) ?? (inScratch(state.cwd) ? state.scratchDir : state.cwd);
  if (curGroup && !groups.has(curGroup)) groups.set(curGroup, []);
  const hasRun = (list) => (list.some((s) => live(s.id)) ? 1 : 0);
  const groupTs = (cwd, list) => (list.length ? Math.max(...list.map((s) => s.lastModified)) : cwd === curGroup ? Infinity : 0);
  const order = [...groups].sort((a, b) =>
    (favSet.has(b[0]) ? 1 : 0) - (favSet.has(a[0]) ? 1 : 0)
    || hasRun(b[1]) - hasRun(a[1])
    || groupTs(b[0], b[1]) - groupTs(a[0], a[1])
  );
  const favCount = order.filter(([cwd]) => favSet.has(cwd)).length;
  const hasRest = favCount < order.length;
  // keep each folder as the user left it; only force the current folder open when it first shows up or becomes current
  const prev = new Map([...document.querySelectorAll(".proj")].map((p) => [p.dataset.cwd, p.open]));
  // (the default folder waits for a session: the home view starts with every folder closed)
  homeFolder ??= curGroup;
  const curChanged = curGroup !== lastOpenCwd && (!!state.sessionId || curGroup !== homeFolder);
  if (curChanged) lastOpenCwd = curGroup;
  // a folder also opens when one of its sessions starts running (once: the user may collapse it again);
  // sessions already running when the page loads do not count, so the first synced list is the baseline
  const busyNow = new Set(order.filter(([, list]) => list.some((s) => live(s.id))).map(([cwd]) => cwd));
  const wasBusy = busyFolders ?? busyNow;
  if (connects && !syncing) busyFolders = busyNow;
  const startedHere = (cwd) => busyNow.has(cwd) && !wasBusy.has(cwd);
  const isOpen = (cwd, picking) => picking || startedHere(cwd) || (cwd === curGroup && curChanged) || !!prev.get(cwd);
  const scroller = $("projects"), top = scroller.scrollTop;
  if (sel) { const shown = new Set(groups.get(sel.cwd)?.map((s) => s.id)); for (const id of sel.ids) if (!shown.has(id)) sel.ids.delete(id); }
  const popping = popFav;
  popFav = null;
  $("projects").innerHTML = order.map(([cwd, list], idx) => {
    const picking = sel?.cwd === cwd;
    const faved = favSet.has(cwd);
    const favLast = faved && idx === favCount - 1 && hasRest;
    const favLabel = faved ? "Remove from favorites" : "Add to favorites";
    const scratch = inScratch(cwd);
    return `
    <details class="proj${picking ? " selecting" : ""}${faved ? " faved" : ""}${favLast ? " fav-last" : ""}" data-cwd="${esc(cwd)}"${isOpen(cwd, picking) ? " open" : ""}>
      <summary title="${esc(cwd)}"><span class="pic">${icon(scratch ? "square-pen" : "folder", 15)}</span><span class="pname">${esc(folderName(cwd))}</span>${scratch ? "" : `<button class="fav${popping === cwd ? " pop" : ""}" data-fav="${esc(cwd)}" title="${favLabel}" aria-label="${favLabel}">${icon("star", 15)}</button>`}<span class="marks"><i class="mk-run" role="img" aria-label="Running" title="Running"></i><i class="mk-input"></i><i class="mk-new" role="img" aria-label="New" title="New"></i></span><span class="count">${list.length || ""}</span>
        ${list.length ? `<button class="selbtn" data-sel="${esc(cwd)}" title="${picking ? "Stop selecting" : "Select sessions"}" aria-label="${picking ? "Stop selecting" : "Select sessions"}">${icon(picking ? "x" : "square-check", 16)}</button>` : ""}
        <button class="plus" data-new="${esc(cwd)}" title="New session in ${esc(tilde(cwd))}" aria-label="New session in ${esc(tilde(cwd))}">${icon("plus", 16)}</button></summary>
      ${list.filter((s) => !isNested(s, ids)).map((top) => {
        const kids = list.filter((s) => s.parent === top.id);
        return rowHtml(top, picking, kids.length) + (kids.length ? `<div class="kids">${kids.map((s) => rowHtml(s, picking, 0, groupKey(s) !== cwd)).join("")}</div>` : "");
      }).join("")}
      ${picking ? `<div class="selbar"><span>${sel.ids.size} selected</span>
        <button data-bulk="all">${sel.ids.size === list.length ? "None" : "All"}</button>
        ${state.env === "claude" ? `<button data-bulk="archive"${sel.ids.size ? "" : " disabled"}>Archive</button>` : ""}
        <button data-bulk="delete" class="danger"${sel.ids.size ? "" : " disabled"}>Delete</button></div>` : ""}
    </details>`;
  }).join("");
  scroller.scrollTop = top;
  if (wrap.querySelector(".empty")) emptyView();
  render();
}

// ---------- multi-select: pick several sessions of one project, then archive/delete them together ----------
let sel = null; // { cwd, ids: Set, last, busy }
let lastOpenCwd; // the current folder that was last forced open
let homeFolder; // the current folder at the first sidebar render
let busyFolders = null; // folders that had a running session at the previous render; null until the first synced one
const redrawSessions = () => loadSessions({ home: state.home, sessions: state.sessions, backends: state.backends });
// Page opened on a session: open only its folder (and its parent, when nested) and bring its row into view.
function revealSession() {
  const parent = state.sessions.find((s) => s.id === state.sessionId)?.parent;
  if (parent && foldedNests.has(parent)) setFolded(parent, false);
  document.querySelectorAll(".proj").forEach((p) => (p.open = false));
  lastOpenCwd = undefined;
  redrawSessions();
  scrollToActive();
}
// Sets scrollTop itself: scrollIntoView would also shift the page when the sidebar is an off-screen drawer.
function scrollToActive() {
  const box = $("projects"), row = box.querySelector(".s.active");
  if (!row?.offsetHeight) return;
  const b = box.getBoundingClientRect(), r = row.getBoundingClientRect();
  if (r.top < b.top || r.bottom > b.bottom) box.scrollTop += r.top - b.top - (b.height - r.height) / 2;
}
function startSelect(cwd, id) {
  sel = sel?.cwd === cwd && !id ? null : { cwd, ids: new Set(id ? [id] : []), last: id ?? null };
  redrawSessions();
}
function togglePick(row, shift) {
  const id = row.dataset.id;
  const rows = [...row.closest(".proj").querySelectorAll(".s")].map((r) => r.dataset.id);
  if (shift && sel.last && rows.includes(sel.last)) {
    const [a, b] = [rows.indexOf(sel.last), rows.indexOf(id)].sort((x, y) => x - y);
    const on = !sel.ids.has(id);
    for (const r of rows.slice(a, b + 1)) on ? sel.ids.add(r) : sel.ids.delete(r);
  } else sel.ids.has(id) ? sel.ids.delete(id) : sel.ids.add(id);
  sel.last = id;
  redrawSessions();
}
async function bulk(action) {
  if (action === "all") {
    const rows = [...document.querySelectorAll(`.proj[data-cwd="${CSS.escape(sel.cwd)}"] .s`)].map((r) => r.dataset.id);
    sel.ids = sel.ids.size === rows.length ? new Set() : new Set(rows);
    return redrawSessions();
  }
  const ids = [...sel.ids], busy = ids.filter((id) => runs.has(id)), todo = ids.filter((id) => !runs.has(id));
  if (!todo.length) return alert("The selected sessions are running a turn.");
  const skip = busy.length ? `\n${busy.length} running session(s) will be skipped.` : "";
  if (action === "delete" && !confirm(`Delete ${todo.length} session(s)? This cannot be undone.${skip}`)) return;
  if (action === "archive" && busy.length && !confirm(`Archive ${todo.length} session(s)?${skip}`)) return;
  const failed = [], proj = document.querySelector(`.proj[data-cwd="${CSS.escape(sel.cwd)}"]`);
  const bar = proj?.querySelector(".selbar"), label = bar?.querySelector("span");
  const verb = action === "delete" ? "Deleting" : "Archiving";
  sel.busy = true; proj?.classList.add("busy");
  bar?.querySelectorAll("button").forEach((b) => (b.disabled = true));
  let done = 0;
  const progress = () => label && (label.innerHTML = `<span class="spin">${icon("loader-circle", 13)}</span> ${verb} ${done}/${todo.length}…`);
  progress();
  for (const id of todo) {
    const row = proj?.querySelector(`.s[data-id="${CSS.escape(id)}"]`);
    row?.classList.add("working");
    try { const r = await post(`/sessions/${encodeURIComponent(id)}/${action}`); if (!r.ok) failed.push((await r.json()).error); else row?.classList.add("gone"); } catch (e) { failed.push(e.message); }
    row?.classList.remove("working");
    done++; progress();
  }
  if (failed.length) alert(`${failed.length} session(s) failed: ${[...new Set(failed)].join("; ")}`);
  sel = null;
  if (todo.includes(state.sessionId)) await newSession(freshCwd());
  await loadSessions();
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && sel && !sel.busy && !menuEl && !e.target.closest("input, textarea, dialog")) { sel = null; redrawSessions(); } });
$("projects").addEventListener("click", async (e) => {
  const fav = e.target.closest("[data-fav]");
  if (fav) {
    e.preventDefault();
    const cwd = fav.dataset.fav;
    const prev = [...state.favorites];
    const on = !prev.includes(cwd);
    state.favorites = on ? [...prev, cwd] : prev.filter((x) => x !== cwd);
    popFav = on ? cwd : null;
    redrawSessions();
    try {
      const r = await post("/favorites", { cwd, on });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "Failed to update favorites.");
      state.favorites = j.favorites;
      redrawSessions();
    } catch (err) {
      state.favorites = prev;
      redrawSessions();
      alert(err.message);
    }
    return;
  }
  const plus = e.target.closest("[data-new]");
  if (plus) { e.preventDefault(); closeNav(); return newSession(plus.dataset.new); }
  const sb = e.target.closest("[data-sel]");
  if (sb) { e.preventDefault(); return sel?.busy ? undefined : startSelect(sb.dataset.sel); }
  const bk = e.target.closest("[data-bulk]");
  if (bk && sel?.busy) return;
  if (bk) return bulk(bk.dataset.bulk);
  const row = e.target.closest(".s");
  if (!row || e.target.closest(".rn")) return;
  if (row.closest(".selecting")) return sel?.busy ? undefined : togglePick(row, e.shiftKey);
  if (e.target.closest(".more")) return openMenu(row, e.target.closest(".more"));
  const nb = e.target.closest(".nest");
  if (nb) {
    const on = row.classList.toggle("folded");
    nb.setAttribute("aria-expanded", String(!on));
    return setFolded(row.dataset.id, on);
  }
  closeNav();
  openSession(row.dataset.id, row.dataset.cwd, row.dataset.branch);
});
async function switchEnv(env, modelId) {
  if (env !== "claude" && env !== "agy" && env !== "go") return;
  if (env !== "claude" && state.backends?.[env]?.available === false) return;
  if (env === state.env && !modelId) return;
  hideHandoffChip();
  const openBackend = state.sessionId ? sidBackend(state.sessionId) : null;
  sel = null;
  setBackend(env, modelId);
  if ($("modelPop")) $("modelPop").hidden = true;
  redrawSessions();
  if (env === "agy") loadSessions().catch(() => {});
  if (openBackend && openBackend !== state.env) {
    await newSession(state.cwd);
  } else {
    render();
  }
}
$("envSwitch")?.addEventListener("click", (e) => {
  const btn = e.target.closest(".env-btn[data-env]");
  if (!btn || btn.disabled) return;
  switchEnv(btn.dataset.env);
});
const ENV_SHORTCUT = { Digit1: "claude", Digit2: "agy", Digit3: "go" };
addEventListener("keydown", (e) => {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const env = ENV_SHORTCUT[e.code];
  if (!env || document.querySelector("dialog[open]") || e.target.closest?.("#term")) return;
  if (env !== "claude" && state.backends?.[env]?.available === false) return;
  e.preventDefault();
  switchEnv(env);
});
// Transcript user messages that the CLI wrote, not the user, are tagged text. Render them the way they appeared:
// a local slash command (/mcp, /compact…) as typed with its output as the agent's reply, `!` shell mode as the command
// and a code block, background task notifications and peer hand-backs as small notes, the compact summary folded,
// and anything meant only for the model (meta messages, caveats, system reminders, IDE context) hidden.
const MODEL_ONLY = /<(system-reminder|ide_opened_file|ide_selection|ide_diagnostics|artifact-view-context)\b[^>]*>[\s\S]*?<\/\1>|<artifact-content-authored-by-others\/>/g;
function addNote(label, body) {
  if (body == null) return add(`<div class="sysnote">${icon("info", 13)}<span>${esc(label)}</span></div>`);
  const d = add(`<details class="sysnote"><summary>${icon("info", 13)}<span>${esc(label)}</span></summary><div class="sbody"></div></details>`);
  d.querySelector(".sbody").textContent = body;
  return d;
}
function addUserText(t, imgs, uuid, m = {}) {
  const tag = (n, s = t) => s.match(new RegExp(`<${n}>([\\s\\S]*?)</${n}>`))?.[1];
  if (m.isCompactSummary) return void addNote("Conversation compacted", t.replace(MODEL_ONLY, "").replace(/<[\w-]+\/>/g, "").trim());
  if (m.origin?.kind === "peer") {
    const body = m.origin.body ?? t;
    return void addNote(`Message from ${m.origin.name || "another session"}`, body.replace(/^[\s\S]*?The report follows:\n/, "").replace(/^  /gm, ""));
  }
  if (m.is_meta || m.isMeta) return;
  if (!imgs.length && /^\s*<local-command-caveat>/.test(t)) return;
  if (m.origin?.kind === "task-notification" || /^\s*<task-notification>/.test(t)) {
    for (const n of t.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) addNote(tag("summary", n[1]) || `Background task ${tag("status", n[1]) || "finished"}`);
    return;
  }
  t = t.replace(MODEL_ONLY, "").trim();
  if (!t && !imgs.length) return;
  const out = !imgs.length && /^\s*<local-command-std(out|err)>/.test(t) ? tag("local-command-stdout") ?? tag("local-command-stderr") : null;
  if (out != null) { if (out.trim()) addText(out, true); return; }
  if (!imgs.length && /^\s*<bash-(input|stdout|stderr)>/.test(t)) {
    const cmd = tag("bash-input"), res = [tag("bash-stdout"), tag("bash-stderr")].filter((x) => x?.trim()).join("\n");
    if (cmd != null) addUser("! " + cmd, [], uuid);
    if (res) addText("```\n" + res.replace(/```/g, "` ` `") + "\n```", true);
    return;
  }
  const name = /^\s*<command-(name|message)>/.test(t) ? tag("command-name") : null;
  if (name != null) t = [name.startsWith("/") ? name : "/" + name, tag("command-args")?.trim()].filter(Boolean).join(" ");
  addUser(t, imgs, uuid);
}

const PAGE_SIZE = 40;
let openAbort = null, skelTimer = 0;
const SKEL_HTML = `<div class="skel-wrap">
  <div class="skel-u shimmer"></div>
  <div class="skel-a">
    <div class="skel-tool shimmer"></div>
    <div class="skel-line shimmer" style="width:90%"></div>
    <div class="skel-line shimmer" style="width:76%"></div>
    <div class="skel-line shimmer" style="width:52%"></div>
  </div>
  <div class="skel-u shimmer" style="width:36%"></div>
  <div class="skel-a">
    <div class="skel-line shimmer" style="width:84%"></div>
    <div class="skel-line shimmer" style="width:64%"></div>
  </div>
</div>`;

function renderAcpEvents(evs, base = null) {
  for (const [i, ev] of evs.entries()) {
    renderIdx = base == null ? null : base + i;
    if (ev.type === "user") addUser(ev.text, ev.images ?? []);
    else if (ev.type === "thinking") addThinking(ev.text, true);
    else if (ev.type === "text") addText(ev.text, true);
    else if (ev.type === "tool") addTool(ev.id, ev.name, ev.input ?? {}, ev.kind);
    else if (ev.type === "tool_result") setToolResult(ev.id, ev.content, ev.isError);
  }
  renderIdx = null;
  endSteps(renderTarget);
}

function renderClaudeMessages(msgs, { keepRunning = false, base = null } = {}) {
  for (const [i, m] of msgs.entries()) {
    renderIdx = base == null ? null : base + i;
    if (m.parent_tool_use_id) continue;
    const c = m.message?.content;
    if (m.type === "user") {
      if (typeof c === "string") addUserText(c, [], m.uuid, m);
      else {
        const texts = [], imgs = [];
        for (const b of c ?? []) {
          if (b.type === "text") texts.push(b.text);
          else if (b.type === "image" && b.source?.type === "base64") imgs.push(`data:${b.source.media_type};base64,${b.source.data}`);
          else if (b.type === "image" && b.source?.type === "url") imgs.push(b.source.url); // big ones load on view
          else if (b.type === "tool_result") setToolResult(b.tool_use_id, toText(b.content), b.is_error);
        }
        if (texts.length || imgs.length) addUserText(texts.join("\n"), imgs, m.uuid, m);
      }
    } else if (m.type === "assistant") {
      for (const b of c ?? []) {
        if (b.type === "text") addText(b.text, true);
        else if (b.type === "thinking" && b.thinking) addThinking(b.thinking, true);
        else if (b.type === "tool_use") addTool(b.id, b.name, b.input);
      }
    }
  }
  renderIdx = null;
  if (!keepRunning) endSteps(renderTarget);
}

// Live follow for the open session while another process (claude-go, CLI) runs it: poll the
// transcript tail and append new lines. One interval; a tick still in flight is skipped.
function noteFollowItems(msgs) {
  for (const m of msgs) {
    const ts = typeof m.timestamp === "string" ? Date.parse(m.timestamp) : NaN;
    if (Number.isFinite(ts) && (state.followLastAt == null || ts > state.followLastAt)) state.followLastAt = ts;
    if (m.type === "assistant" && !m.parent_tool_use_id) {
      const model = m.message?.model;
      if (typeof model === "string" && model.trim() && model !== "<synthetic>") state.followModel = model;
    }
  }
}
function followWanted() {
  const id = state.sessionId, p = state.paging;
  return !!id && !isAcpSid(id) && !runs.has(id) && ext.get(id)?.status === "busy" && !!p && p.sid === id && !p.isAcp;
}
let followTimer = null, followBusy = false, followDrain = 0;
function startFollow() {
  if (followTimer == null) followTimer = setInterval(() => followTick(), 2000);
}
function stopFollow() {
  if (followTimer != null) clearInterval(followTimer);
  followTimer = null;
}
async function followTick(keepRunning = true) {
  const id = state.sessionId, tok = state.openTok, p = state.paging;
  if (!id || isAcpSid(id) || runs.has(id) || !p || p.sid !== id || p.isAcp) return;
  if (keepRunning && ext.get(id)?.status !== "busy") return;
  if (followBusy) { if (!keepRunning) followDrain = tok; return; }
  followBusy = true;
  try {
    const data = await getJson(`/sessions/${encodeURIComponent(id)}?after=${p.total}`);
    if (tok !== state.openTok || state.sessionId !== id || state.paging !== p) return;
    const items = Array.isArray(data.items) ? data.items : [];
    if (typeof data.total === "number") p.total = data.total;
    if (items.length) {
      state.opening = true;
      try {
        renderClaudeMessages(items, { keepRunning });
        flushMarkdown(true);
      } finally {
        state.opening = false;
      }
      noteFollowItems(items);
      scroll();
    }
    render();
  } catch { /* a dropped poll is retried by the next tick */ } finally {
    followBusy = false;
    if (followDrain) {
      const drain = followDrain;
      followDrain = 0;
      if (drain === state.openTok) followTick(false);
    }
  }
}

function renderOlderBar() {
  wrap.querySelectorAll(":scope > .older-bar, :scope > .older-start").forEach((el) => el.remove());
  const p = state.paging;
  if (!p || p.sid !== state.sessionId) return;
  if (!p.hasMore) {
    if (p.loadedOlder) wrap.insertAdjacentHTML("afterbegin", `<div class="older-start">Beginning of conversation</div>`);
    return;
  }
  const label = p.loading
    ? `<span class="spin">${icon("loader-circle", 13)}</span><span>Loading older messages…</span>`
    : `<span class="up">↑</span><span>Load older messages</span><span class="cnt">(${p.nextBefore} more)</span>`;
  wrap.insertAdjacentHTML("afterbegin", `<div class="older-bar"><button type="button" class="older-btn"${p.loading ? " disabled" : ""}>${label}</button></div>`);
}

async function loadOlderMessages() {
  const p = state.paging;
  if (!p || !p.hasMore || p.loading || p.sid !== state.sessionId) return;
  p.loading = true;
  renderOlderBar();
  try {
    const qs = `?limit=${PAGE_SIZE}&before=${p.nextBefore}${p.isAcp && p.cwd ? "&cwd=" + encodeURIComponent(p.cwd) : ""}`;
    const data = await getJson("/sessions/" + encodeURIComponent(p.sid) + qs);
    if (state.sessionId !== p.sid || state.paging !== p) return;
    const list = p.isAcp ? (Array.isArray(data.events) ? data.events : []) : (Array.isArray(data.items) ? data.items : []);
    const frag = document.createElement("div");
    renderTarget = frag;
    state.opening = true;
    openToolMap = new Map();
    try {
      if (p.isAcp) renderAcpEvents(list, data.start ?? 0);
      else renderClaudeMessages(list, { base: data.start ?? 0 });
      flushMarkdown(true);
    } finally {
      renderTarget = wrap;
      state.opening = false;
      openToolMap = null;
    }
    const prevH = log.scrollHeight, prevTop = log.scrollTop;
    const bar = wrap.querySelector(":scope > .older-bar");
    const nodes = [...frag.childNodes];
    if (bar) {
      let ref = bar;
      for (const n of nodes) { ref.after(n); ref = n; }
    } else {
      wrap.prepend(...nodes);
    }
    joinSteps(nodes.at(-1), nodes.at(-1)?.nextElementSibling);
    p.nextBefore = data.start ?? 0;
    p.hasMore = !!data.hasMore;
    p.loading = false;
    p.loadedOlder = true;
    renderOlderBar();
    if (typeof placeReviewCards === "function") placeReviewCards();
    log.scrollTop = prevTop + (log.scrollHeight - prevH);
  } catch {
    if (state.paging === p) { p.loading = false; renderOlderBar(); }
  }
}

log.addEventListener("scroll", () => {
  if (log.scrollTop < 120 && state.paging?.hasMore && !state.paging.loading) loadOlderMessages();
}, { passive: true });
wrap.addEventListener("click", (e) => {
  if (e.target.closest(".older-btn")) loadOlderMessages();
});

async function openSession(id, cwd, branch) {
  hideHandoffChip();
  if (typeof clearReviewTarget === "function") clearReviewTarget();
  stopFollow();
  const tok = ++state.openTok, switching = id !== state.sessionId;
  openAbort?.abort();
  openAbort = new AbortController();
  const sig = openAbort.signal;
  clearTimeout(skelTimer);
  clearTimeout(ctxTimer);
  ctxAbort?.abort();
  state.paging = null;

  const targetEnv = sidBackend(id);
  if (state.env !== targetEnv) {
    sel = null;
    setBackend(targetEnv, sessionModels.get(id), false);
    redrawSessions();
  }
  if (switching) {
    document.querySelectorAll(".s").forEach((el) => el.classList.toggle("active", el.dataset.id === id));
    skelTimer = setTimeout(() => {
      if (tok === state.openTok) wrap.innerHTML = SKEL_HTML;
    }, 150);
  }

  if (isAcpSid(id)) {
    let data, got409 = false;
    try {
      const qs = `?limit=${PAGE_SIZE}${cwd ? "&cwd=" + encodeURIComponent(cwd) : ""}`;
      let r = await fetch("/sessions/" + encodeURIComponent(id) + qs, { signal: sig });
      await checkAuth(r);
      if (r.status === 409 && !runs.has(id) && typeof connects === "number" && connects > 0) {
        await new Promise((res) => setTimeout(res, 120));
        r = await fetch("/sessions/" + encodeURIComponent(id) + qs, { signal: sig });
        await checkAuth(r);
      }
      if (r.status === 409) {
        got409 = true;
        data = { backend: sidBackend(id), events: [], total: 0, start: 0, hasMore: false };
      } else {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error);
        data = j;
      }
    } catch (err) {
      if (err?.name === "AbortError") return;
      clearTimeout(skelTimer);
      throw err;
    } finally {
      clearTimeout(skelTimer);
    }
    if (tok !== state.openTok) return;
    const rowBackend = data.backend || state.sessions.find((s) => s.id === id)?.backend || sidBackend(id);
    const knownModel = sessionModels.get(id);
    const model = knownModel || state.lastAcpModel[rowBackend] || defaultAcpModel(rowBackend) || "";
    const envChanged = state.env !== rowBackend;
    setBackend(rowBackend, model, false);
    const resolvedCwd = cwd || state.sessions.find((s) => s.id === id)?.cwd || state.cwd;
    Object.assign(state, { sessionId: id, cwd: resolvedCwd, branch: branch || null, turns: 0, cost: 0 });
    if (envChanged) redrawSessions();
    if (unread.has(id)) { unread.delete(id); saveUnread(); }
    const run = runs.get(id);
    state.pendingSyncLoad = got409 && !run;
    if (run || got409) setContext(null);
    else loadContext(id);
    wrap.innerHTML = "";
    if (typeof resetReviewCards === "function") resetReviewCards();
    state.opening = true;
    openToolMap = new Map();
    try {
      const evs = Array.isArray(data.events) ? data.events : [];
      renderAcpEvents(evs, data.start ?? 0);
      if (run) for (const e of run.events) show(e);
      else if (got409) wrap.innerHTML = SKEL_HTML;
      else if (!evs.length) emptyView();
      flushMarkdown(true);
    } finally {
      state.opening = false;
      openToolMap = null;
    }
    if (typeof loadReviewCards === "function") loadReviewCards(id, tok);
    state.paging = { sid: id, cwd: resolvedCwd, isAcp: true, nextBefore: data.start ?? 0, hasMore: !!data.hasMore, total: data.total ?? 0, loading: false, loadedOlder: false };
    renderOlderBar();
    render(); scroll(true);
    Plugins.emit("session", { sid: state.sessionId, cwd: state.cwd });
    return;
  }

  const runBefore = runs.get(id)?.before;
  let data;
  try {
    const qs = `?limit=${PAGE_SIZE}${runBefore != null ? "&before=" + runBefore : ""}`;
    data = await getJson("/sessions/" + encodeURIComponent(id) + qs, { signal: sig });
  } catch (err) {
    if (err?.name === "AbortError") return;
    clearTimeout(skelTimer);
    throw err;
  } finally {
    clearTimeout(skelTimer);
  }
  if (tok !== state.openTok) return; // another session was opened meanwhile
  const msgs = Array.isArray(data) ? data : (Array.isArray(data.items) ? data.items : []);
  setBackend(targetEnv);
  Object.assign(state, { sessionId: id, cwd, branch: branch || null, turns: 0, cost: 0 });
  state.followLastAt = null;
  state.followModel = null;
  noteFollowItems(msgs);
  if (unread.has(id)) { unread.delete(id); saveUnread(); }
  const run = runs.get(id);
  if (run) setContext(null);
  else loadContext(id);
  wrap.innerHTML = "";
  if (typeof resetReviewCards === "function") resetReviewCards();
  state.opening = true;
  openToolMap = new Map();
  try {
    renderClaudeMessages(msgs, { base: Array.isArray(data) ? 0 : (data.start ?? 0) });
    if (run) for (const e of run.events) show(e);
    else if (!msgs.length) emptyView();
    flushMarkdown(true);
  } finally {
    state.opening = false;
    openToolMap = null;
  }
  if (typeof loadReviewCards === "function") loadReviewCards(id, tok);
  state.paging = {
    sid: id, cwd, isAcp: false,
    nextBefore: Array.isArray(data) ? 0 : (data.start ?? 0),
    hasMore: Array.isArray(data) ? false : !!data.hasMore,
    total: Array.isArray(data) ? msgs.length : (data.total ?? msgs.length),
    loading: false, loadedOlder: false,
  };
  renderOlderBar();
  render(); scroll(true);
  Plugins.emit("session", { sid: state.sessionId, cwd: state.cwd });
  if (followWanted()) startFollow();
}

// ---------- session "⋯" menu ----------
let menuEl = null;
// Desktop: float next to the ⋯ button. Mobile: CSS turns the menu into a bottom sheet, so leave it unpositioned.
function placeMenu(btn) {
  if (!matchMedia("(min-width: 761px)").matches) return;
  const b = btn.getBoundingClientRect();
  menuEl.style.left = Math.min(b.right + 6, innerWidth - menuEl.offsetWidth - 8) + "px";
  menuEl.style.top = Math.min(b.top, innerHeight - menuEl.offsetHeight - 8) + "px";
}
const closeMenu = () => { menuEl?.remove(); menuEl = null; document.querySelectorAll(".more.on").forEach((b) => b.classList.remove("on")); };
const sessAct = async (id, action, body) => {
  const r = await post(`/sessions/${encodeURIComponent(id)}/${action}`, body);
  const j = await r.json();
  if (!r.ok) { alert(j.error); throw new Error(j.error); }
  return j;
};
function openMenu(row, btn) {
  const reopen = menuEl && btn.classList.contains("on");
  closeMenu();
  if (reopen) return;
  const id = row.dataset.id, s = state.sessions.find((x) => x.id === id) ?? {};
  const acp = isAcpSid(id);
  const running = runs.has(id);
  const items = acp
    ? [
        ["open", "Open in", ">"], ["continue", "Continue in", "›"], ["select", "Select", "S"], ["steps", "Agent steps", "V"], null,
        ["delete", "Delete", "D", "danger"],
      ]
    : [
        ["open", "Open in", ">"], ["pin", s.pinned ? "Unpin" : "Pin", "P"], null,
        ["rename", "Rename", "R"], ["fork", "Fork", "F"], ["continue", "Continue in", "›"], ["select", "Select", "S"],
        ["nest", "Nest under", "N"], ...(s.parent ? [["top", "Move to top level", "T"]] : []), ["steps", "Agent steps", "V"], null,
        ["archive", "Archive", "A"], ["delete", "Delete", "D", "danger"],
      ];
  menuEl = document.createElement("div");
  menuEl.className = "menu";
  menuEl.innerHTML = items.map((i) => i ? `<div class="mi ${i[3] ?? ""}" data-k="${i[0]}"><span>${i[1]}</span><kbd>${i[2]}</kbd></div>` : "<hr>").join("");
  document.body.append(menuEl);
  btn.classList.add("on");
  placeMenu(btn);
  const run = async (k) => {
    closeMenu();
    try {
      if (k === "open") return showOpenSub(row, btn);
      if (k === "continue") return showContinueSub(row, btn);
      if (k === "select") return startSelect(row.closest(".proj").dataset.cwd, id);
      if (k === "nest") return showNestSub(row, btn);
      if (k === "steps") return showStepsSub(row, btn);
      if (k === "top") await sessAct(id, "nest", { parent: null });
      if (["rename", "archive", "delete"].includes(k) && running) return alert("This session is running a turn.");
      if (k === "pin") await sessAct(id, "pin", { pinned: !s.pinned });
      else if (k === "rename") return startRename(row);
      else if (k === "fork") { const f = await sessAct(id, "fork"); await loadSessions(); await openSession(f.sessionId, row.dataset.cwd, row.dataset.branch); return; }
      else if (k === "archive") await sessAct(id, "archive");
      else if (k === "delete") {
        const label = s.title || row.querySelector(".t")?.textContent.trim() || "(untitled)";
        if (!confirm(`Delete "${label}"? This cannot be undone.`)) return;
        await sessAct(id, "delete");
      }
      if ((k === "archive" || k === "delete") && state.sessionId === id) await newSession(freshCwd());
      await loadSessions();
    } catch {}
  };
  menuEl.addEventListener("click", (e) => { const mi = e.target.closest(".mi"); if (mi) run(mi.dataset.k); });
  menuEl._run = run; menuEl._id = id; menuEl._acp = acp;
}
function showOpenSub(row, btn) {
  const id = row.dataset.id;
  menuEl = document.createElement("div");
  menuEl.className = "menu";
  menuEl.innerHTML = [["window", "New window", "1"], ["code", "VS Code", "2"], ["files", "File manager", "3"], ["terminal", "Terminal", "4"]]
    .map((i) => `<div class="mi" data-k="${i[0]}"><span>${i[1]}</span><kbd>${i[2]}</kbd></div>`).join("");
  document.body.append(menuEl);
  placeMenu(btn);
  const run = async (k) => {
    closeMenu();
    if (k === "window") return void window.open(`/?session=${encodeURIComponent(id)}`, "_blank");
    try { await sessAct(id, "open", { app: k, cwd: row.dataset.cwd }); } catch {}
  };
  menuEl.addEventListener("click", (e) => { const mi = e.target.closest(".mi"); if (mi) run(mi.dataset.k); });
  menuEl._subRun = run;
}
function showStepsSub(row, btn) {
  const id = row.dataset.id, own = stepsBySid[id] ?? "";
  menuEl = document.createElement("div");
  menuEl.className = "menu";
  menuEl.innerHTML = [["", `App default (${STEP_MODES[stepsDefault]})`], ...Object.entries(STEP_MODES)]
    .map(([k, l], i) => `<div class="mi${k === own ? " sel" : ""}" data-k="${k}"><span>${l}</span><kbd>${i + 1}</kbd></div>`).join("");
  document.body.append(menuEl);
  placeMenu(btn);
  menuEl.addEventListener("click", (e) => {
    const mi = e.target.closest(".mi");
    if (mi) { closeMenu(); setSessionSteps(id, mi.dataset.k); }
  });
  menuEl._digits = true;
}
function continueTargetOff(env, cwd) {
  return env !== "claude" && state.backends?.[env]?.available === false;
}
function shortTitle(t) {
  return t.length > 14 ? t.slice(0, 13).trimEnd() + "…" : t;
}
function showHandoffChip(title, source, count) {
  const box = $("handoffChip");
  if (!box) return;
  box.innerHTML = `<span class="handoff-chip"><span class="hc-text">↪ from <b>${esc(title)}</b> · ${esc(ENV_LABEL[source])} · ${count} messages</span><button type="button" class="x" aria-label="Clear handoff prompt">×</button></span>`;
  box.hidden = false;
}
function hideHandoffChip() {
  const box = $("handoffChip");
  if (!box) return;
  box.hidden = true;
  box.innerHTML = "";
}
$("handoffChip")?.addEventListener("click", (e) => {
  if (!e.target.closest(".x")) return;
  $("prompt").value = "";
  $("prompt").dispatchEvent(new Event("input", { bubbles: true }));
  hideHandoffChip();
});
$("form")?.addEventListener("submit", () => { if ($("prompt").value.trim() || images.length) hideHandoffChip(); });
async function continueIn(row, env) {
  const id = row.dataset.id, cwd = row.dataset.cwd, source = sidBackend(id);
  if (continueTargetOff(env, cwd)) return;
  const s = state.sessions.find((x) => x.id === id) ?? {};
  const title = s.title || row.querySelector(".t")?.textContent.trim() || "(untitled)";
  let res;
  try {
    const r = await post(`/sessions/${encodeURIComponent(id)}/handoff`, { to: env, title, cwd });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || "Export failed.");
    res = j;
  } catch (err) {
    toast(`Export failed: ${err.message || err}`);
    return;
  }
  try {
    await switchEnv(env);
    await newSession(res.cwd);
    closeNav();
  } catch (err) {
    toast(`Could not continue in ${ENV_LABEL[env]}: ${err.message || err} The source session is unchanged.`);
    return;
  }
  $("prompt").value = res.prompt;
  $("prompt").dispatchEvent(new Event("input", { bubbles: true }));
  showHandoffChip(title, source, res.count);
  $("prompt").focus();
}
function showContinueSub(row, btn) {
  const id = row.dataset.id, source = sidBackend(id), cwd = row.dataset.cwd;
  const s = state.sessions.find((x) => x.id === id) ?? {};
  const title = s.title || row.querySelector(".t")?.textContent.trim() || "(untitled)";
  const targets = ["claude", "agy"].filter((e) => e !== source);
  const offs = targets.map((env) => continueTargetOff(env, cwd));
  menuEl = document.createElement("div");
  menuEl.className = "menu";
  menuEl.innerHTML =
    `<div class="head"><span class="bk">‹ </span>Continue "${esc(shortTitle(title))}" in</div>` +
    targets.map((env, i) => `<div class="mi${offs[i] ? " off" : ""}" data-k="${env}"${offs[i] ? ' aria-disabled="true"' : ""}><span class="lft"><span class="envdot ${env}"></span>${esc(ENV_LABEL[env])}</span><kbd>${i + 1}</kbd></div>`).join("");
  document.body.append(menuEl);
  placeMenu(btn);
  const run = async (env) => {
    const i = targets.indexOf(env);
    if (i < 0 || offs[i]) return;
    closeMenu();
    await continueIn(row, env);
  };
  menuEl.addEventListener("click", (e) => {
    if (e.target.closest(".head")) { closeMenu(); openMenu(row, btn); return; }
    const mi = e.target.closest(".mi");
    if (mi) run(mi.dataset.k);
  });
  menuEl._contRun = (k) => { const env = targets[Number(k) - 1]; if (env) run(env); };
}
function showNestSub(row, btn) {
  const id = row.dataset.id, envList = state.sessions.filter((s) => matchesEnv(s)), ids = new Set(envList.map((s) => s.id));
  const me = envList.find((s) => s.id === id);
  if (!me) return;
  const near = (s) => groupKey(s) === groupKey(me);
  const pool = envList.filter((s) => s.id !== id && s.id !== me.parent && !isNested(s, ids)).sort((a, b) => near(b) - near(a));
  menuEl = document.createElement("div");
  menuEl.className = "menu npick";
  menuEl.innerHTML = `<div class="head"><span class="bk">‹ </span>Nest "${esc(shortTitle(me.title || "(untitled)"))}" under</div>` +
    `<input type="text" placeholder="Search sessions" aria-label="Search sessions" autocomplete="off"><div class="list"></div>`;
  const inp = menuEl.querySelector("input"), list = menuEl.querySelector(".list");
  let hits = [], at = 0;
  const paint = () => {
    const q = inp.value.trim().toLowerCase();
    hits = pool.filter((s) => `${s.title} ${base(groupKey(s))}`.toLowerCase().includes(q)).slice(0, 50);
    at = Math.max(0, Math.min(at, hits.length - 1));
    list.innerHTML = hits.map((s, i) => `<div class="mi${i === at ? " sel" : ""}" data-id="${esc(s.id)}"><span>${esc(s.title || "(untitled)")}</span><small>${esc(base(groupKey(s)))} · ${ago(s.lastModified)}</small></div>`).join("")
      || `<div class="none">No session matches.</div>`;
  };
  const pick = async (parent) => {
    closeMenu();
    try { await sessAct(id, "nest", { parent }); } catch { return; }
    setFolded(parent, false); // show where it went
    await loadSessions();
  };
  inp.addEventListener("input", () => { at = 0; paint(); });
  inp.addEventListener("keydown", (e) => {
    if (e.key === "Escape") return; // closes the menu, handled below
    e.stopPropagation();
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      at += e.key === "ArrowDown" ? 1 : -1;
      paint();
      list.querySelector(".sel")?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && !e.isComposing && hits[at]) { e.preventDefault(); pick(hits[at].id); }
  });
  menuEl.addEventListener("click", (e) => {
    if (e.target.closest(".head")) { closeMenu(); openMenu(row, btn); return; }
    const mi = e.target.closest(".mi");
    if (mi) pick(mi.dataset.id);
  });
  paint();
  document.body.append(menuEl);
  placeMenu(btn);
  inp.focus();
}
function startRename(row) {
  const t = row.querySelector(".t"), old = t.textContent.trim();
  const inp = document.createElement("input");
  inp.className = "rn"; inp.value = old; t.replaceChildren(inp); inp.focus(); inp.select();
  let done = false;
  const finish = async (ok) => {
    if (done) return; done = true;
    const v = inp.value.trim();
    if (ok && v && v !== old) { try { await sessAct(row.dataset.id, "rename", { title: v }); } catch {} }
    await loadSessions();
  };
  inp.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") finish(true); else if (e.key === "Escape") finish(false); });
  inp.addEventListener("blur", () => finish(true));
}
document.addEventListener("mousedown", (e) => { if (menuEl && (e.target === menuEl || !e.target.closest(".menu, .more"))) closeMenu(); }); // menuEl itself = the sheet backdrop
document.addEventListener("keydown", (e) => {
  if (!menuEl || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "Escape") return closeMenu();
  const k = e.key.toLowerCase();
  if (menuEl._subRun) { const m = { 1: "window", 2: "code", 3: "files", 4: "terminal" }[k]; if (m) menuEl._subRun(m); return; }
  if (menuEl._digits) { menuEl.querySelectorAll(".mi")[+k - 1]?.click(); return; }
  if (menuEl._contRun) { if (k === "1" || k === "2") { e.preventDefault(); menuEl._contRun(k); } return; }
  if (!menuEl._run) return; // the Nest under picker: letters belong to its search box
  const m = (menuEl._acp ? { s: "select", d: "delete", c: "continue", v: "steps" } : { p: "pin", r: "rename", f: "fork", s: "select", a: "archive", d: "delete", c: "continue", n: "nest", v: "steps", ...(menuEl.querySelector('[data-k="top"]') && { t: "top" }) })[k];
  if (m) { e.preventDefault(); menuEl._run(m); }
});
$("newBtn").addEventListener("click", () => { closeNav(); newSession(freshCwd()); });
$("hNew").addEventListener("click", () => newSession(freshCwd()));
// A browser tab keeps Ctrl+N for itself (only the installed app window passes it on), so Ctrl+Shift+O works everywhere.
if (!matchMedia("(display-mode: standalone)").matches) $("newBtn").querySelector("kbd").textContent = "Ctrl Shift O";
addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== (e.shiftKey ? "o" : "n")) return;
  if (document.querySelector("dialog[open]")) return;
  e.preventDefault();
  closeMenu();
  $("newBtn").click();
});
const closeNav = () => document.body.classList.remove("nav");
$("menuBtn").addEventListener("click", () => document.body.classList.toggle("nav"));
$("scrim").addEventListener("click", closeNav);
