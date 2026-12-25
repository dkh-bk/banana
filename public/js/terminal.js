// Terminal panel. Classic script: shares globals with the other public/js files; load order is in index.html.
// ---------- Terminal panel: shells on the server (node-pty) over a WebSocket ----------
// Hiding the panel or reloading the page leaves the shells running; the server keeps a detached shell
// for 10 minutes and replays its recent output when a page attaches again.
const TM = { tabs: [], active: null, lib: null };
function syncSide() {
  const f = !$("files").hidden, t = !$("term").hidden;
  if ((f || t) && $("sidechat") && !$("sidechat").hidden) {
    $("sidechat").hidden = true;
    $("scBtn")?.classList.remove("on");
  }
  if ((f || t) && $("notes") && !$("notes").hidden) $("notes").hidden = true;
  const s = ($("sidechat") && !$("sidechat").hidden) || ($("notes") && !$("notes").hidden);
  $("side").hidden = !f && !t && !s;
  $("side").classList.toggle("both", f && t);
  $("side").classList.toggle("sc", !!s);
  if (!f && !t && !s) document.body.classList.remove("fmax");
  if (typeof renderSideChrome === "function") renderSideChrome();
  requestAnimationFrame(fitTerm);
}
function loadXterm() {
  return TM.lib ??= new Promise((ok, fail) => {
    const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "/vendor/xterm.css"; document.head.append(css);
    const js = (src) => new Promise((r, f) => { const el = document.createElement("script"); el.src = src; el.onload = r; el.onerror = f; document.head.append(el); });
    js("/vendor/xterm.js").then(() => js("/vendor/xterm-addon-fit.js")).then(ok, (e) => { TM.lib = null; fail(e); });
  });
}
function termTheme() {
  const v = (k) => getComputedStyle(document.documentElement).getPropertyValue(k).trim();
  const dt = document.documentElement.dataset.theme;
  const dark = dt ? dt === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  return { background: v("--code"), foreground: v("--text"), cursor: v("--text"), cursorAccent: v("--code"),
    selectionBackground: dark ? "#5a574f" : "#cfd8e8", ...(dark ? {} : { brightWhite: "#6b6862", white: "#77746c", yellow: "#9a7400", brightYellow: "#8a6a00" }) };
}
const syncTermTheme = () => { for (const t of TM.tabs) if (t.term?.options) t.term.options.theme = termTheme(); };
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", syncTermTheme);
window.addEventListener("themechange", syncTermTheme);
const tabOf = (id) => TM.tabs.find((t) => t.id === id);
function renderTTabs() {
  const n = {};
  $("tTabs").innerHTML = TM.tabs.map((t) => {
    const b = baseOf(t.cwd) || "~"; n[b] = (n[b] ?? 0) + 1;
    return `<div class="ftab ttab${t.id === TM.active ? " on" : ""}" data-id="${t.id}" title="${esc(t.cwd)}"><span>${esc(b)}${n[b] > 1 ? " " + n[b] : ""}</span><button type="button" data-x title="Kill terminal" aria-label="Kill terminal">${icon("x", 12)}</button></div>`;
  }).join("");
  for (const t of TM.tabs) t.el.hidden = t.id !== TM.active;
}
function fitTerm() {
  const t = tabOf(TM.active);
  if (!t || $("term").hidden || !t.el.offsetWidth) return;
  try { t.fit.fit(); } catch {}
}
function note(t, text) {
  t.el.querySelector(".tnote")?.remove();
  if (text) t.el.insertAdjacentHTML("beforeend", `<div class="tnote">${esc(text)}</div>`);
}
function connect(t, fresh) {
  const q = new URLSearchParams({ id: t.id, cols: t.term.cols, rows: t.term.rows });
  if (fresh) { q.set("new", "1"); q.set("cwd", t.cwd); }
  const ws = t.ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/term?${q}`);
  ws.onopen = () => { t.tries = 0; note(t, ""); };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.replay) t.term.reset();
    if (typeof m.o === "string") t.term.write(m.o);
    if ("x" in m) t.exited = true;
  };
  ws.onclose = (e) => {
    if (t.ws !== ws || t.closed) return;
    if (t.exited || e.code === 4404) return dropTab(t.id); // shell exited, or the server no longer has it
    if (e.code === 4409) return note(t, "Opened in another window — click to take it back");
    if (e.code >= 4400) { t.term.write(`\r\n\x1b[31m${e.reason || "Terminal unavailable"}\x1b[0m\r\n`); return; }
    if (t.tries++ < 6) { note(t, "Reconnecting…"); setTimeout(() => t.ws === ws && !t.closed && connect(t, false), 500 * t.tries); }
    else note(t, "Disconnected — click to retry");
  };
}
const send = (t, m) => { if (t.ws?.readyState === 1) t.ws.send(JSON.stringify(m)); };
async function addTab(id, cwd, fresh) {
  await loadXterm();
  const el = document.createElement("div"); el.className = "tpane"; $("tBody").append(el);
  const term = new Terminal({ fontFamily: 'ui-monospace, "JetBrains Mono", Menlo, monospace', fontSize: 13, cursorBlink: true,
    scrollback: 5000, theme: termTheme(), allowProposedApi: false });
  const fit = new FitAddon.FitAddon(); term.loadAddon(fit);
  const t = { id, cwd, el, term, fit, ws: null, tries: 0 };
  TM.tabs.push(t); TM.active = id; renderTTabs();
  term.open(el); fitTerm();
  term.onData((d) => send(t, { i: d }));
  term.onResize(({ cols, rows }) => send(t, { r: [cols, rows] }));
  el.addEventListener("mousedown", () => { if (t.ws?.readyState !== 1 && !t.closed) { t.tries = 0; connect(t, false); } });
  connect(t, fresh);
  term.focus();
  return t;
}
function dropTab(id) {
  const t = tabOf(id); if (!t) return;
  t.closed = true; t.ws?.close(); t.term.dispose(); t.el.remove();
  const i = TM.tabs.indexOf(t); TM.tabs.splice(i, 1);
  if (TM.active === id) TM.active = TM.tabs[Math.min(i, TM.tabs.length - 1)]?.id ?? null;
  renderTTabs();
  if (!TM.tabs.length) showTerm(false); else { fitTerm(); tabOf(TM.active)?.term.focus(); }
}
function killTab(id) { const t = tabOf(id); if (t) { send(t, { k: 1 }); dropTab(id); } }
const newTerm = () => addTab(crypto.randomUUID?.() ?? ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, (c) => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)), state.cwd || state.home, true)
  .catch((err) => alert(`Terminal: ${err.message || err}`));
// Run button on shell code blocks: open the panel, use the active shell (or start one), paste and press Enter.
async function runInTerm(cmd) {
  cmd = cmd.trim();
  if (!cmd) return;
  if ($("term").hidden) await showTerm(true);
  const t = tabOf(TM.active) ?? await newTerm();
  if (!t) throw new Error("no terminal");
  for (let i = 0; t.ws?.readyState !== 1; i++) {
    if (i > 50 || t.closed) throw new Error("terminal not connected");
    await new Promise((r) => setTimeout(r, 100));
  }
  t.term.paste(cmd); // bracketed paste when the shell asks for it, so multi-line blocks arrive whole
  send(t, { i: "\r" });
  t.term.scrollToBottom();
  t.term.focus();
}
async function showTerm(on) {
  $("term").hidden = !on;
  $("termBtn").classList.toggle("on", on);
  localStorage.setItem("term", on ? "1" : "");
  syncSide();
  if (!on || TM.tabs.length) { if (on) tabOf(TM.active)?.term.focus(); return; }
  // First open on this page: pick up shells still running on the server, else start one here.
  let live = [];
  try { live = (await getJson("/terms")).terms; } catch {}
  if (!live.length) return newTerm();
  for (const x of live) await addTab(x.id, x.cwd, false);
}
$("termBtn").addEventListener("click", () => showTerm($("term").hidden));
$("tClose").addEventListener("click", () => showTerm(false));
$("tNew").addEventListener("click", newTerm);
$("tMax").addEventListener("click", () => { document.body.classList.toggle("fmax"); requestAnimationFrame(fitTerm); });
$("tTabs").addEventListener("click", (e) => {
  const el = e.target.closest(".ttab"); if (!el) return;
  if (e.target.closest("[data-x]")) return killTab(el.dataset.id);
  TM.active = el.dataset.id; renderTTabs(); fitTerm(); tabOf(TM.active)?.term.focus();
});
// Keys typed into a shell (Esc, Shift+Tab, Ctrl+K …) are the shell's, not the app's shortcuts.
$("term").addEventListener("keydown", (e) => { if (!((e.ctrlKey || e.metaKey) && e.key === "`")) e.stopPropagation(); });
addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key !== "`" && e.code !== "Backquote" || $("termBtn").hidden) return;
  e.preventDefault();
  if (e.shiftKey) { if ($("term").hidden) showTerm(true).then(() => TM.tabs.length > 1 || newTerm()); else newTerm(); }
  else showTerm($("term").hidden);
});
new ResizeObserver(() => fitTerm()).observe($("tBody"));
// Drag the line between Terminal and Files (both open) to resize; remembered.
{
  const set = (pct) => $("side").style.setProperty("--th", `${pct.toFixed(1)}%`);
  const saved = Number(localStorage.getItem("termH")); if (saved) set(saved);
  $("tResize").addEventListener("pointerdown", (e) => {
    e.preventDefault(); $("tResize").classList.add("drag"); $("tResize").setPointerCapture(e.pointerId);
    const r = $("side").getBoundingClientRect();
    const move = (ev) => set(Math.max(15, Math.min(85, ((ev.clientY - r.top) / r.height) * 100)));
    const up = () => {
      $("tResize").classList.remove("drag");
      $("tResize").removeEventListener("pointermove", move); $("tResize").removeEventListener("pointerup", up);
      localStorage.setItem("termH", parseFloat($("side").style.getPropertyValue("--th")) || "");
    };
    $("tResize").addEventListener("pointermove", move); $("tResize").addEventListener("pointerup", up);
  });
}
getJson("/terms").then((r) => {
  if (!r.enabled) return;
  $("termBtn").hidden = false;
  document.body.classList.add("hasterm");
  if (localStorage.getItem("term")) showTerm(true);
}).catch(() => {});
if (localStorage.getItem("files")) showFiles(true);
