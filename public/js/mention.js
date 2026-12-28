// "@" file mention in the composer, like Claude Code: type @ and part of a path to pick a file or folder of
// the session folder; the CLI reads @path mentions into the prompt. Loaded before events.js so its keydown
// runs first. Classic script: shares globals with the other public/js files; load order is in index.html.
const at = { lists: new Map(), list: [], sel: 0, start: -1, rvBase: 0 }; // lists: cwd → { at, p: Promise<paths> }
const REVIEW_PICK = ["agy", "go", "claude"];
function reviewerHits(q) {
  const out = [];
  for (const env of REVIEW_PICK) {
    const sub = reviewPickerSub(env);
    if (q && !("@" + env).startsWith("@" + q) && !sub.toLowerCase().includes(q)) continue;
    out.push({ rv: env, sub, off: !reviewAvailable(env) });
  }
  return out;
}
function mentionPaths(cwd) {
  let c = at.lists.get(cwd);
  if (!c || Date.now() - c.at > 60_000) {
    c = { at: Date.now(), p: getJson("/files/list?" + new URLSearchParams({ cwd })).then((d) => {
      const dirs = new Set();
      for (const f of d.files) for (let i = f.indexOf("/"); i > 0; i = f.indexOf("/", i + 1)) dirs.add(f.slice(0, i + 1));
      return [...dirs, ...d.files];
    }, () => (at.lists.delete(cwd), [])) };
    at.lists.set(cwd, c);
  }
  return c.p;
}
const closeAt = () => { $("atPop").hidden = true; at.list = []; at.rvBase = 0; };
async function updateAt() {
  const ta = $("prompt"), v = ta.value, pos = ta.selectionStart;
  const m = ta.selectionStart === ta.selectionEnd && /(^|\s)@([^\s@]*)$/.exec(v.slice(0, pos));
  if (!m || !state.cwd) return closeAt();
  const cwd = state.cwd, pendingScratch = !!state.scratchDir && cwd === state.scratchDir;
  const paths = pendingScratch ? [] : await mentionPaths(cwd);
  if (ta.value !== v || state.cwd !== cwd) return; // typed on while loading; that input event takes over
  const q = m[2].toLowerCase(), hits = [];
  const isStart = m.index === 0 && m[1] === "";
  const rvHits = isStart && typeof reviewerHits === "function" ? reviewerHits(q) : [];
  if (!q) for (const p of paths) { if (!p.slice(0, -1).includes("/")) hits.push({ p, idx: [] }); } // top level first
  else { for (const p of paths) { const r = fuzzy(q, p); if (r) hits.push({ p, ...r }); } hits.sort((a, b) => b.sc - a.sc); }
  at.rvBase = rvHits.length;
  at.list = [...rvHits, ...hits.slice(0, Math.max(0, 30 - rvHits.length))];
  at.sel = 0; at.start = pos - m[2].length - 1;
  if (!at.list.length) return closeAt();
  renderAt();
}
function renderAt() {
  const head = at.rvBase ? `<div class="athint rv-head">Call another agent</div>` : "";
  $("atPop").innerHTML = head + at.list.map((h, i) => {
    if (h.rv) {
      return `<div class="item at rv${i === at.sel ? " sel" : ""}${h.off ? " off" : ""}" data-i="${i}"><span class="envdot ${h.rv}"></span><span class="nm">@${h.rv}</span><small class="rv-sub">${esc(h.sub)}</small><kbd>${i + 1}</kbd></div>`;
    }
    const dir = h.p.endsWith("/"), p = dir ? h.p.slice(0, -1) : h.p, base = p.lastIndexOf("/") + 1, idx = new Set(h.idx);
    return `<div class="item at${i === at.sel ? " sel" : ""}" data-i="${i}">${dir ? FILE_ICONS.dir : iconOf(p)}<span class="nm">${marked(p.slice(base), base, idx)}${dir ? "/" : ""}</span>`
      + (base ? `<span class="dir">${marked(p.slice(0, base - 1), 0, idx)}</span>` : "") + "</div>";
  }).join("") + `<div class="athint">↑↓ to navigate · Tab/Enter to insert · Esc</div>`;
  $("atPop").hidden = false;
  $("atPop").querySelector(".sel")?.scrollIntoView({ block: "nearest" });
}
function pickAt(i) {
  const h = at.list[i], ta = $("prompt");
  if (!h) return;
  if (h.rv) {
    if (h.off) return;
    const end = ta.selectionStart;
    ta.value = ta.value.slice(0, at.start) + ta.value.slice(end);
    ta.selectionStart = ta.selectionEnd = at.start;
    closeAt();
    setReviewTarget(h.rv);
    ta.focus(); render();
    return;
  }
  const dir = h.p.endsWith("/"), ins = "@" + h.p + (dir ? "" : " "), end = ta.selectionStart;
  ta.value = ta.value.slice(0, at.start) + ins + ta.value.slice(end);
  ta.selectionStart = ta.selectionEnd = at.start + ins.length;
  ta.focus(); render();
  if (dir) updateAt(); else closeAt(); // a folder: keep going inside it
}
$("prompt").addEventListener("input", updateAt);
$("prompt").addEventListener("click", () => { if (!$("atPop").hidden) updateAt(); });
$("prompt").addEventListener("blur", () => setTimeout(closeAt, 150)); // after a click on an item
$("atPop").addEventListener("mousedown", (e) => e.preventDefault()); // keep focus in the textarea
$("atPop").addEventListener("click", (e) => { const i = e.target.closest("[data-i]")?.dataset.i; if (i != null) pickAt(+i); });
$("prompt").addEventListener("keydown", (e) => {
  if ($("atPop").hidden || e.isComposing) return;
  const n = at.list.length;
  if (at.rvBase && /^[1-9]$/.test(e.key) && at.list[Number(e.key) - 1]?.rv) {
    pickAt(Number(e.key) - 1);
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") at.sel = (at.sel + (e.key === "ArrowDown" ? 1 : n - 1)) % n, renderAt();
  else if ((e.key === "Tab" && !e.shiftKey) || (e.key === "Enter" && !e.shiftKey)) pickAt(at.sel);
  else if (e.key === "Escape") closeAt();
  else return;
  e.preventDefault(); e.stopImmediatePropagation();
});
