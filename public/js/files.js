// Files panel. Classic script: shares globals with the other public/js files; load order is in index.html.
// ---------- Files panel: lazy tree, fuzzy filter, viewer with in-place editing — all for the session folder (state.cwd) ----------
const FP = { cwd: null, kids: new Map(), open: new Set(), list: null, tabs: [], active: null, cache: new Map(), sel: 0, matches: [], src: new Set(), hist: new Set() };
const parked = new Map(); // project folder → its tabs with unsaved text, while another project is shown
const isMd = (p) => /^(md|markdown)$/.test(extOf(p));
// A whole page, not a template fragment (Knockout, Vue…), which stays source. Too big to show as text is still fine to preview.
const isPage = (p, d) => /^html?$/.test(extOf(p)) && (d.tooBig || /<!doctype html|<html[\s>]/i.test(d.text ?? ""));
const fqs = (o) => "?" + new URLSearchParams({ cwd: FP.cwd, ...o });
const SVG = (d) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const FILE_ICONS = { code: SVG('<path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/>'), img: SVG('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 17l-5-5-9 8"/>'),
  doc: SVG('<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>'), dir: SVG('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>') };
const LANG = { js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript", ts: "typescript", tsx: "typescript", mts: "typescript",
  py: "python", php: "php", phtml: "php-template", html: "xml", htm: "xml", xml: "xml", xsd: "xml", svg: "xml", vue: "xml",
  css: "css", less: "less", scss: "scss", json: "json", webmanifest: "json", md: "markdown", sh: "bash", bash: "bash", zsh: "bash",
  yml: "yaml", yaml: "yaml", sql: "sql", go: "go", rs: "rust", java: "java", kt: "kotlin", rb: "ruby", c: "c", h: "c", cpp: "cpp",
  hpp: "cpp", cc: "cpp", cs: "csharp", swift: "swift", lua: "lua", ini: "ini", conf: "ini", toml: "ini", env: "ini",
  diff: "diff", patch: "diff", graphql: "graphql", graphqls: "graphql", pl: "perl", r: "r" };
const extOf = (p) => { const b = p.slice(p.lastIndexOf("/") + 1); return b === "Makefile" ? "makefile" : b.includes(".") ? b.slice(b.lastIndexOf(".") + 1).toLowerCase() : ""; };
const langOf = (p) => (extOf(p) === "makefile" ? "makefile" : LANG[extOf(p)]);
const iconOf = (name) => (/^(png|jpe?g|gif|webp|svg|ico|avif|bmp)$/.test(extOf(name)) ? FILE_ICONS.img : langOf(name) || extOf(name) === "json" ? FILE_ICONS.code : FILE_ICONS.doc);
const baseOf = (p) => p.slice(p.lastIndexOf("/") + 1);

