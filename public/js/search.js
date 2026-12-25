// Ctrl+K session search. Classic script: shares globals with the other public/js files; load order is in index.html.
// ---------- Ctrl+K: search sessions (titles, project, branch; accent-insensitive) ----------
const fold = (t) => String(t ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
const when = (ms) => {
  const d = Date.now() - ms, H = 3600e3, D = 24 * H;
  return d < H ? "Past hour" : new Date(ms).toDateString() === new Date().toDateString() ? "Today"
    : d < 2 * D ? "Yesterday" : d < 7 * D ? "Past week" : d < 31 * D ? "Past month" : d < 365 * D ? "Past year" : "Older";
};
// highlight matches in the folded text; fold keeps one char per char for Vietnamese, so indexes map back
function hl(text, words) {
  const f = fold(text); if (f.length !== text.length || !words.length) return esc(text);
  const on = new Array(text.length).fill(false);
  for (const w of words) for (let i = f.indexOf(w); i >= 0; i = f.indexOf(w, i + 1)) on.fill(true, i, i + w.length);
  let out = "", open = false;
  for (let i = 0; i < text.length; i++) {
    if (on[i] !== open) { out += on[i] ? "<mark>" : "</mark>"; open = on[i]; }
    out += esc(text[i]);
  }
  return out + (open ? "</mark>" : "");
}
let sqHits = [], sqSel = 0;
function renderSearch() {
  const words = fold($("sq").value).split(/\s+/).filter(Boolean);
  sqHits = [...state.sessions].filter((s) => matchesEnv(s)).sort((a, b) => b.lastModified - a.lastModified).filter((s) => {
    const hay = fold(`${s.title || "(untitled)"} ${base(s.cwd)} ${s.branch ?? ""}`);
    return words.every((w) => hay.includes(w));
  }).slice(0, 100);
  sqSel = Math.min(sqSel, Math.max(0, sqHits.length - 1));
  $("sqList").innerHTML = sqHits.length ? sqHits.map((s, i) => `<div class="sr${i === sqSel ? " sel" : ""}" data-i="${i}">
      <span class="ic">&lt;/&gt;</span><span class="tt">${s.pinned ? `${icon("pin", 12)} ` : ""}${hl(s.title || "(untitled)", words)}</span>
      <span class="pj" title="${esc(tilde(s.cwd))}">${hl(base(s.cwd), words)}</span><span class="tm">${when(s.lastModified)}</span></div>`).join("")
    : `<div class="none">No sessions match.</div>`;
}
function moveSel(i) {
  if (!sqHits.length) return;
  sqSel = (i + sqHits.length) % sqHits.length;
  $("sqList").querySelectorAll(".sr").forEach((el, j) => el.classList.toggle("sel", j === sqSel));
  $("sqList").children[sqSel]?.scrollIntoView({ block: "nearest" });
}
function pickSearch(i) {
  const s = sqHits[i]; if (!s) return;
  $("searchDlg").close(); closeNav();
  openSession(s.id, s.cwd, s.branch);
}
function openSearch() {
  const dlg = $("searchDlg"); if (dlg.open) return $("sq").select();
  closeMenu(); $("sq").value = ""; sqSel = 0; renderSearch();
  dlg.showModal(); $("sq").focus();
  getJson(sessionsUrl()).then((d) => { state.sessions = d.sessions; if (d.backends) state.backends = d.backends; if (dlg.open) renderSearch(); }).catch(() => {}); // freshen titles
}
$("sq").addEventListener("input", () => { sqSel = 0; renderSearch(); });
$("sq").addEventListener("keydown", (e) => {
  e.stopPropagation(); // keep Esc / Shift+Tab / y-n-a away from the global handlers
  if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) { e.preventDefault(); moveSel(sqSel + 1); }
  else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) { e.preventDefault(); moveSel(sqSel - 1); }
  else if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); pickSearch(sqSel); }
  else if (e.key === "Escape") { e.preventDefault(); $("searchDlg").close(); }
});
$("sqList").addEventListener("click", (e) => { const r = e.target.closest(".sr"); if (r) pickSearch(+r.dataset.i); });
$("sqList").addEventListener("mousemove", (e) => { const r = e.target.closest(".sr"); if (r && +r.dataset.i !== sqSel) moveSel(+r.dataset.i); });
$("searchDlg").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }); // backdrop
$("searchDlg").addEventListener("close", () => { if (matchMedia("(hover: hover)").matches) $("prompt").focus(); });
$("sqClose").addEventListener("click", () => $("searchDlg").close());
$("searchBtn").addEventListener("click", openSearch);
addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k" && !e.target.closest?.("#term")) { e.preventDefault(); e.stopImmediatePropagation(); openSearch(); }
}, true);
