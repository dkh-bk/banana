// project popover, folder dialog, model + effort popover. Classic script: shares globals with the other public/js files; load order is in index.html.
// ---------- project popover + folder dialog ----------
$("projBtn").addEventListener("click", () => {
  const pop = $("projPop");
  if (!pop.hidden) return (pop.hidden = true);
  if ($("usagePop")) $("usagePop").hidden = true;
  if ($("ctxPop")) $("ctxPop").hidden = true;
  const recent = [...new Set(state.sessions.map((s) => s.cwd))].slice(0, 8);
  pop.innerHTML = `<div class="label">Recent</div>` +
    recent.map((p) => `<div class="item" data-path="${esc(p)}"><span>${esc(base(p))}</span><small>${esc(tilde(p))}</small></div>`).join("") +
    `<hr><div class="item" data-browse="1"><span>${icon("folder-open")} Open folder…</span></div>`;
  pop.hidden = false;
});
$("projPop").addEventListener("click", (e) => {
  const item = e.target.closest(".item");
  if (!item) return void (e.target === e.currentTarget && ($("projPop").hidden = true)); // sheet backdrop
  $("projPop").hidden = true;
  if (item.dataset.browse) openDir(state.cwd || state.home);
  else newSession(item.dataset.path);
});
// composedPath, not closest: a click inside a popover may re-render it and detach the target.
addEventListener("click", (e) => {
  if (!e.composedPath().some((n) => n.classList?.contains("popwrap"))) {
    $("projPop").hidden = $("modelPop").hidden = true;
    if ($("usagePop")) $("usagePop").hidden = true;
    if ($("ctxPop")) $("ctxPop").hidden = true;
  }
});