async function loadDir(rel) { FP.kids.set(rel, (await getJson("/files/tree" + fqs({ path: rel }))).entries); }
function treeRows(rel, depth) {
  return (FP.kids.get(rel) ?? []).map((k) => {
    const p = rel ? rel + "/" + k.name : k.name, open = k.dir && FP.open.has(p);
    const cls = ["fr", k.ignored && "ign", open && "open", p === FP.active && "cur", k.status && "st-" + k.status].filter(Boolean).join(" ");
    return `<div class="${cls}" role="treeitem" data-p="${esc(p)}"${k.dir ? ' data-dir="1"' : ""} style="--d:${depth}">`
      + `<span class="car">${k.dir ? "›" : ""}</span>${k.dir ? "" : iconOf(k.name)}<span class="nm">${esc(k.name)}</span>${k.status ? '<span class="sd"></span>' : ""}</div>`
      + (open ? treeRows(p, depth + 1) : "");
  }).join("");
}
// Subsequence match, preferring hits in the file name, word starts and runs of consecutive letters.
function fuzzy(q, p) {
  const lp = p.toLowerCase(), base = lp.lastIndexOf("/") + 1;
  const run = (from) => {
    const idx = []; let qi = 0, sc = 0;
    for (let i = from; i < lp.length && qi < q.length; i++) if (lp[i] === q[qi]) {
      sc += 1 + (idx.length && idx[idx.length - 1] === i - 1 ? 4 : 0) + (i === 0 || "/_-. ".includes(lp[i - 1]) ? 3 : 0);
      idx.push(i); qi++;
    }
    return qi === q.length ? { idx, sc } : null;
  };
  const b = run(base);
  if (b) return { idx: b.idx, sc: b.sc + 20 - (lp.length - base) * 0.1 - p.length * 0.01 };
  const a = run(0);
  return a && { idx: a.idx, sc: a.sc - p.length * 0.02 };
}
const marked = (text, from, idx) => [...text].map((ch, i) => (idx.has(i + from) ? `<mark>${esc(ch)}</mark>` : esc(ch))).join("");
function renderTree() {
  const q = $("fq").value.replace(/\s+/g, "").toLowerCase();
  $("fqClear").hidden = !$("fq").value;
  if (!q) { $("fTree").innerHTML = treeRows("", 0) || '<div class="fnote">Empty folder.</div>'; return; }
  if (!FP.list) { $("fTree").innerHTML = '<div class="fnote">Indexing files…</div>'; return; }
  const hits = [];
  for (const p of FP.list.files) { const m = fuzzy(q, p); if (m) hits.push({ p, ...m }); }
  hits.sort((a, b) => b.sc - a.sc);
  FP.matches = hits.slice(0, 200).map((h) => h.p);
  FP.sel = Math.min(FP.sel, Math.max(FP.matches.length - 1, 0));
  $("fTree").innerHTML = hits.slice(0, 200).map((h, i) => {
    const base = h.p.lastIndexOf("/") + 1, idx = new Set(h.idx);
    return `<div class="fr${i === FP.sel ? " sel" : ""}" role="treeitem" data-p="${esc(h.p)}">${iconOf(h.p)}<span class="nm">${marked(h.p.slice(base), base, idx)}</span>`
      + (base ? `<span class="dir">${marked(h.p.slice(0, base - 1), 0, idx)}</span>` : "") + "</div>";
  }).join("") || '<div class="fnote">No matching files.</div>';
  if (FP.list.truncated) $("fTree").insertAdjacentHTML("beforeend", '<div class="fnote">Only the first 100 000 files are searched.</div>');
  $("fTree").querySelector(".sel")?.scrollIntoView({ block: "nearest" });
}
async function ensureList() {
  if (FP.list) return;
  const cwd = FP.cwd, l = await getJson("/files/list" + fqs({}));
  if (cwd === FP.cwd) { FP.list = l; renderTree(); }
}

