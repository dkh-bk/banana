// Git tools: the History view of an open file in the Files panel. Classic script: shares globals with the other public/js files; load order is in index.html.
// ---------- File history (Files panel) ----------
let histView = null; // the list currently shown: { cwd, file, commits, more }
const histStale = (v) => histView !== v || FP.cwd !== v.cwd || FP.active !== v.file || !FP.hist.has(v.file);

function histRow(c) {
  const when = new Date(c.at * 1000).toLocaleString();
  const add = c.add == null ? "" : `<b>+${c.add}</b>`;
  const del = c.del == null ? "" : `${add ? " " : ""}<i>\u2212${c.del}</i>`;
  return `<div class="hc"><button type="button" class="hrow" data-sha="${esc(c.sha)}" data-path="${esc(c.path)}" aria-expanded="false">`
    + `<span class="hs" title="${esc(c.subject)}">${esc(c.subject)}</span>`
    + `<span class="hn mono">${add}${del}</span>`
    + `<span class="hm" title="${esc(when)}">${esc(c.author)}, ${ago(c.at * 1000)} ago</span>`
    + `<span class="hm mono" title="${esc(c.sha)}">${esc(c.sha.slice(0, 7))}</span></button></div>`;
}

// Called by renderCode while `p` is in FP.hist: fills #fCode with the commits of the file.
function renderHistory(p) {
  const box = $("fCode"), v = { cwd: FP.cwd, file: p, commits: [], more: false };
  histView = v;
  box.innerHTML = '<div class="fhist"><div class="fnote">Loading…</div></div>';
  getJson("/git/log" + fqs({ path: p, skip: 0 })).then((j) => {
    if (histStale(v)) return;
    if (j.repo === false) { box.innerHTML = '<div class="fhist"><div class="fnote">This file is not in a git repository.</div></div>'; return; }
    v.commits = j.commits; v.more = j.more;
    box.innerHTML = '<div class="fhist">' + v.commits.map(histRow).join("")
      + (v.more ? '<div class="hmore"><button type="button" class="fbtn">Load more</button></div>' : "")
      + (v.commits.length ? "" : '<div class="fnote">No commits for this file yet.</div>') + "</div>";
  }, (err) => {
    if (histStale(v)) return;
    box.innerHTML = `<div class="fhist"><div class="fnote">${esc(err.message)}</div></div>`;
  });
}

async function toggleDiff(row, v) {
  const on = row.getAttribute("aria-expanded") !== "true";
  row.setAttribute("aria-expanded", on ? "true" : "false");
  row._tok = (row._tok || 0) + 1;
  const tok = row._tok;
  row.nextElementSibling?.remove();
  if (!on) return;
  const box = document.createElement("div");
  box.className = "hdiff mono";
  box.innerHTML = '<div class="h">Loading…</div>';
  row.after(box);
  try {
    const j = await getJson("/git/diff" + fqs({ path: v.file, sha: row.dataset.sha, at: row.dataset.path }));
    if (histStale(v) || row._tok !== tok || !box.isConnected) return;
    if (!j.patch) { box.innerHTML = '<div class="h">No text changes to show.</div>'; return; }
    box.innerHTML = j.patch.replace(/\n$/, "").split("\n").map((l) => `<div class="${l[0] === "+" ? "a" : l[0] === "-" ? "d" : l[0] === "@" ? "h" : ""}">${esc(l)}</div>`).join("")
      + (j.truncated ? '<div class="h">Diff cut at 200 KB.</div>' : "");
  } catch (err) {
    if (histStale(v) || row._tok !== tok || !box.isConnected) return;
    box.innerHTML = `<div>${esc(err.message)}</div>`;
  }
}

$("fCode").addEventListener("click", async (e) => {
  const box = $("fCode"), v = histView;
  if (!v || !e.target.closest(".fhist")) return;
  const btn = e.target.closest(".hmore button");
  if (btn) {
    btn.disabled = true;
    try {
      const j = await getJson("/git/log" + fqs({ path: v.file, skip: v.commits.length }));
      if (histStale(v) || !btn.isConnected) return;
      v.commits.push(...j.commits); v.more = j.more;
      box.querySelector(".hmore")?.remove();
      box.querySelector(".fhist").insertAdjacentHTML("beforeend", j.commits.map(histRow).join("")
        + (v.more ? '<div class="hmore"><button type="button" class="fbtn">Load more</button></div>' : ""));
    } catch (err) {
      if (histStale(v) || !btn.isConnected) return;
      btn.disabled = false;
      btn.closest(".hmore").textContent = err.message;
    }
    return;
  }
  const row = e.target.closest(".hrow");
  if (row) toggleDiff(row, v);
});

// ---------- Branch switch (header pill) ----------
let branchPair = null;