// ---------- model + effort popover ----------
const MODEL_INFO = { opus: ["Opus 5.6", "Default"], sonnet: ["Sonnet 5.6"], "claude-fable-5-2": ["Fable 5.2", "ⓘ Requires usage credits"], haiku: ["Haiku 5.5"] };
const EFFORT_INFO = { low: ["Low"], medium: ["Medium", "Recommended"], high: ["High"], xhigh: ["Extra"], max: ["Max", "⚠ 3.5× or more usage", "warn"] };
let modelMenuEffort = false;
function modelMenu(effortView) {
  modelMenuEffort = !!effortView;
  const m = $("model").value, ef = $("effort").value;
  const row = (k, [label, note, cls], on, key = "") =>
    `<div class="item mi${on ? " on" : ""}" data-k="${k}"><span class="mleft">${label}${note ? ` <em class="${cls ?? ""}">${note}</em>` : ""}</span><span class="mright">${on ? `<span class="sr-only">✓</span>${icon("check")}` : key}</span></div>`;

  if (effortView) {
    $("modelPop").innerHTML =
      `<div class="note">Higher effort means more thorough responses, but takes longer and uses your limits faster.</div>` +
      Object.entries(EFFORT_INFO).map(([k, v]) => row("e:" + k, v, k === ef)).join("");
    $("modelPop").hidden = false;
    return;
  }

  let html = "";
  let needRefetch = false;

  if (state.env === "claude") {
    html = Object.entries(MODEL_INFO).map(([k, v], i) => row("m:" + k, v, k === m, i + 1)).join("") +
      `<hr><div class="item mi" data-k="effort"><span class="mleft">Effort</span><span class="mright">${EFFORT_INFO[ef][0]} ›</span></div>`;
  } else if (state.env === "agy") {
    const models = state.backends?.agy?.models || [];
    if (!models.length) {
      needRefetch = true;
      html += `<div class="note">loading…</div>`;
    } else {
      const regular = models.filter((x) => !x.id.toLowerCase().includes("claude"));
      const viaClaude = models.filter((x) => x.id.toLowerCase().includes("claude"));
      const renderAgyRow = (x, smallPool) => {
        const on = state.acpModel === x.id;
        return `<div class="item mi${on ? " agy-on" : ""}" data-k="acp:agy:${esc(x.id)}"><span class="mleft">${esc(x.name)}${smallPool ? ` <em class="tag-amber">small pool</em>` : ""}</span><span class="mright">${on ? `<span class="sr-only">✓</span>${icon("check")}` : ""}</span></div>`;
      };
      html += regular.map((x) => renderAgyRow(x, false)).join("");
      if (viaClaude.length) {
        html += `<div class="mpop-sub">Claude via agy · small pool</div>` + viaClaude.map((x) => renderAgyRow(x, true)).join("");
      }
    }
    html += `<hr><div class="note">No thinking level on this backend</div>`;
  } else if (state.env === "go") {
    const models = Array.isArray(state.backends?.go?.models) ? state.backends.go.models : [];
    const def = state.backends?.go?.defaultModel || GO_DEFAULT_MODEL;
    if (!models.length) {
      needRefetch = true;
      html += `<div class="note">loading…</div>`;
    } else {
      const vendorOf = (id) => id.split("-")[0];
      const groups = new Map();
      for (const id of models) {
        const v = vendorOf(id);
        if (!groups.has(v)) groups.set(v, []);
        groups.get(v).push(id);
      }
      const defVendor = vendorOf(def);
      const vendors = [...groups.keys()].sort((a, b) => (a === defVendor ? 0 : 1) - (b === defVendor ? 0 : 1));
      for (const v of vendors) {
        const list = groups.get(v).slice().sort((a, b) => (a === def ? 0 : 1) - (b === def ? 0 : 1));
        html += `<div class="mpop-sub">${esc(v)}</div>` + list.map((id) => {
          const on = state.acpModel === id;
          return `<div class="item mi${on ? " go-on" : ""}" data-k="acp:go:${esc(id)}"><span class="mleft">${esc(id)}${id === def ? ` <em class="mpop-def">default</em>` : ""}</span><span class="mright">${on ? `<span class="sr-only">✓</span>${icon("check")}` : ""}</span></div>`;
        }).join("");
      }
      html += `<hr><div class="item mi" data-k="effort"><span class="mleft">Effort</span><span class="mright">${EFFORT_INFO[ef][0]} ›</span></div>`;
    }
  }

  $("modelPop").innerHTML = html;
  $("modelPop").hidden = false;

  if (needRefetch && typeof loadSessions === "function") {
    loadSessions().then(() => {
      if (!$("modelPop").hidden && !modelMenuEffort) modelMenu(false);
    }).catch(() => {});
  }
}
$("modelBtn").addEventListener("click", () => {
  if ($("usagePop")) $("usagePop").hidden = true;
  if ($("ctxPop")) $("ctxPop").hidden = true;
  $("modelPop").hidden ? modelMenu(false) : ($("modelPop").hidden = true);
});
$("modelPop").addEventListener("click", (e) => {
  const item = e.target.closest("[data-k]");
  if (!item) return void (e.target === e.currentTarget && ($("modelPop").hidden = true)); // sheet backdrop
  if (item.classList.contains("locked") || item.getAttribute("aria-disabled") === "true") return;
  const k = item.dataset.k;
  if (k === "effort") return modelMenu(true);
  if (k.startsWith("e:")) {
    $("effort").value = k.slice(2);
    if (state.backend === "claude" || state.backend === "go") state.lastEffort[state.backend] = $("effort").value;
    $("modelPop").hidden = true;
    return render();
  }
  if (k.startsWith("m:")) {
    $("model").value = k.slice(2);
    $("modelPop").hidden = true;
    return render();
  }
  if (k.startsWith("acp:")) {
    const rest = k.slice(4);
    const sep = rest.indexOf(":");
    const b = rest.slice(0, sep), modelId = rest.slice(sep + 1);
    state.acpModel = modelId;
    state.lastAcpModel[b] = modelId;
    $("modelPop").hidden = true;
    return render();
  }
});
addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!$("modelPop").hidden) return ($("modelPop").hidden = true);
    if ($("usagePop") && !$("usagePop").hidden) return ($("usagePop").hidden = true);
    if ($("ctxPop") && !$("ctxPop").hidden) return ($("ctxPop").hidden = true);
  }
  if ($("modelPop").hidden || modelMenuEffort || state.env !== "claude") return;
  const k = Object.keys(MODEL_INFO)[Number(e.key) - 1];
  if (k) {
    e.preventDefault();
    $("model").value = k;
    $("modelPop").hidden = true;
    render();
  }
});

let dirPath = "";
async function openDir(path) {
  let d;
  try { d = await getJson("/dirs?path=" + encodeURIComponent(path)); } catch (e) { return alert(e.message); }
  dirPath = d.path;
  const rel = d.path.slice(state.home.length).split("/").filter(Boolean);
  $("crumbs").innerHTML = `<button data-go="${esc(state.home)}">~</button>` +
    rel.map((p, i) => `/<button data-go="${esc(state.home + "/" + rel.slice(0, i + 1).join("/"))}">${esc(p)}</button>`).join("");
  $("dirs").innerHTML = (d.parent ? `<div data-go="${esc(d.parent)}">${icon("folder")} ..</div>` : "") +
    (d.dirs.length ? d.dirs.map((n) => `<div data-go="${esc(d.path + "/" + n)}">${icon("folder")} ${esc(n)}</div>`).join("") : `<div class="none">No subfolders</div>`);
  $("dirInfo").textContent = tilde(d.path) + (d.branch ? `  ⎇ ${d.branch}` : "");
  if (!$("dirDlg").open) $("dirDlg").showModal();
}
for (const id of ["crumbs", "dirs"])
  $(id).addEventListener("click", (e) => { const go = e.target.closest("[data-go]")?.dataset.go; if (go) openDir(go); });
$("dirCancel").addEventListener("click", () => $("dirDlg").close());
$("dirOpen").addEventListener("click", () => { $("dirDlg").close(); newSession(dirPath).then(loadSessions); });