// Unsaved text lives in the cached file as `draft` (always with \n, like a textarea); `crlf` puts the line endings back on save.
const dirty = (d) => typeof d?.draft === "string";
async function readFileData(p) {
  const d = await getJson("/files/read" + fqs({ path: p }));
  if (typeof d.text !== "string") return d;
  const rest = d.text.replace(/\r\n/g, "");
  d.crlf = rest.length !== d.text.length;
  d.locked = !d.utf8 ? "not UTF-8" : rest.includes("\r") || (d.crlf && rest.includes("\n")) ? "mixed line endings" : "";
  d.text = d.text.replace(/\r\n?/g, "\n");
  return d;
}
const highlight = (p, text) => {
  const lang = langOf(p);
  try { if (lang && window.hljs?.getLanguage(lang) && text.length < 400_000) return hljs.highlight(text, { language: lang, ignoreIllegals: true }).value; } catch {}
  return esc(text);
};
const gutter = (text) => Array.from({ length: Math.max(1, text.split("\n").length - (text.endsWith("\n") ? 1 : 0)) }, (_, i) => i + 1).join("\n");
let hlTimer;
function onEdit(p, d, text) {
  const was = dirty(d);
  d.draft = text === d.text ? undefined : text;
  const code = $("fCode").querySelector(".src code");
  clearTimeout(hlTimer);
  // the extra line break gives a last empty line its height
  if (text.length < 20_000) code.innerHTML = highlight(p, text) + "\n";
  else {
    code.textContent = text + "\n"; // big file: plain while typing, colors when the typing stops
    hlTimer = setTimeout(() => { if (code.isConnected) code.innerHTML = highlight(p, text) + "\n"; }, 300);
  }
  $("fCode").querySelector(".gut").textContent = gutter(text);
  if (was !== dirty(d)) { renderTabs(); syncSave(d); }
}
function syncSave(d) { for (const id of ["fSave", "fDiscard"]) if ($(id)) $(id).hidden = !dirty(d); }
function renderWarn(d) {
  const w = d?.warn;
  $("fWarn").hidden = !w;
  if (!w) return;
  $("fWarn").innerHTML = `<span>${esc(w.msg)}</span>` + w.acts.map(([label], i) => `<button type="button" class="fbtn" data-i="${i}">${esc(label)}</button>`).join("");
}
function warnFile(p, d, msg, acts) { d.warn = { msg, acts }; if (FP.cache.get(p) === d && FP.active === p) renderWarn(d); }
const clearWarn = (p, d) => { d.warn = null; if (FP.active === p) renderWarn(d); };
function reloadFromDisk(p) { FP.cache.delete(p); return openFile(p); }
async function saveFile(p, d, rev = d.rev) {
  if (!dirty(d) || d.saving) return;
  const sent = d.draft, url = "/files/write" + fqs({ path: p });
  d.saving = true;
  try {
    const r = await checkAuth(await fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: d.crlf ? sent.replace(/\n/g, "\r\n") : sent, rev }) }));
    const j = await r.json();
    if (r.status === 409) return warnFile(p, d, "This file changed on disk since you opened it. Nothing was saved.",
      [["Load the disk version", () => reloadFromDisk(p)], ["Overwrite with mine", () => saveFile(p, d, j.rev)]]);
    if (!r.ok) throw new Error(j.error);
    Object.assign(d, { text: sent, rev: j.rev, size: j.size, warn: null });
    if (d.draft === sent) d.draft = undefined; // else the user typed on while it was saving
    if (FP.cache.get(p) !== d) return;
    renderTabs();
    if (FP.active === p) { if (webFrame()) renderCode(p, d); else syncSave(d); renderWarn(d); }
    await reloadTree();
  } catch (err) {
    warnFile(p, d, `Not saved: ${err.message}`, [["Try again", () => saveFile(p, d)]]);
  } finally { d.saving = false; }
}