// Asks /dirs for the real branch of the session folder; an error leaves the pill as it is.
function syncBranch(force) {
  if (!state.cwd) return;
  const pair = `${state.sessionId ?? ""}\0${state.cwd}`;
  if (!force && branchPair === pair) return;
  branchPair = pair;
  const cwd = state.cwd;
  getJson("/dirs?" + new URLSearchParams({ path: cwd })).then((j) => {
    if (state.cwd !== cwd) return;
    state.branch = j.branch || null;
    render();
  }).catch(() => {});
}

function placeBranchMenu() {
  if (!menuEl || !matchMedia("(min-width: 761px)").matches) return;
  const b = $("hBranch").getBoundingClientRect();
  menuEl.style.left = Math.max(8, Math.min(b.left, innerWidth - menuEl.offsetWidth - 8)) + "px";
  menuEl.style.top = Math.max(8, Math.min(b.bottom + 6, innerHeight - menuEl.offsetHeight - 8)) + "px";
}

function openBranchMenu() {
  const btn = $("hBranch");
  const shut = () => { closeMenu(); btn.setAttribute("aria-expanded", "false"); };
  if (menuEl && btn.classList.contains("on")) return shut();
  closeMenu();
  const cwd = state.cwd;
  if (!cwd) return;
  const m = menuEl = document.createElement("div");
  m.className = "menu bmenu";
  m.innerHTML = '<input placeholder="Filter branches…" aria-label="Filter branches" autocomplete="off" spellcheck="false">'
    + '<div class="bnote" role="status" hidden></div><div class="blist"><div class="bnote">Loading…</div></div>';
  document.body.append(m);
  const inp = m.querySelector("input"), note = m.querySelector(".bnote"), list = m.querySelector(".blist");
  btn.classList.add("on");
  btn.setAttribute("aria-expanded", "true");
  placeBranchMenu();
  inp.focus();
  let data = null, busy = false;
  const setNote = (t, err) => { note.hidden = !t; note.textContent = t || ""; note.classList.toggle("err", !!err); };
  const enabled = () => [...list.querySelectorAll(".brow:not(:disabled)")];
  const paint = () => {
    if (!data) return;
    const q = inp.value.trim().toLowerCase();
    const rows = data.branches.filter((b) => b.name.toLowerCase().includes(q));
    const off = !!data.blocked || busy;
    list.innerHTML = rows.map((b) => {
      const dis = off || b.name === data.current || b.worktree;
      return `<button type="button" class="brow" data-b="${esc(b.name)}"${dis ? " disabled" : ""}>`
        + `<span class="ck">${b.name === data.current ? "\u2713" : ""}</span>`
        + `<span class="nm mono">${esc(b.name)}</span>`
        + `<span class="ago">${b.worktree ? "open in another worktree" : esc(ago(b.at * 1000) + " ago")}</span></button>`;
    }).join("") || '<div class="bnote">No branch matches.</div>';
  };
  inp.addEventListener("input", paint);
  m.addEventListener("keydown", (e) => {
    e.stopPropagation(); // typed keys must not answer a permission card or stop the agent
    if (e.key === "Escape") { e.preventDefault(); shut(); btn.focus(); }
    else if (e.key === "Enter" && e.target === inp) {
      const rows = enabled(); if (rows.length === 1) { e.preventDefault(); rows[0].click(); }
    }
  });
  m.addEventListener("click", async (e) => {
    const row = e.target.closest(".brow");
    if (!row || row.disabled || busy) return;
    busy = true;
    for (const r of list.querySelectorAll(".brow")) r.disabled = true;
    setNote("");
    try {
      const r = await post("/git/switch", { cwd, branch: row.dataset.b });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { if (menuEl === m) { setNote(j.error || "Switch failed.", true); busy = false; paint(); } return; }
      if (state.cwd === cwd) {
        state.branch = j.branch;
        render();
        shut();
        const p = FP.active, wasHist = !!p && FP.hist.has(p);
        FP.hist.clear();
        if (wasHist && FP.cache.get(p)) renderCode(p, FP.cache.get(p));
        refreshFiles();
      } else shut();
    } catch (err) {
      if (menuEl === m) { setNote(err.message, true); busy = false; paint(); }
    }
  });
  getJson("/git/branches?" + new URLSearchParams({ cwd })).then((d) => {
    if (menuEl !== m) return;
    if (state.cwd !== cwd) return shut();
    data = d;
    if (d.blocked === "busy") setNote("An agent is working in this folder. Wait for it to finish to switch branch.");
    else if (d.blocked === "self") setNote(`${AGENT_NAME} runs from this folder, so switching is off here.`);
    paint();
    placeBranchMenu();
  }, (err) => {
    if (menuEl !== m) return;
    list.innerHTML = "";
    setNote(err.message, true);
  });
}
$("hBranch").addEventListener("click", openBranchMenu);
document.addEventListener("mousedown", () => { if (!menuEl?.classList.contains("bmenu")) $("hBranch").setAttribute("aria-expanded", "false"); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !menuEl?.classList.contains("bmenu")) $("hBranch").setAttribute("aria-expanded", "false"); });