function renderTabs() {
  $("files").classList.toggle("hasfile", !!FP.active);
  $("fTabs").innerHTML = FP.tabs.map((p) => `<div class="ftab${p === FP.active ? " on" : ""}" data-p="${esc(p)}" title="${esc(p)}"><span>${esc(baseOf(p))}</span>${dirty(FP.cache.get(p)) ? '<i class="dot" title="Unsaved changes"></i>' : ""}<button type="button" data-x="1" aria-label="Close">${icon("x", 12)}</button></div>`).join("");
  $("fCrumb").hidden = !FP.active;
  renderWarn(FP.cache.get(FP.active));
  if (!FP.active) $("fCode").innerHTML = `<div class="fempty">${FILE_ICONS.dir}<b>Open files appear here</b><span>Pick a file in the tree, or click a file path in the conversation.</span></div>`;
}
// HTML inside a previewed markdown file (README headers, badges): allowlisted tags and attributes only, relative images served from the project.
const MD_TAGS = new Set("a b br code del details div em h1 h2 h3 h4 h5 h6 hr i img kbd li ol p picture pre span strong sub summary sup table tbody td th thead tr ul".split(" "));
const MD_ATTRS = new Set(["align", "alt", "href", "src", "title", "width", "height", "open", "colspan", "rowspan"]);
const MD_DROP = /^(script|style|iframe|object|embed|template|noscript|textarea|title|source)$/;
function safeHtml(html, p) {
  // a lone inline tag from mid-line markdown: closing tags pass only when allowed, opening tags lose their auto-added close
  const close = html.match(/^<\/([a-z][\w-]*)\s*>$/i), name = close?.[1].toLowerCase();
  if (close) return MD_TAGS.has(name) ? `</${name}>` : "";
  const single = /^<[^<>]*>$/.test(html);
  const body = new DOMParser().parseFromString(`<body>${html}`, "text/html").body;
  const abs = p.startsWith("/"), base = `file://${abs ? "" : "/"}${p.slice(0, p.lastIndexOf("/") + 1)}`;
  for (const el of [...body.querySelectorAll("*")]) {
    if (!MD_TAGS.has(el.localName)) { el.replaceWith(...(MD_DROP.test(el.localName) ? [] : el.childNodes)); continue; }
    for (const a of [...el.attributes]) if (!MD_ATTRS.has(a.name)) el.removeAttribute(a.name);
    const href = el.getAttribute("href");
    if (href != null) {
      if (/^(https?:|mailto:|#)/i.test(href)) { if (/^http/i.test(href)) { el.target = "_blank"; el.rel = "noopener noreferrer"; } }
      else el.removeAttribute("href");
    }
    const src = el.getAttribute("src");
    if (src != null && !/^https?:\/\//i.test(src)) {
      if (/^[a-z][a-z\d+.-]*:/i.test(src)) el.removeAttribute("src");
      else {
        let path;
        try { path = decodeURIComponent(new URL(src, base).pathname); } catch { path = src; }
        el.setAttribute("src", "/files/raw" + fqs({ path: abs ? path : path.slice(1) }));
      }
    }
  }
  return single ? body.innerHTML.replace(/<\/[a-z][\w-]*>$/i, "") : body.innerHTML;
}
function renderCode(p, d) {
  const text = d.draft ?? d.text;
  const web = isPage(p, d), canPreview = web || (isMd(p) && typeof d.text === "string"), preview = canPreview && !FP.src.has(p);
  const hist = !d.error && FP.hist.has(p);
  $("fCrumb").innerHTML = `<span class="fpath" title="${esc(p)}">${tilde(p).split("/").map(esc).join('<span class="sep"> / </span>')}</span>`
    + (d.locked ? `<span title="Saving would change the whole file: ${d.locked}">Read only</span>` : "")
    + (d.error ? "" : `<button type="button" class="fbtn${hist ? " on" : ""}" id="fHist" aria-pressed="${hist}">History</button>`)
    + '<button type="button" class="fbtn" id="fDiscard" hidden>Discard</button><button type="button" class="fbtn main" id="fSave" title="Ctrl+S" hidden>Save</button>'
    + (web && preview && !hist ? (dirty(d) ? "<span>Saved version</span>" : "") + `<a class="fbtn" href="${esc("/files/html" + fqs({ path: p }))}" target="_blank" rel="noopener" title="Open in a new tab">Open</a>` : "")
    + (canPreview && !hist ? `<span class="fmode" id="fMode" role="group" aria-label="View mode">`
      + `<button type="button" data-v="preview" class="${preview ? "on" : ""}" title="Preview" aria-label="Preview" aria-pressed="${preview}">${icon("eye", 15)}</button>`
      + `<button type="button" data-v="source" class="${preview ? "" : "on"}" title="Source" aria-label="Source" aria-pressed="${!preview}">${icon("code", 15)}</button></span>` : "");
  const kb = `${Math.ceil((d.size ?? 0) / 1024)} KB`;
  let html;
  if (d.error) html = `<div class="fempty"><b>Cannot open this file</b><span>${esc(d.error)}</span></div>`;
  else if (hist) html = "";
  else if (d.image) html = `<div class="fimg"><img src="/files/raw${fqs({ path: p, v: Date.now() })}" alt="${esc(baseOf(p))}"></div>`;
  else if (web && preview) html = `<iframe class="fweb" sandbox="allow-scripts allow-forms allow-modals allow-popups" src="${esc("/files/html" + fqs({ path: p }))}" title="Preview of ${esc(baseOf(p))}"></iframe>`;
  else if (d.tooBig) html = `<div class="fempty"><b>File is too big to show</b><span>${kb} (limit 1 MB)</span></div>`;
  else if (d.binary) html = `<div class="fempty"><b>Binary file</b><span>${kb}</span></div>`;
  else if (preview) html = `<div class="fmd text">${md(text, false, (h) => safeHtml(h, p))}</div>`;
  else {
    html = `<div class="fsrc"><pre class="gut mono">${gutter(text)}</pre><div class="fedit mono"><pre class="src mono hljs"><code>${highlight(p, text)}\n</code></pre>`
      + (d.locked ? "" : `<textarea class="mono" spellcheck="false" autocapitalize="off" autocomplete="off" aria-label="Edit ${esc(baseOf(p))}"></textarea>`) + "</div></div>";
  }
  $("fCode").innerHTML = html;
  syncSave(d);
  if (hist) return renderHistory(p);
  const ta = $("fCode").querySelector("textarea");
  if (ta) { ta.value = text; ta.addEventListener("input", () => onEdit(p, d, ta.value)); }
  $("fCode").scrollTo(0, 0);
}
const webFrame = () => $("fCode").querySelector(".fweb");
async function openFile(p) {
  showFiles(true);
  if (FP.cwd && p.startsWith(FP.cwd + "/")) p = p.slice(FP.cwd.length + 1);
  if (!FP.tabs.includes(p)) FP.tabs.push(p);
  FP.active = p;
  renderTabs(); renderTree();
  let d = FP.cache.get(p);
  if (!d) {
    $("fCode").innerHTML = '<div class="fempty">Loading…</div>';
    const cwd = FP.cwd;
    try { d = await readFileData(p); } catch (err) { d = { error: err.message }; }
    if (FP.cwd !== cwd) return;
    if (FP.cache.has(p)) d = FP.cache.get(p); // opened twice: the first answer may already hold typed text
    else FP.cache.set(p, d);
    renderTabs();
  }
  if (FP.active === p) renderCode(p, d);
}
function closeTab(p, force) {
  const d = FP.cache.get(p);
  if (dirty(d) && !force) {
    openFile(p);
    return warnFile(p, d, "Close without saving your changes?", [["Keep editing", () => clearWarn(p, d)], ["Close without saving", () => closeTab(p, true)]]);
  }
  const i = FP.tabs.indexOf(p);
  FP.tabs.splice(i, 1); FP.cache.delete(p); FP.hist.delete(p);
  if (FP.active === p) { FP.active = FP.tabs[Math.min(i, FP.tabs.length - 1)] ?? null; if (FP.active) return openFile(FP.active); }
  renderTabs(); renderTree();
}

// The panel follows the session folder; switching to another folder starts fresh (tabs belong to a project).
async function syncFiles() {
  if ($("files").hidden || !state.cwd || FP.cwd === state.cwd) return;
  const unsaved = FP.tabs.filter((p) => dirty(FP.cache.get(p)));
  if (unsaved.length) parked.set(FP.cwd, unsaved.map((p) => [p, FP.cache.get(p)]));
  const back = parked.get(state.cwd) ?? [];
  parked.delete(state.cwd);
  Object.assign(FP, { cwd: state.cwd, tabs: back.map(([p]) => p), active: back[0]?.[0] ?? null, list: null, sel: 0, cache: new Map(back) });
  FP.kids.clear(); FP.open.clear(); FP.src.clear(); FP.hist.clear();
  $("fq").value = "";
  renderTabs();
  if (FP.active) renderCode(FP.active, FP.cache.get(FP.active));
  $("fTree").innerHTML = '<div class="fnote">Loading…</div>';
  try { await loadDir(""); } catch (err) { $("fTree").innerHTML = `<div class="fnote">${esc(err.message)}</div>`; return; }
  renderTree();
}
async function reloadTree() {
  const cwd = FP.cwd, kids = new Map(), dirs = ["", ...FP.open];
  await Promise.all(dirs.map(async (r) => { try { kids.set(r, (await getJson("/files/tree" + fqs({ path: r }))).entries); } catch { FP.open.delete(r); } }));
  if (FP.cwd !== cwd) return;
  FP.kids = kids;
  renderTree();
}
// Runs after every turn too, so it must keep unsaved text, and the caret when the open file did not change.
async function refreshFiles() {
  if ($("files").hidden || !FP.cwd) return;
  FP.list = null;
  for (const [p, d] of FP.cache) if (p !== FP.active && !dirty(d)) FP.cache.delete(p);
  await reloadTree();
  if ($("fq").value.trim()) ensureList().catch(() => {});
  const p = FP.active, old = FP.cache.get(p), cwd = FP.cwd;
  if (!old || dirty(old)) return;
  let d;
  try { d = await readFileData(p); } catch (err) { d = { error: err.message }; }
  if (FP.cwd !== cwd || FP.cache.get(p) !== old || dirty(old) || (d.rev && d.rev === old.rev)) return;
  FP.cache.set(p, d);
  if (FP.active === p) renderCode(p, d);
}
addEventListener("beforeunload", (e) => { if (parked.size || [...FP.cache.values()].some(dirty)) e.preventDefault(); });
function showFiles(on) {
  const was = $("files").hidden, same = FP.cwd === state.cwd;
  $("files").hidden = !on;
  $("filesBtn").classList.toggle("on", on);
  localStorage.setItem("files", on ? "1" : "");
  syncSide();
  syncFiles();
  if (!on && webFrame()) webFrame().src = "about:blank"; // a hidden page must not keep running
  if (was && on && same && webFrame()) renderCode(FP.active, FP.cache.get(FP.active));
  if (was && on && same) refreshFiles(); // hidden panels skip refreshes: catch up after a branch switch
}
$("filesBtn").addEventListener("click", () => showFiles($("files").hidden));
$("fClose").addEventListener("click", () => showFiles(false));
$("fMax").addEventListener("click", () => { document.body.classList.toggle("fmax"); requestAnimationFrame(fitTerm); });
$("fRefresh").addEventListener("click", refreshFiles);
addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "e") { e.preventDefault(); showFiles($("files").hidden); }
});
$("fTree").addEventListener("click", async (e) => {
  const r = e.target.closest(".fr"); if (!r) return;
  const p = r.dataset.p;
  if (!r.dataset.dir) return openFile(p);
  if (FP.open.has(p)) FP.open.delete(p);
  else { FP.open.add(p); if (!FP.kids.has(p)) { try { await loadDir(p); } catch { FP.open.delete(p); } } }
  renderTree();
});
$("fTabs").addEventListener("click", (e) => {
  const t = e.target.closest(".ftab"); if (!t) return;
  if (e.target.closest("[data-x]")) closeTab(t.dataset.p); else openFile(t.dataset.p);
});
// Markdown files open as a rendered preview; the crumb button switches to source and back (remembered per file).
$("fCrumb").addEventListener("click", (e) => {
  if (e.target.id === "fSave") return void saveFile(FP.active, FP.cache.get(FP.active));
  if (e.target.id === "fDiscard") return void reloadFromDisk(FP.active);
  if (e.target.id === "fHist") {
    const p = FP.active, d = FP.cache.get(p); if (!d) return;
    if (FP.hist.has(p)) FP.hist.delete(p); else FP.hist.add(p);
    return renderCode(p, d);
  }
  const b = e.target.closest("#fMode button"); if (!b || !FP.active) return;
  const p = FP.active, src = b.dataset.v === "source";
  if (src === FP.src.has(p)) return;
  if (src) FP.src.add(p); else FP.src.delete(p);
  const d = FP.cache.get(p); if (d) renderCode(p, d);
});
$("fWarn").addEventListener("click", (e) => {
  const b = e.target.closest("[data-i]"); if (b) FP.cache.get(FP.active)?.warn?.acts[b.dataset.i][1]();
});
$("files").addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s" && FP.active) {
    e.preventDefault(); saveFile(FP.active, FP.cache.get(FP.active) ?? {});
  } else if (e.target.closest(".fedit") && !e.ctrlKey && !e.metaKey) e.stopPropagation(); // typed keys must not answer a permission card (y, n, a) or stop the agent (Esc)
});
// Inside the preview: code-block copy buttons and file paths work like in the conversation.
$("fCode").addEventListener("click", (e) => {
  const cp = e.target.closest("code.path");
  if (cp?.dataset.path) { e.preventDefault(); return openFile(cp.dataset.path); }
  const b = e.target.closest(".code button.cp"); if (!b) return;
  e.preventDefault();
  navigator.clipboard.writeText(b.closest(".code").querySelector("code").textContent).then(() => {
    const orig = (b._orig ??= b.innerHTML);
    clearTimeout(b._t); b.innerHTML = icon("check", 14); b._t = setTimeout(() => (b.innerHTML = orig), 1500);
  });
});
$("fTabs").addEventListener("auxclick", (e) => { const t = e.target.closest(".ftab"); if (t && e.button === 1) closeTab(t.dataset.p); });
$("fq").addEventListener("input", () => { FP.sel = 0; renderTree(); if ($("fq").value.trim()) ensureList().catch((err) => { $("fTree").innerHTML = `<div class="fnote">${esc(err.message)}</div>`; }); });
$("fq").addEventListener("keydown", (e) => {
  e.stopPropagation(); // Esc here clears the filter, it does not stop the agent
  if (e.key === "Escape") { $("fq").value = ""; renderTree(); }
  else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    FP.sel = Math.max(0, Math.min(FP.matches.length - 1, FP.sel + (e.key === "ArrowDown" ? 1 : -1))); renderTree();
  } else if (e.key === "Enter" && $("fq").value.trim() && FP.matches[FP.sel]) openFile(FP.matches[FP.sel]);
});
$("fqClear").addEventListener("click", () => { $("fq").value = ""; renderTree(); $("fq").focus(); });
// File paths in tool cards (Read / Edit / Write …) open in the viewer.
wrap.addEventListener("click", (e) => {
  const a = e.target.closest(".arg[data-file]"); if (!a) return;
  e.preventDefault(); openFile(a.dataset.file);
});
// Drag the left edge to resize (desktop); the width is remembered.
{
  const set = (w) => document.body.style.setProperty("--files-w", `${Math.round(w)}px`);
  const saved = Number(localStorage.getItem("filesW")); if (saved) set(saved);
  $("fResize").addEventListener("pointerdown", (e) => {
    e.preventDefault(); $("fResize").classList.add("drag"); $("fResize").setPointerCapture(e.pointerId);
    const move = (ev) => set(Math.max(360, Math.min(innerWidth - 420, innerWidth - ev.clientX)));
    const up = () => {
      $("fResize").classList.remove("drag");
      $("fResize").removeEventListener("pointermove", move); $("fResize").removeEventListener("pointerup", up);
      localStorage.setItem("filesW", parseInt(getComputedStyle(document.body).getPropertyValue("--files-w")) || "");
    };
    $("fResize").addEventListener("pointermove", move); $("fResize").addEventListener("pointerup", up);
  });
}

// Drag the line between the viewer and the tree (desktop); double-click resets. The tree width is remembered.
{
  const h = $("ftResize");
  const set = (w) => $("files").style.setProperty("--ftw", `${Math.round(w)}px`);
  const saved = Number(localStorage.getItem("filesTreeW")); if (saved) set(saved);
  h.addEventListener("pointerdown", (e) => {
    e.preventDefault(); h.classList.add("drag"); h.setPointerCapture(e.pointerId);
    document.body.style.cursor = "col-resize";
    const box = h.parentElement.getBoundingClientRect();
    const move = (ev) => set(Math.max(160, Math.min(box.width - 240, box.right - ev.clientX)));
    const up = () => {
      h.classList.remove("drag"); document.body.style.cursor = "";
      h.removeEventListener("pointermove", move); h.removeEventListener("pointerup", up);
      localStorage.setItem("filesTreeW", parseInt($("files").style.getPropertyValue("--ftw")) || "");
    };
    h.addEventListener("pointermove", move); h.addEventListener("pointerup", up);
  });
  h.addEventListener("dblclick", () => { $("files").style.removeProperty("--ftw"); localStorage.removeItem("filesTreeW"); });
}

// Drag the sidebar's right edge to resize (desktop); double-click resets. The width is remembered.
{
  const h = $("sResize");
  const set = (w) => document.body.style.setProperty("--sw", `${Math.round(w)}px`);
  const saved = Number(localStorage.getItem("sideW")); if (saved) set(saved);
  h.addEventListener("pointerdown", (e) => {
    e.preventDefault(); h.classList.add("drag"); h.setPointerCapture(e.pointerId);
    document.body.style.cursor = "col-resize";
    const move = (ev) => set(Math.max(200, Math.min(480, ev.clientX)));
    const up = () => {
      h.classList.remove("drag"); document.body.style.cursor = "";
      h.removeEventListener("pointermove", move); h.removeEventListener("pointerup", up);
      localStorage.setItem("sideW", parseInt(document.body.style.getPropertyValue("--sw")) || "");
    };
    h.addEventListener("pointermove", move); h.addEventListener("pointerup", up);
  });
  h.addEventListener("dblclick", () => { document.body.style.removeProperty("--sw"); localStorage.removeItem("sideW"); });
}
