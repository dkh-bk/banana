// DOM refs, state, helpers, renderers, attachments, header/composer state. Classic script: shares globals with the other public/js files; load order is in index.html.
const $ = (id) => document.getElementById(id);
const AGENT_NAME = (window.AGENT && window.AGENT.name) || "Monkey";
const wrap = $("wrap"), log = $("log");
// Visible chat height for the sticky permission card's max-height (Safari ignores cqh here).
new ResizeObserver(() => log.style.setProperty("--log-h", log.clientHeight + "px")).observe(log);
const MODE_LABEL = { auto: "Auto", default: "Manual", acceptEdits: "Accept edits", plan: "Plan mode", bypassPermissions: "Bypass permissions" };
const CLAUDE_MODES = [
  ["auto", "Auto"],
  ["default", "Manual"],
  ["acceptEdits", "Accept edits"],
  ["plan", "Plan mode"],
  ["bypassPermissions", "Bypass permissions"],
];
function loadSavedEnv() {
  try {
    const v = localStorage.getItem("env");
    if (v === "claude" || v === "agy" || v === "go") return v;
  } catch {}
  return "claude";
}
function saveEnv(env) {
  try { localStorage.setItem("env", env); } catch {}
}
const DEFAULT_ACP_MODEL = { agy: "gemini-4-neon-medium" };
const GO_DEFAULT_MODEL = "deepseek-v4.1-flash";
const initEnv = loadSavedEnv();
const state = {
  home: "", cwd: "", quickChatCwd: "", scratchDir: "", branch: null, sessionId: null, turns: 0, cost: 0, sessions: [], favorites: [], quickActions: [], openTok: 0,
  env: initEnv, backend: initEnv, acpModel: "", backends: {},
  lastAcpModel: { agy: "", go: "" },
  lastMode: { claude: "auto", agy: "auto", go: "auto" },
  lastEffort: { claude: "medium", go: "low" },
  lastUserPrompt: "",
  followLastAt: null, followModel: null,
};
if (initEnv === "go") { const ef = $("effort"); if (ef) ef.value = "low"; }
const sessionModels = new Map();
const isAcpSid = (id) => typeof id === "string" && /^agy:/.test(id);
function sidBackend(id) {
  if (isAcpSid(id)) return id.slice(0, id.indexOf(":"));
  const row = state.sessions.find((s) => s.id === id);
  if (row?.backend === "go") return "go";
  if (!row && id === state.sessionId && state.backend === "go") return "go";
  return "claude";
}
// Go is Claude Code on another gateway: everything Claude-only (side chat, /btw, rewind, slash list) works there too.
const claudeLike = () => state.backend === "claude" || state.backend === "go";
const rowBackendOf = (s) => (s?.backend === "agy" || s?.backend === "go" ? s.backend : "claude");
const matchesEnv = (s, env = state.env) => rowBackendOf(s) === env;
function isGoBlocked(cwd) {
  const dirs = state.backends?.go?.blockedDirs;
  if (!cwd || !Array.isArray(dirs) || !dirs.length) return false;
  const norm = cwd.replace(/\/+$/, "");
  return dirs.some((d) => {
    const b = String(d || "").replace(/\/+$/, "");
    return b && (norm === b || norm.startsWith(b + "/"));
  });
}
function goDefaultModel() {
  const list = state.backends?.go?.models || [];
  const def = state.backends?.go?.defaultModel || GO_DEFAULT_MODEL;
  if (Array.isArray(list) && list.includes(def)) return def;
  return (Array.isArray(list) && list[0]) || def;
}
function defaultAcpModel(backend) {
  if (backend === "go") return goDefaultModel();
  const list = state.backends?.[backend]?.models || [];
  if (!list.length) return "";
  const pref = DEFAULT_ACP_MODEL[backend];
  if (pref && list.some((m) => m.id === pref)) return pref;
  return list[0].id;
}
function getAcpModelObj(backend, modelId) {
  if (backend === "go") {
    const id = modelId || defaultAcpModel("go");
    return { id, name: id };
  }
  const list = state.backends?.[backend]?.models || [];
  const target = modelId || defaultAcpModel(backend);
  if (target) {
    const hit = list.find((m) => m.id === target);
    if (hit) return hit;
    return { id: target, name: target };
  }
  return list[0] || { id: "", name: "Antigravity" };
}
function shortModelName(name) {
  if (!name) return "";
  const s = name.replace(/^Gemini\s+\d+\s+/i, "");
  return s.length > 14 ? s.slice(0, 13) + "…" : s;
}
function syncModeSelect(backend = state.backend) {
  const sel = $("mode");
  if (!sel) return;
  const claudeLike = backend === "claude" || backend === "go";
  const hasRealModes = claudeLike || (state.backends?.[backend]?.modes || []).length > 0;
  const opts = claudeLike
    ? CLAUDE_MODES
    : (hasRealModes
        ? state.backends[backend].modes.map((m) => [m.id, m.name || m.id])
        : [["default", "Default"]]);
  sel.innerHTML = opts.map(([v, lbl]) => `<option value="${esc(v)}">${esc(lbl)}</option>`).join("");
  const want = state.lastMode[backend];
  if (want && opts.some(([v]) => v === want)) sel.value = want;
  else {
    sel.value = opts[0][0];
    if (hasRealModes) state.lastMode[backend] = sel.value;
  }
}
function setBackend(backend, modelId, remember = true) {
  const prev = state.backend;
  if ($("mode")?.value && (prev === "claude" || prev === "go" || (state.backends?.[prev]?.modes || []).length)) {
    state.lastMode[prev] = $("mode").value;
  }
  if (prev !== "agy" && $("effort")?.value) state.lastEffort[prev] = $("effort").value;
  const next = backend === "agy" || backend === "go" ? backend : "claude";
  state.env = next;
  state.backend = next;
  saveEnv(next);
  if (state.backend !== "claude") {
    const picked = modelId || state.lastAcpModel[state.backend] || defaultAcpModel(state.backend);
    state.acpModel = picked;
    if (picked && remember) state.lastAcpModel[state.backend] = picked;
  }
  if (prev !== state.backend) {
    if (state.backend === "claude" || state.backend === "go") {
      $("effort").value = state.lastEffort[state.backend] || (state.backend === "go" ? "low" : "medium");
    }
    syncModeSelect(state.backend);
  }
}
const ENV_LABEL = { claude: "Claude", agy: "Antigravity (agy)", go: "Go (claude-go, OpenCode Go plan)" };
const ENV_NAME = { claude: "Claude", agy: "Antigravity", go: "OpenCode Go" };
function renderHeaderEnv() {
  const el = $("hEnv"), env = state.backend;
  if (el.dataset.env === env) return;
  el.dataset.env = env;
  el.title = ENV_LABEL[env];
  el.innerHTML = `${envSvg(env, 18)}<span class="henv-name">${ENV_NAME[env]}</span>`;
}
function renderEnvSwitch() {
  const sw = $("envSwitch");
  if (!sw) return;
  sw.querySelectorAll(".env-btn").forEach((btn) => {
    const env = btn.dataset.env;
    const active = state.env === env;
    const unavail = env !== "claude" && state.backends?.[env]?.available === false;
    const label = ENV_LABEL[env] || env;
    btn.setAttribute("aria-checked", active ? "true" : "false");
    btn.classList.toggle("active", active);
    btn.disabled = unavail;
    btn.title = unavail ? (env === "go" ? "Go (not set up)" : `${label} (CLI not installed)`) : label;
  });
}
function fmtTok(n) {
  if (!n) return "0";
  if (n >= 950_000 && n <= 1_060_000) return "1M";
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
  if (n >= 100_000) return Math.round(n / 1000) + "k";
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + "k";
  return String(n);
}
// Several sessions can run at once. runs: sid → { before, events } for each turn in flight (events of the
// current turn, replayed when that session is opened). unread: finished while you were elsewhere.
// perms: open permission prompt id → sid (marks background sessions that wait for you).
const runs = new Map(), perms = new Map(), queued = new Map();
let ext = new Map(); // sessionId → { status: "busy" | "idle", app: "cli" | "desktop" | "other", pid }, open in another Claude process
let goRuns = new Map(); // sessionId → startedAt (ms), live claude-go processes
let goEnded = new Map(); // sessionId → { startedAt, endedAt }, a claude-go run that ended
const extOpen = () => !!state.sessionId && !runs.has(state.sessionId) && ext.has(state.sessionId);
function resumeCmd(sid, cwd) {
  return `cd '${String(cwd ?? "").replace(/'/g, "'\\''")}' && claude --resume ${sid}`;
}
const takenOver = new Map(); // sessionId → { time, cmd }, UI-only taken-over lines, kept until reload
const pad2 = (n) => String(n).padStart(2, "0");
function takenOverHtml(sid, rec) {
  const short = sid.length > 8 ? sid.slice(0, 8) + "…" : sid;
  return `<div class="sysline" data-sid="${esc(sid)}">Taken over from a terminal at ${esc(rec.time)} · there: <code>claude --resume ${esc(short)}</code> <button type="button" class="cp cpt" data-raw="${esc(rec.cmd)}" title="Copy resume command">copy</button></div>`;
}
const unread = new Set(JSON.parse(localStorage.getItem("unread") || "[]"));
const saveUnread = () => localStorage.setItem("unread", JSON.stringify([...unread]));
const busy = () => !!state.sessionId && runs.has(state.sessionId);

// Touch keyboards have no Shift+Enter, so there Enter adds a line and the Send button sends (Ctrl/Cmd+Enter still works).
const enterSends = (e) => e.key === "Enter" && !e.shiftKey && (e.ctrlKey || e.metaKey || !matchMedia("(pointer: coarse)").matches);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const trunc = (s, n = 4000) => (s && s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more chars)` : s);
const tilde = (p) => (p && state.home && p.startsWith(state.home) ? "~" + p.slice(state.home.length) : p);
const base = (p) => (p === state.home ? "~" : p.split("/").filter(Boolean).pop() || "/");
function inScratch(p) {
  const root = (state.scratchDir || "").replace(/\/+$/, "");
  if (!root || !p) return false;
  return p === root || p.startsWith(root + "/");
}
const folderName = (p) => (inScratch(p) ? "Scratch" : base(p));
const freshCwd = () => (inScratch(state.cwd) ? state.scratchDir : state.cwd);
const ago = (ms) => { const m = (Date.now() - ms) / 60000; return m < 60 ? `${Math.max(1, m | 0)}m` : m < 1440 ? `${(m / 60) | 0}h` : `${(m / 1440) | 0}d`; };
const dur = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m` : m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 60)}h`;
};
const hhmm = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
// Follow the bottom of a scroller while content streams in, until the reader scrolls up; reaching the bottom
// again (or force: own message, session opened) resumes it.
const following = new WeakMap(); // scroller -> { on, top }
function noteScroll(el, f) {
  if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) f.on = true;
  else if (el.scrollTop < f.top - 1) f.on = false;
  f.top = el.scrollTop;
}
document.addEventListener("scroll", (e) => { const f = following.get(e.target); if (f) noteScroll(e.target, f); }, true);
function scrollEnd(el, force) {
  let f = following.get(el);
  if (f) noteScroll(el, f); // a scroll whose event has not fired yet
  else following.set(el, (f = { on: true, top: 0 }));
  if (force) f.on = true;
  if (!f.on) return;
  el.scrollTop = el.scrollHeight;
  f.top = el.scrollTop;
}
const scroll = (force) => scrollEnd(renderTarget === wrap ? log : renderTarget, force);
function b64u(buf) {
  if (!buf) return "";
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64u(s) {
  const b = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b.padEnd(b.length + (4 - (b.length % 4)) % 4, "="));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
async function checkAuth(r) {
  if (r.status === 401) {
    try {
      const j = await r.clone().json();
      if (j && j.error === "Login required") location.href = "/login.html" + location.search;
    } catch {}
  }
  return r;
}
const post = async (path, body) => {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  return checkAuth(r);
};
const getJson = async (url, opts) => {
  const r = await fetch(url, opts);
  await checkAuth(r);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
};
let renderTarget = wrap;
let renderIdx = null; // history index of the message being replayed: tags its prompt bubble so review cards can sit next to it
let openToolMap = null; // tool id -> step, while a history page is replayed
function htmlEl(html) {
  const t = document.createElement("template");
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}
function add(html) {
  if (renderTarget === wrap) wrap.querySelector(".empty")?.remove();
  renderTarget.insertAdjacentHTML("beforeend", html.trim());
  const el = renderTarget.lastElementChild;
  if (!state.opening && el) el.classList.add("enter");
  if (!state.opening) scroll();
  return el;
}

// ---------- renderers (live stream + replay) ----------
// Fenced code in these languages gets a Run button that types it into the terminal panel.
const SHELL_LANGS = new Set(["bash", "sh", "shell", "zsh", "console"]);
// imgs: data URLs. uuid: the transcript id of this prompt, the target of Rewind (absent while it is queued).
// Dropped text files travel inside the prompt as <attached-file> blocks; they show as chips here.
const ATTACHED = /\n*<attached-file name="([^"]*)" size="(\d+)">\n[\s\S]*?\n<\/attached-file>/g;
const kb = (n) => (n < 1024 ? n + " B" : Math.round(n / 1024) + " KB");
function userHTML(t) {
  const chips = [];
  t = t.replace(ATTACHED, (_, name, size) => (chips.push(`<span class="fchip">${icon("file", 13)}<span>${esc(name)}</span><small>${kb(+size)}</small></span>`), ""));
  const body = esc(t).replace(/(^|\s)@([\w./-]*[\w/-])/g, (m, pre, p) => `${pre}<code class="path mention" data-path="${p}" title="Open in Files">@${p}</code>`);
  return body + (chips.length ? `<div class="fchips">${chips.join("")}</div>` : "");
}
const addUser = (t, imgs = [], uuid) => {
  const showRw = !!uuid && state.backend === "claude";
  const el = add(`<div class="user"${uuid ? ` data-uuid="${esc(uuid)}"` : ""}${renderIdx != null ? ` data-idx="${renderIdx}"` : ""}>${imgs.length ? `<div class="imgs">${imgs.map((u) => `<img src="${esc(u)}" alt="" loading="lazy">`).join("")}</div>` : ""}${userHTML(t)}`
    + (showRw ? `<div class="uacts"><button type="button" class="rw" title="Rewind to here" aria-label="Rewind to here">${icon("rotate-ccw", 14)}</button></div>` : "") + `</div>`);
  el._text = t.replace(ATTACHED, "");
  if (!state.opening && typeof flyIn === "function") flyIn(el);
  add(`<div class="who">${typeof whoHTML === "function" ? whoHTML() : `${monkeyHTML("idle", 24)}<span>${esc(AGENT_NAME)}</span>`}</div>`);
  if (!state.opening) scroll(true);
};

// ---------- attachments (paste / drop anywhere / 📎): images, and text files inlined into the prompt ----------
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MAX_TEXT_FILE = 200 * 1024;
let images = []; // { mediaType, data (base64), url (data URL) } or a text file { name, size, text }
function renderAttach() {
  $("attach").innerHTML = images.map((im, i) => im.text != null
    ? `<div class="fchip">${icon("file", 13)}<span>${esc(im.name)}</span><small>${kb(im.size)}</small><button type="button" data-rm="${i}" title="Remove" aria-label="Remove">${icon("x", 12)}</button></div>`
    : `<div class="thumb"><img src="${im.url}" alt=""><button type="button" data-rm="${i}" title="Remove" aria-label="Remove">${icon("x", 12)}</button></div>`).join("");
  render();
}
// The prompt as sent: typed text, then each attached text file.
const withFiles = (text, atts) => text + atts.filter((a) => a.text != null)
  .map((a) => `\n\n<attached-file name="${a.name.replace(/"/g, "'")}" size="${a.size}">\n${a.text}\n</attached-file>`).join("");
async function addTextFile(f) {
  if (f.size > MAX_TEXT_FILE) return alert(`${f.name} is over 200 KB. Only text files up to 200 KB can be attached.`);
  const buf = new Uint8Array(await f.arrayBuffer());
  if (buf.subarray(0, 8000).includes(0)) return alert(`${f.name} is not a text file. Attach images or text/code files.`);
  images.push({ name: f.name, size: f.size, text: new TextDecoder().decode(buf) });
  renderAttach();
}
// Shrink an image before it is sent: the API scales anything over 1568px on the long edge down anyway, and
// WebP is several times smaller than a PNG screenshot, so the stored transcript (re-sent on every open) stays light.
async function shrinkImage(f) {
  if (f.type === "image/gif") return f; // may be animated
  try {
    const bmp = await createImageBitmap(f), k = Math.min(1, 1568 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    const b = await new Promise((r) => c.toBlob(r, "image/webp", 0.85));
    return b?.type === "image/webp" && (b.size < f.size || k < 1) ? b : f; // no WebP encoder (old Safari): keep the original
  } catch { return f; }
}
let pendingImages = 0;
function addFiles(files) {
  for (const f of files) {
    if (!IMAGE_TYPES.includes(f.type)) { addTextFile(f); continue; }
    if (f.size > 30 * 1024 * 1024) { alert(`${f.name || "Image"} is over 30 MB.`); continue; }
    if (images.length + pendingImages >= 10) { alert("Up to 10 images per message."); break; }
    pendingImages++;
    shrinkImage(f).then((b) => {
      if (b.size > 5 * 1024 * 1024) { pendingImages--; return alert(`${f.name || "Image"} is over 5 MB.`); }
      const r = new FileReader();
      r.onload = () => { pendingImages--; images.push({ mediaType: b.type, data: r.result.split(",")[1], url: r.result }); renderAttach(); };
      r.onerror = () => pendingImages--;
      r.readAsDataURL(b);
    });
  }
}
$("attach").addEventListener("click", (e) => { const i = e.target.closest("[data-rm]")?.dataset.rm; if (i != null) { images.splice(+i, 1); renderAttach(); } });
$("prompt").addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
  if (files.length) { e.preventDefault(); addFiles(files); }
});
$("attachBtn").addEventListener("click", () => $("fileInput").click());
$("fileInput").addEventListener("change", (e) => { addFiles(e.target.files); e.target.value = ""; });
// Drop anywhere on the chat side: an overlay shows while files are dragged over it.
{
  const main = document.querySelector("main"), hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes("Files");
  let depth = 0;
  const end = () => { depth = 0; main.classList.remove("dropping"); };
  main.addEventListener("dragenter", (e) => { if (hasFiles(e)) { depth++; main.classList.add("dropping"); } });
  main.addEventListener("dragleave", (e) => { if (hasFiles(e) && --depth <= 0) end(); });
  main.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  main.addEventListener("drop", (e) => { if (!hasFiles(e)) return; e.preventDefault(); end(); addFiles(e.dataTransfer.files); $("prompt").focus(); });
}
// Thinking streams into an open block, then folds up once the answer or a tool starts (like the Claude app).
function addThinking(t, fresh) {
  const last = lastSteps()?._steps.at(-1);
  if (fresh || !last?.think || !last.running) return addStep({ think: true, text: t, running: !fresh });
  last.text += t;
  if (last.el) last.el.lastElementChild.textContent += t;
  if (!state.opening) scroll();
}
function thinkRow(s) {
  const d = htmlEl(`<details class="think${s.running ? " live" : ""}"${s.running ? " open" : ""}><summary>💭 Thinking</summary><div></div></details>`);
  d.lastElementChild.textContent = s.text;
  return d;
}
function foldThinking() {
  for (const g of renderTarget.querySelectorAll(".steps")) {
    const s = g._steps.at(-1);
    if (!s.think || !s.running) continue;
    s.running = false;
    if (s.el) { s.el.classList.remove("live"); s.el.open = false; }
    touchSteps(g);
  }
}
const PATH_EXTS = new Set([
  "php", "phtml", "js", "mjs", "cjs", "ts", "tsx", "jsx", "css", "scss", "less",
  "json", "xml", "md", "html", "yml", "yaml", "sh", "py", "go", "rs", "toml",
  "ini", "csv", "txt", "lock", "conf", "sql", "vue", "twig", "graphqls", "neon", "dist", "env"
]);

// An HTML file anywhere in the home folder ("file:///…/a.html?x", "/…/a.html", "~/a.html") → its absolute path: the Files panel
// previews it, so a mockup opens from any device and any project.
function htmlPath(s) {
  const m = /^(file:\/\/)?((?:~|\/)[^\s?#]*\.html?)(?:[?#]\S*)?$/i.exec(String(s).trim());
  if (!m || !state.home) return null;
  let p = m[2].replace(/^~(?=\/)/, state.home);
  if (m[1]) try { p = decodeURIComponent(p); } catch {}
  return p.startsWith(state.home + "/") ? p : null;
}
// The server reads any file under the home folder, so links anywhere in it open in the Files panel.
const inHome = (p) => typeof state !== "undefined" && !!state?.home && p.startsWith(state.home + "/");
function looksLikePath(s) {
  const html = htmlPath(s);
  if (html) return html;
  if (typeof s !== "string" || !s || s.length > 200 || /\s/.test(s)) return null;
  if (/^([-$<]|~(?!\/))/.test(s) || s.includes("://") || s.endsWith("/")) return null;
  let clean = s.replace(/:\d+$/, "");
  if (!clean || clean.endsWith("/")) return null;
  if (clean.startsWith("~/")) clean = typeof state !== "undefined" && state?.home ? state.home + clean.slice(1) : "";
  if (clean.startsWith("/") && !inHome(clean)) return null;
  if (!clean) return null;
  const last = clean.split("/").pop();
  if (!last) return null;
  const dot = last.lastIndexOf(".");
  if (dot === -1) return null;
  const ext = last.slice(dot + 1).toLowerCase();
  if (!PATH_EXTS.has(ext)) return null;
  return clean;
}

// A markdown link target that is a file ("src/a.ts:12", "./a.md#L3", "~/x/y"), resolved from the session folder, as a file:// URL, else null.
function fileTarget(target) {
  if (!state.cwd || !/[/.]/.test(target) || /^(#|\/\/|[a-z][a-z\d+.-]*:(?!\d))/i.test(target)) return null;
  const path = target.replace(/^~(?=\/)/, state.home || "~").replace(/:(\d+)(?:-(\d+)|:\d+)?$/, (_, a, b) => `#L${a}${b ? "-" + b : ""}`);
  try {
    const u = new URL(path, `file://${encodeURI(state.cwd)}/`);
    return `file://${u.pathname}${u.hash}`;
  } catch { return null; }
}

// Tiny safe markdown renderer: everything is escaped first, then a limited set of syntax is turned into tags.
// rawHtml (file preview only): inline tags and markdown images go through it one tag at a time; without it they stay text.
function mdInline(t, rawHtml = null) {
  const codes = [];
  t = t.replace(/`([^`\n]+)`/g, (_, c) => (codes.push(c), `\u0000c${codes.length - 1}\u0000`));
  t = t.replace(/(?<![\w(\[])file:\/\/\/[^\s()\[\]<>"'*\u0000]+?\.html?(?:[?#][^\s()*\u0000]*?)?(?=[.,;:!?*]*(?:\s|$))/gi, (c) => (codes.push(c), `\u0000c${codes.length - 1}\u0000`));
  const tags = [];
  if (rawHtml) t = t.replace(/<\/?[a-z][\w-]*(?:\s[^<>]*)?\/?>/gi, (tag) => (tags.push(rawHtml(tag)), `\u0000h${tags.length - 1}\u0000`));
  const imgs = [];
  if (rawHtml) t = t.replace(/!\[([^\]]*)\]\(([^\s()\u0000]+)(?:\s+"[^"]*")?\)/g, (_, alt, src) => (imgs.push(rawHtml(`<img src="${esc(src)}" alt="${esc(alt)}">`)), `\u0000i${imgs.length - 1}\u0000`));
  const fileLinks = [];
  t = t.replace(/\[([^\]]+)\]\((file:\/\/[^\s)]+)\)/g, (_, label, url) => {
    fileLinks.push({ label, url });
    return `\u0000f${fileLinks.length - 1}\u0000`;
  });
  t = t.replace(/(?<!!)\[([^\]]+)\]\(([^\s()\u0000]+)\)/g, (all, label, target) => {
    const url = fileTarget(target);
    if (!url) return all;
    fileLinks.push({ label: label.replace(/\u0000c(\d+)\u0000/g, (_, i) => codes[+i]), url });
    return `\u0000f${fileLinks.length - 1}\u0000`;
  });
  const links = [];
  t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, text, url) => {
    links.push({ text, url });
    return `\u0000l${links.length - 1}\u0000`;
  });
  t = esc(t).replace(/https?:\/\/[^\s\u0000]+/g, (url) => {
    let trail = "";
    while (url.length > 0) {
      if (/[.,;:!?)*_~\'\"]$/.test(url)) {
        trail = url.slice(-1) + trail;
        url = url.slice(0, -1);
      } else if (url.endsWith("&quot;")) {
        trail = "&quot;" + trail;
        url = url.slice(0, -6);
      } else if (url.endsWith("&gt;")) {
        trail = "&gt;" + trail;
        url = url.slice(0, -4);
      } else {
        break;
      }
    }
    if (url === "https://" || url === "http://") return url + trail;
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>` + trail;
  })
    .replace(/\*\*\*([^*\n]+)\*\*\*/g, "<strong><em>$1</em></strong>")
    .replace(/\*\*([^*\n]+)\*\*|__([^_\n]+)__/g, (_, a, b) => `<strong>${a ?? b}</strong>`)
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s).,;:!?])/g, "$1<em>$2</em>")
    .replace(/~~([^~\n]+)~~/g, "<del>$1</del>");

  t = t.replace(/\u0000f(\d+)\u0000/g, (_, i) => {
    const { label, url } = fileLinks[+i];
    let raw = url.slice(7); // strip "file://"
    let hash = "";
    const hi = raw.indexOf("#");
    if (hi >= 0) { hash = raw.slice(hi); raw = raw.slice(0, hi); }
    try { raw = decodeURIComponent(raw); } catch {}
    const lm = hash.match(/^#L(\d+)(?:-L?(\d+))?$/i);
    const lineSuffix = lm ? `:${lm[1]}${lm[2] ? "-" + lm[2] : ""}` : "";
    let display = state.home && label.startsWith(state.home + "/") ? tilde(label) : label;
    if (lineSuffix && !display.includes(":") && !display.includes("#L")) display += lineSuffix;
    const tip = tilde(raw) + hash;
    raw = htmlPath(url) ?? raw;
    if (inHome(raw) || htmlPath(raw)) {
      return `<code class="path" data-path="${esc(raw)}" title="Open in Files: ${esc(tip)}">${esc(display)}</code>`;
    }
    return `<code class="path-ext" title="${esc(tip)}">${esc(display)}</code>`;
  });

  t = t.replace(/\u0000l(\d+)\u0000/g, (_, i) => {
    const l = links[+i];
    return `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.text)}</a>`;
  });

  t = t.replace(/\u0000i(\d+)\u0000/g, (_, i) => imgs[+i]);
  t = t.replace(/\u0000h(\d+)\u0000/g, (_, i) => tags[+i]);
  return t.replace(/\u0000c(\d+)\u0000/g, (_, i) => {
    const c = codes[+i];
    if (/^https?:\/\/\S+$/.test(c)) {
      return `<a href="${esc(c)}" target="_blank" rel="noopener noreferrer"><code>${esc(c)}</code></a>`;
    }
    const display = state.home && c.startsWith(state.home + "/") ? tilde(c) : c;
    const dataPath = looksLikePath(c);
    if (dataPath) {
      return `<code class="path" data-path="${esc(dataPath)}" title="Open in Files: ${esc(tilde(dataPath))}">${esc(display)}</code>`;
    }
    return `<code>${esc(display)}</code>`;
  });
}
const draftHTML = (body, title = "Draft") => `<div class="draft" data-raw="${esc(body)}"><div class="draft-h"><span>${esc(title)}</span><button class="cp cpt" data-copy="md" title="Copy markdown">${icon("copy", 14)} Copy</button><button class="cp cpt" data-copy="text" title="Copy as plain text">Copy text</button></div><div class="draft-b">${md(body)}</div></div>`;
// rawHtml: optional sanitizer; when given, HTML blocks (a line starting with a tag, up to a blank line) go through it instead of being escaped.
function md(src, top = false, rawHtml = null) {
  const L = src.replace(/\r/g, "").split("\n"), out = [], hrList = [];
  const cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  const isRow = (l) => l != null && l.includes("|");
  const isSep = (l) => l != null && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l) && l.includes("-");
  const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  for (let i = 0; i < L.length; ) {
    const l = L[i];
    let m;
    if ((m = l.match(/^\s*(```|~~~)\s*(\S*)/))) {
      const buf = []; i++;
      while (i < L.length && !L[i].trim().startsWith(m[1])) buf.push(L[i++]);
      i++;
      const lang = (m[2] || "").toLowerCase();
      const body = buf.join("\n");
      if (lang === "draft") {
        out.push(draftHTML(body));
      } else {
        let codeHtml;
        if (lang && window.hljs?.getLanguage(lang) && body.length < 200000) {
          try {
            codeHtml = hljs.highlight(body, { language: lang, ignoreIllegals: true }).value;
          } catch (_) {
            codeHtml = esc(body);
          }
        } else {
          codeHtml = esc(body);
        }
        const page = htmlPath(body);
        const run = SHELL_LANGS.has(lang) && body.trim() ? `<button class="cp run" title="Run in terminal" aria-label="Run in terminal">${icon("play", 14)}</button>` : "";
        out.push(`<div class="code${run ? " runnable" : ""}">${lang ? `<span class="lang">${esc(lang)}</span>` : ""}${run}<button class="cp" title="Copy">${icon("copy", 14)}</button><pre class="hljs"><code${page ? ` class="path" data-path="${esc(page)}" title="Open in Files: ${esc(tilde(page))}"` : ""}>${codeHtml}</code></pre></div>`);
      }
    } else if (!l.trim()) i++;
    else if (rawHtml && /^\s*<\/?[a-z][\w-]*(\s|\/?>|$)/i.test(l)) {
      const buf = []; while (i < L.length && L[i].trim()) buf.push(L[i++]);
      out.push(rawHtml(buf.join("\n")));
    }
    else if ((m = l.match(/^(#{1,6})\s+(.*)$/))) { const n = Math.min(4, m[1].length); out.push(`<h${n}>${mdInline(m[2], rawHtml)}</h${n}>`); i++; }
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) {
      out.push("<hr>");
      if (top) hrList.push({ outIdx: out.length - 1, lineIdx: i });
      i++;
    } else if (isRow(l) && isSep(L[i + 1])) {
      const head = cells(l); i += 2; const rows = [];
      while (i < L.length && isRow(L[i]) && L[i].trim()) rows.push(cells(L[i++]));
      out.push(`<div class="tbl"><table><thead><tr>${head.map((c) => `<th>${mdInline(c, rawHtml)}</th>`).join("")}</tr></thead><tbody>${
        rows.map((r) => `<tr>${head.map((_, k) => `<td>${mdInline(r[k] ?? "", rawHtml)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
    } else if (l.startsWith(">")) {
      const buf = []; while (i < L.length && L[i].startsWith(">")) buf.push(L[i++].replace(/^>\s?/, ""));
      const raw = buf.join("\n");
      out.push(`<blockquote data-raw="${esc(raw)}"><button class="cp" title="Copy">${icon("copy", 14)}</button>${md(raw, false, rawHtml)}</blockquote>`);
    } else if ((m = l.match(item))) {
      const ordered = /\d/.test(m[2]), base = m[1].length, buf = [];
      while (i < L.length && (L[i].match(item) || (L[i].trim() && /^\s{2,}/.test(L[i]))) ) buf.push(L[i++]);
      // split into top-level items; deeper-indented lines become a nested list inside the item
      const items = [];
      for (const b of buf) {
        const im = b.match(item);
        if (im && im[1].length <= base + 1) items.push({ t: im[3], sub: [] });
        else if (items.length) items.at(-1).sub.push(b.slice(Math.min(base + 2, b.length - b.trimStart().length)));
      }
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}>${items.map((it) => `<li>${mdInline(it.t, rawHtml)}${it.sub.length ? md(it.sub.join("\n"), false, rawHtml) : ""}</li>`).join("")}</${tag}>`);
    } else {
      const buf = [];
      while (i < L.length && L[i].trim() && !/^\s*(```|~~~|#{1,6}\s|>)/.test(L[i]) && !L[i].match(item) && !(isRow(L[i]) && isSep(L[i + 1]))) buf.push(L[i++]);
      if (!buf.length) buf.push(L[i++]);
      out.push(`<p>${buf.map((b) => mdInline(b, rawHtml)).join("<br>")}</p>`);
    }
  }
  if (top && hrList.length >= 2) {
    for (let k = hrList.length - 2; k >= 0; k--) {
      const hrA = hrList[k], hrB = hrList[k + 1];
      const count = hrB.outIdx - hrA.outIdx - 1;
      if (count <= 0) continue;
      const items = out.slice(hrA.outIdx + 1, hrB.outIdx);
      const isSingleDraftOrCode = items.length === 1 && /^<div class="(draft|code)"/.test(items[0]);
      if (isSingleDraftOrCode) continue;
      const raw = L.slice(hrA.lineIdx + 1, hrB.lineIdx).join("\n").trim();
      const wrapped = `<div class="sect" data-raw="${esc(raw)}"><button class="cp" title="Copy section">${icon("copy", 14)}</button>${items.join("")}</div>`;
      out.splice(hrA.outIdx + 1, count, wrapped);
    }
  }
  return out.join("");
}
let mdPending = new Set();
let mdNotBefore = 0; // a render redoes the whole reply, so a long one waits 4x its cost before the next
function flushMarkdown(skipScroll = false) {
  flushSteps();
  if (!mdPending.size) return;
  const t0 = performance.now();
  const batch = mdPending;
  mdPending = new Set();
  for (const e of batch) {
    e.innerHTML = (isUsageText(e._raw) ? usageCard(e._raw) : md(e._raw, true)) + `<button class="cp msgcp" title="Copy response">${icon("copy", 14)}</button>`;
    if (typeof inkStream === "function") inkStream(e);
  }
  if (!skipScroll) {
    const host = batch.values().next().value?.closest?.(".sc-log") || log;
    scrollEnd(host);
  }
  const t1 = performance.now();
  mdNotBefore = t1 + 4 * (t1 - t0);
}
function renderText(el) {
  mdPending.add(el);
  if (mdPending.size !== 1 || state.opening) return;
  const wait = mdNotBefore - performance.now();
  if (wait > 16) setTimeout(flushMarkdown, wait);
  else requestAnimationFrame(() => flushMarkdown(false));
}
// Copy buttons: code block copies its text, the one under a reply copies the raw markdown.
wrap.addEventListener("click", (ev) => {
  const r = ev.target.closest("button.run");
  if (r) {
    ev.preventDefault();
    ev.stopPropagation();
    const code = r.closest(".code");
    let cmd = code.querySelector("code").textContent;
    // ```console blocks show "$ cmd" followed by output: run only the prompt lines.
    if (code.querySelector(".lang")?.textContent === "console") cmd = cmd.split("\n").filter((l) => /^\s*\$ /.test(l)).map((l) => l.replace(/^\s*\$ /, "")).join("\n");
    const orig = (r._orig ??= r.innerHTML);
    clearTimeout(r._t);
    r.innerHTML = `<span class="spin">${icon("refresh-cw", 14)}</span>`;
    runInTerm(cmd).then(
      () => { r.innerHTML = icon("check", 14); r._t = setTimeout(() => (r.innerHTML = orig), 1500); },
      (err) => { r.innerHTML = orig; alert(`Terminal: ${err.message || err}`); });
    return;
  }
  const b = ev.target.closest("button.cp");
  if (b) {
    ev.preventDefault();
    ev.stopPropagation();
    let t = "";
    if (b.classList.contains("msgcp")) {
      t = b.closest(".text")._raw;
    } else if (b.closest(".code")) {
      t = b.closest(".code").querySelector("code").textContent;
    } else if (b.dataset.copy === "text") {
      t = b.closest(".draft").querySelector(".draft-b").innerText;
    } else {
      t = b.closest("[data-raw]")?.dataset.raw ?? "";
    }
    navigator.clipboard.writeText(t).then(() => {
      const orig = (b._orig ??= b.innerHTML);
      clearTimeout(b._t);
      if (b.classList.contains("cpt")) {
        b.textContent = "Copied";
      } else {
        b.innerHTML = icon("check", 14);
      }
      b._t = setTimeout(() => (b.innerHTML = orig), 1500);
    });
    return;
  }
  const cp = ev.target.closest("code.path");
  if (cp) {
    ev.preventDefault();
    ev.stopPropagation();
    if (typeof openFile === "function" && cp.dataset.path) {
      openFile(cp.dataset.path);
    }
    return;
  }
  const qa = ev.target.closest("[data-qact]");
  if (qa) {
    ev.preventDefault();
    const act = qa.dataset.qact;
    const prevPrompt = state.lastUserPrompt || "";
    if (act === "claude-sonnet") {
      setBackend("claude");
      $("model").value = "sonnet";
    } else if (act === "agy-claude") {
      const m = (state.backends?.agy?.models || []).find((x) => x.id.toLowerCase().includes("claude"));
      if (m) setBackend("agy", m.id);
    }
    if (typeof redrawSessions === "function") redrawSessions();
    newSession(state.cwd).then(() => {
      $("prompt").value = prevPrompt;
      render();
      $("prompt").focus();
    });
  }
});
function addText(t, fresh) {
  const last = renderTarget.lastElementChild;
  let el;
  if (!fresh && last?.classList.contains("text")) { el = last; el._raw += t; }
  else { el = add('<div class="text"></div>'); el._raw = t; }
  if (state.opening) el._inkLen = Infinity; // replayed: no ink fade (renderText runs after opening ends)
  renderText(el);
}
const filePathOf = (i) => {
  if (!i || typeof i !== "object") return "";
  const p = i.file_path ?? i.path ?? i.Path ?? i.FilePath ?? i.TargetFile;
  return typeof p === "string" ? p : "";
};
const argOf = (i) => {
  if (!i || typeof i !== "object") return "";
  const direct = filePathOf(i)
    || i.command || i.CommandLine || i.cmd
    || i.pattern || i.Pattern || i.query || i.Query
    || i.url || i.Url || i.URL
    || i.description || i.toolSummary;
  if (typeof direct === "string" && direct) return direct;
  return Object.keys(i).length ? JSON.stringify(i) : "";
};
const ACP_KIND_LABELS = {
  execute: "Run",
  read: "Read",
  edit: "Edit",
  search: "Search",
  fetch: "Fetch",
  delete: "Delete",
  move: "Move",
};
// Normalize ACP tool calls (e.g. agy puts the full command or "File <path>" into title, with PascalCase rawInput)
// into a short label + clean monospace arg matching Claude tool rows.
function formatTool(name, input, kind) {
  const rawName = String(name || "tool").trim();
  const filePath = filePathOf(input);
  const rawArg = argOf(input);
  if (!kind) return { label: rawName, arg: rawArg, filePath };
  const kindLabel = ACP_KIND_LABELS[kind];
  if (kindLabel) {
    if (/^File\s+/i.test(rawName)) {
      const stripped = rawName.replace(/^File\s+/i, "").trim();
      return { label: kindLabel, arg: stripped || (filePath ? tilde(filePath) : rawArg), filePath };
    }
    const isJsonFallback = rawArg.startsWith("{") && rawArg.endsWith("}");
    if (/\s/.test(rawName)) {
      // Prefixed ACP titles like "write_file hello.txt" or "run_command npm test" have a clean arg in rawInput;
      // raw shell commands like "ssh -o ..." should display the command itself instead of JSON fallback.
      const arg = !isJsonFallback && rawArg && /^[a-z0-9_.-]+\s+/i.test(rawName) && rawName.includes(rawArg)
        ? rawArg
        : rawName;
      return { label: kindLabel, arg, filePath };
    }
    return { label: rawName, arg: isJsonFallback ? "" : rawArg, filePath };
  }
  const isDupJson = rawArg.startsWith("{") && filePath && rawName.includes(filePath.split("/").pop() || "");
  return { label: rawName, arg: isDupJson ? "" : rawArg, filePath };
}
function inputBody(name, i, kind, displayArg) {
  const lines = (s, cls, sign) => String(s).split("\n").map((l) => `<span class="${cls}">${sign} ${esc(l)}</span>`).join("");
  if (name === "Edit" && i && "old_string" in i) return { cls: "", html: lines(i.old_string, "del", "-") + lines(i.new_string, "add", "+") };
  if (name === "MultiEdit" && Array.isArray(i?.edits)) {
    return { cls: "", html: i.edits.map((e) => lines(e.old_string ?? "", "del", "-") + lines(e.new_string ?? "", "add", "+")).join("\n") };
  }
  if (i && typeof i.Target === "string" && typeof i.Replacement === "string") {
    return { cls: "", html: lines(i.Target, "del", "-") + lines(i.Replacement, "add", "+") };
  }
  if (Array.isArray(i?.Edits) && i.Edits.some((e) => typeof e?.Target === "string")) {
    return { cls: "", html: i.Edits.map((e) => lines(e.Target ?? "", "del", "-") + lines(e.Replacement ?? "", "add", "+")).join("\n") };
  }
  if (name === "Write" && i?.content != null) return { cls: "", html: esc(trunc(i.content, 1500)) };
  if (name === "ExitPlanMode" && i?.plan) return { cls: "", html: esc(i.plan) };
  const cmd = i?.command ?? i?.CommandLine ?? i?.cmd;
  if (typeof cmd === "string" && (cmd.length > 72 || cmd.includes("\n"))) {
    return { cls: "in", html: esc(`$ ${trunc(cmd, 2000)}`) };
  }
  if (kind === "execute" && displayArg && (displayArg.length > 72 || displayArg.includes("\n"))) {
    return { cls: "in", html: esc(`$ ${trunc(displayArg, 2000)}`) };
  }
  return null;
}
function toolMeta(name, kind) {
  if (name === "Read" || name === "LS") return { icon: "book-open", cls: "read" };
  if (name === "Grep" || name === "Glob") return { icon: "search", cls: "read" };
  if (name === "Edit" || name === "Write" || name === "MultiEdit" || name === "NotebookEdit") return { icon: "square-pen", cls: "edit" };
  if (name === "Bash") return { icon: "square-terminal", cls: "bash" };
  if (name === "WebSearch" || name === "WebFetch") return { icon: "globe", cls: "web" };
  if (name === "Task" || name === "Agent") return { icon: "users", cls: "agent" };
  if (name === "TodoWrite") return { icon: "list-checks", cls: "todo" };
  if (kind === "edit") return { icon: "square-pen", cls: "edit" };
  if (kind === "execute") return { icon: "square-terminal", cls: "bash" };
  if (kind === "read") return { icon: "book-open", cls: "read" };
  if (kind === "search") return { icon: "search", cls: "read" };
  if (kind === "fetch") return { icon: "globe", cls: "web" };
  return { icon: "wrench", cls: "other" };
}
function countLines(s) {
  if (typeof s !== "string" || !s.length) return 0;
  return s.split("\n").length;
}
function toolDiffBadges(name, input) {
  if (!input || typeof input !== "object") return "";
  let add = 0, del = 0;
  if (name === "Edit" && ("old_string" in input || "new_string" in input)) {
    del = countLines(input.old_string);
    add = countLines(input.new_string);
  } else if (name === "MultiEdit" && Array.isArray(input.edits)) {
    for (const e of input.edits) {
      del += countLines(e?.old_string);
      add += countLines(e?.new_string);
    }
  } else if (typeof input.Target === "string" && typeof input.Replacement === "string") {
    del = countLines(input.Target);
    add = countLines(input.Replacement);
  } else if (Array.isArray(input.Edits)) {
    for (const e of input.Edits) {
      del += countLines(e?.Target);
      add += countLines(e?.Replacement);
    }
  } else if (name === "Write" && typeof input.content === "string") {
    add = countLines(input.content);
  } else {
    return "";
  }
  const parts = [];
  if (add > 0) parts.push(`<span class="diff-badge add">+${add}</span>`);
  if (del > 0) parts.push(`<span class="diff-badge del">\u2212${del}</span>`);
  return parts.length ? `<span class="tool-badges">${parts.join("")}</span>` : "";
}
function addTool(id, name, input, kind) {
  // client-draft mod (~/.claude/mods): its card only renders in Claude Code, so show it as our draft card.
  if (/__show_draft$/.test(name) && typeof input?.markdown === "string") return add(draftHTML(input.markdown, input.title || "Draft"));
  addStep({ id, name, input, kind, running: true });
}
function toolRow(s) {
  const { name, input, kind } = s;
  const { label, arg, filePath } = formatTool(name, input, kind);
  const body = inputBody(name, input, kind, arg);
  const meta = toolMeta(name, kind);
  const badges = toolDiffBadges(name, input);
  const open = name === "ExitPlanMode" && !!body;
  const argAttr = filePath ? ` data-file="${esc(filePath)}" title="Open in Files"` : (arg ? ` title="${esc(arg)}"` : "");
  const bodyHtml = body ? `<pre${body.cls ? ` class="${body.cls}"` : ""}>${body.html}</pre>` : "";
  const row = htmlEl(`<details class="tool" data-id="${esc(s.id)}"${open ? " open" : ""}>
    <summary><span class="tool-ic is-${meta.cls}" aria-hidden="true">${icon(meta.icon, 14)}</span><span class="name">${esc(label)}</span><span class="arg mono"${argAttr}>${esc(arg)}</span>${badges}</summary>
    ${bodyHtml}<pre class="out"></pre></details>`);
  if (s.running && !state.opening) {
    row.classList.add("enter");
    if (badges && typeof odometer === "function") odometer(row);
  }
  s.el = row;
  syncToolRow(s);
  return row;
}
function syncToolRow(s) {
  s.el.classList.toggle("running", s.running);
  s.el.classList.toggle("denied", !!s.isError);
  s.el.querySelector(".out").textContent = s.result ?? "running…";
}
function setToolResult(id, content, isError) {
  const s = findStep(id);
  if (!s) return;
  s.running = false;
  s.isError = !!isError;
  s.result = trunc(content) || "(no output)";
  if (s.el) syncToolRow(s);
  touchSteps(s.group);
}
const toText = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => (b.type === "text" ? b.text : `[${b.type}]`)).join("\n") : "");

function permBody(name, input) {
  const inp = input && typeof input === "object" ? input : {};
  if (name === "Bash" && typeof inp.command === "string") {
    const desc = inp.description ? `<div class="perm-desc">${esc(inp.description)}</div>` : "";
    return `${desc}<pre class="perm-code">${esc(trunc(inp.command, 3000))}</pre>`;
  }
  if (name === "Edit" || name === "Write" || name === "MultiEdit") {
    const fp = filePathOf(inp);
    const path = fp ? `<div class="perm-path mono">${esc(tilde(fp))}</div>` : "";
    const diff = inputBody(name, inp)?.html;
    const code = diff || esc(trunc(JSON.stringify(inp, null, 2), 3000));
    return `${path}<pre class="perm-code">${code}</pre>`;
  }
  if (name === "ExitPlanMode" && inp.plan) {
    return `<pre class="perm-code">${esc(trunc(inp.plan, 3000))}</pre>`;
  }
  return `<pre class="perm-code">${esc(trunc(JSON.stringify(inp, null, 2), 3000))}</pre>`;
}

function addPermission({ id, name, input }) {
  if (name === "AskUserQuestion" && Array.isArray(input?.questions)) return addQuestions(id, input.questions);
  const monkey = typeof monkeyHTML === "function" ? monkeyHTML("permission", 44) : "";
  const title = name === "ExitPlanMode"
    ? "Approve this plan and start editing?"
    : `${esc(AGENT_NAME)} wants to use <span class="mono">${esc(name)}</span>`;
  const card = add(`<div class="perm" data-perm="${esc(id)}">
    <div class="perm-head">
      <div class="perm-monkey">${monkey}</div>
      <div class="perm-titles">
        <div class="perm-kicker"><span class="perm-dot" aria-hidden="true"></span>NEEDS YOUR OK</div>
        <h4>${title}</h4>
      </div>
    </div>
    <div class="perm-body">${permBody(name, input)}</div>
    <div class="btns perm-actions">
      <button type="button" class="btn perm-deny" data-a="n">No <kbd>n</kbd></button>
      <button type="button" class="btn primary perm-allow" data-a="y">Yes <kbd>y</kbd></button>
    </div>
    <button type="button" class="btn perm-always" data-a="a">Always for this session <kbd>a</kbd></button>
  </div>`);
  card.addEventListener("click", (e) => { const a = e.target.closest("button")?.dataset.a; if (a) answer(id, a); });
  card.querySelector(".primary").focus();
}
// AskUserQuestion: one block per question, options as radio/checkbox plus a free-text "Other".
function addQuestions(id, questions) {
  const monkey = typeof monkeyHTML === "function" ? monkeyHTML("permission", 44) : "";
  const card = add(`<div class="perm ask" data-perm="${esc(id)}" data-ask="1">
    <div class="perm-head">
      <div class="perm-monkey">${monkey}</div>
      <div class="perm-titles">
        <div class="perm-kicker"><span class="perm-dot" aria-hidden="true"></span>NEEDS YOUR OK</div>
        <h4>${esc(AGENT_NAME)} has a question</h4>
      </div>
    </div>
    ${questions.map((q, i) => `<fieldset class="q" data-q="${i}">
      <legend>${q.header ? `<span class="chip">${esc(q.header)}</span> ` : ""}${esc(q.question)}${q.multiSelect ? ' <span class="sub">(select multiple)</span>' : ""}</legend>
      ${(q.options ?? []).map((o, j) => `<label class="opt"><input type="${q.multiSelect ? "checkbox" : "radio"}" name="q${i}" value="${esc(o.label)}">
        <span><b>${esc(o.label)}</b>${o.description ? `<span class="sub">${esc(o.description)}</span>` : ""}</span></label>`).join("")}
      <label class="opt"><input type="${q.multiSelect ? "checkbox" : "radio"}" name="q${i}" value="" data-other>
        <span><b>Other</b><input class="other" placeholder="Your answer"></span></label>
    </fieldset>`).join("")}
    <div class="btns ask-actions">
      <button type="button" class="btn primary" data-a="submit" disabled>Submit</button>
      <button type="button" class="btn" data-a="skip">Skip</button>
    </div></div>`);
  const collect = () => {
    const answers = {};
    card.querySelectorAll(".q").forEach((fs) => {
      const q = questions[fs.dataset.q];
      const picked = [...fs.querySelectorAll("input[name]:checked")]
        .map((x) => (x.dataset.other !== undefined ? fs.querySelector(".other").value.trim() : x.value)).filter(Boolean);
      if (picked.length) answers[q.question] = picked.join(", ");
    });
    return answers;
  };
  const sync = () => { card.querySelector(".primary").disabled = Object.keys(collect()).length !== questions.length; };
  card.addEventListener("input", (e) => {
    if (e.target.classList.contains("other")) { const r = e.target.closest(".opt").querySelector("input[name]"); r.checked = !!e.target.value.trim() || r.checked; }
    sync();
  });
  card.addEventListener("change", sync);
  card.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter" && e.target.classList.contains("other") && !card.querySelector(".primary").disabled) card.querySelector(".primary").click();
  });
  card.addEventListener("click", (e) => {
    const a = e.target.closest("button")?.dataset.a;
    if (a === "submit") answer(id, { answers: collect() });
    else if (a === "skip") answer(id, "n");
  });
  card.querySelector("input[name]")?.focus();
}
const answer = (id, a) => { document.querySelector(`[data-perm="${CSS.escape(id)}"]`)?.remove(); post("/permission", { id, answer: a }); };

function renderQueue() {
  const list = (state.sessionId && queued.get(state.sessionId)) || [];
  const box = $("queueBox");
  box.hidden = !list.length;
  box.innerHTML = list.map((q) => {
    const im = q.images ? `${q.text ? " " : ""}(+${q.images} image${q.images > 1 ? "s" : ""})` : "";
    return `<div class="queued"><span class="qt">${esc(q.text)}${im}</span><button type="button" data-qcancel="${esc(q.id)}" aria-label="Remove queued prompt">✕</button></div>`;
  }).join("");
}
$("queueBox").addEventListener("click", (e) => {
  const id = e.target.closest("[data-qcancel]")?.dataset.qcancel;
  if (id && state.sessionId) post("/queue/cancel", { sid: state.sessionId, id });
});
$("prompt").addEventListener("input", render);

// ---------- header / composer state ----------
// Keep ?session=<id> in the address bar in sync with the open session, so a reload reopens it.
// replaceState: switching sessions does not pile up Back-button entries.
let urlReady = false; // set by main.js once the boot deep link is handled, so the param survives a reload mid-boot
function syncUrl() {
  if (!urlReady) return;
  const u = new URL(location.href);
  if ((u.searchParams.get("session") || null) === (state.sessionId || null)) return;
  if (state.sessionId) u.searchParams.set("session", state.sessionId); else u.searchParams.delete("session");
  history.replaceState(history.state, "", u);
}
let baseTitle = null;
function renderSessionTitle() {
  baseTitle ??= document.title; // instance.js has added the machine name by the first render
  const s = state.sessionId && state.sessions.find((x) => x.id === state.sessionId);
  const title = s ? s.title || "(untitled)" : "";
  $("hTitle").textContent = $("hTitle").title = title;
  document.title = title ? `${baseTitle} - ${title}` : baseTitle;
}
function render() {
  syncUrl();
  renderSessionTitle();
  renderEnvSwitch();
  renderHeaderEnv();
  $("scBtn").disabled = !claudeLike();
  syncFiles();
  renderQueue();
  if (typeof renderTurnStatus === "function") renderTurnStatus();
  $("hCwd").textContent = tilde(state.cwd) || "…";
  $("hCwd").title = state.cwd;
  $("hBranch").hidden = !state.branch;
  $("hBranch").textContent = "⎇ " + state.branch;
  if (typeof syncBranch === "function") syncBranch();
  if (state.backend === "claude") {
    $("hMode").textContent = MODE_LABEL[$("mode").value] || $("mode").value;
    $("hMode").classList.remove("agy-pill");
    $("modelBtn").textContent = `${MODEL_INFO[$("model").value][0]} · ${EFFORT_INFO[$("effort").value][0]}`;
    $("modelBtn").dataset.short = `${MODEL_INFO[$("model").value][0].split(" ")[0]}·${{ low: "L", medium: "M", high: "H", xhigh: "XH", max: "Max" }[$("effort").value]}`;
    $("modelBtn").classList.remove("is-agy", "is-go");
  } else if (state.backend === "go") {
    const mObj = getAcpModelObj("go", state.acpModel);
    $("hMode").textContent = MODE_LABEL[$("mode").value] || $("mode").value;
    $("hMode").classList.remove("agy-pill");
    $("modelBtn").innerHTML = `<span class="go-mark">${goSvg(13)}</span>${esc(mObj.id)}`;
    $("modelBtn").dataset.short = shortModelName(mObj.id);
    $("modelBtn").classList.remove("is-agy");
    $("modelBtn").classList.add("is-go");
  } else {
    const mObj = getAcpModelObj(state.backend, state.acpModel);
    $("hMode").textContent = `${state.backend} · ${mObj.name}`;
    $("hMode").classList.add("agy-pill");
    $("modelBtn").innerHTML = `<span class="agy-mark">${agySvg(13)}</span>${esc(mObj.name)}`;
    $("modelBtn").dataset.short = shortModelName(mObj.name);
    $("modelBtn").classList.remove("is-go");
    $("modelBtn").classList.add("is-agy");
  }
  if (typeof renderReviewState === "function") renderReviewState();
  const goBlocked = state.env === "go" && isGoBlocked(state.cwd);
  const gn = $("goNote");
  if (gn) {
    gn.hidden = !goBlocked;
    if (goBlocked) gn.innerHTML = `${icon("lock", 13)}<span>Go is off in this folder (GO_BLOCKED_DIRS). Use Claude here.</span>`;
  }
  const pendingScratch = !!state.scratchDir && state.cwd === state.scratchDir;
  $("projBtn").innerHTML = `${icon(pendingScratch ? "square-pen" : "folder")} ${esc(pendingScratch ? "Start from scratch" : state.cwd ? folderName(state.cwd) : "…")}`;
  $("projBtn").title = state.sessionId ? "Folder is fixed for this session. Start a new session to switch." : state.cwd;
  $("projBtn").disabled = !!state.sessionId;
  const hasInput = !!($("prompt").value.trim() || images.length);
  const rv = typeof review !== "undefined" && !!review.target;
  const side = !rv && claudeLike() && /^\/btw(\s|$)/.test($("prompt").value), stopping = !rv && busy() && !hasInput, queueing = !rv && busy() && hasInput && !side;
  $("send").textContent = rv ? "Send ⏎" : stopping ? "Stop ■" : queueing ? "Queue ⏎" : side ? "Ask ⏎" : "Send ⏎";
  $("send").ariaLabel = rv ? "Send" : stopping ? "Stop" : queueing ? "Queue" : side ? "Ask" : "Send";
  $("send").classList.toggle("stop", stopping);
  wrap.classList.toggle("busy", busy());
  const sid = state.sessionId;
  const stale = () => state.followLastAt != null && Date.now() - state.followLastAt > 900000 && !wrap.querySelector(".steps.working");
  const ex = sid && !runs.has(sid) ? ext.get(sid) : null;
  $("send").disabled = extOpen() || goBlocked || (rv && !hasInput);
  const note = $("extNote");
  note.classList.remove("warn", "done", "go", "tk-host");
  let noteHtml = "";
  if (ex?.status === "busy" && (stale() || goRuns.has(sid))) {
    const lastAt = state.followLastAt;
    if (stale()) {
      noteHtml = `<b>No new step for ${Math.floor((Date.now() - lastAt) / 60000)} min</b> while no tool is running. The run may be hung.`;
      note.classList.add("warn");
    } else if (goRuns.has(sid)) {
      const parts = [
        state.followModel,
        dur(Date.now() - goRuns.get(sid)),
        lastAt != null ? `last step ${dur(Date.now() - lastAt)} ago` : "",
      ].filter(Boolean);
      note.classList.add("go");
      noteHtml = `<span class="spin"></span><span><b>Running in claude-go</b>${parts.length ? " · " + esc(parts.join(" · ")) : ""}. Sending is off until it finishes.</span>`;
    }
  } else if (ex) {
    noteHtml = renderExtNote(ex);
    note.classList.add("tk-host");
  } else if (sid && !runs.has(sid) && goEnded.has(sid)) {
    const g = goEnded.get(sid);
    noteHtml = `<b>claude-go finished</b> at ${hhmm(g.endedAt)} · ${dur(g.endedAt - g.startedAt)}. The next turn runs here in ${esc(AGENT_NAME)}.`;
    note.classList.add("done");
  }
  note.hidden = !noteHtml;
  if (noteHtml) note.innerHTML = noteHtml;
  if (state.sessionId && takenOver.has(state.sessionId) && renderTarget === wrap && !wrap.querySelector(`.sysline[data-sid="${CSS.escape(state.sessionId)}"]`)) {
    add(takenOverHtml(state.sessionId, takenOver.get(state.sessionId)));
  }
  $("sid").textContent = state.sessionId ? (isAcpSid(state.sessionId) ? state.sessionId.slice(0, 12) + "…" : state.sessionId.slice(0, 8) + "…") : "new";
  $("turns").textContent = state.turns;
  $("cost").textContent = state.backend === "agy" || state.backend === "go" ? "flat fee" : "$" + state.cost.toFixed(4);
  const waiting = new Set(perms.values());
  document.querySelectorAll(".s").forEach((el) => {
    const id = el.dataset.id;
    el.classList.toggle("active", id === state.sessionId);
    el.classList.toggle("running", runs.has(id) && !waiting.has(id));
    el.classList.toggle("waiting", waiting.has(id));
    el.classList.toggle("unread", unread.has(id) && !runs.has(id));
    el.classList.toggle("ext", ext.has(id) && !runs.has(id) && !unread.has(id));
    el.classList.toggle("extbusy", ext.get(id)?.status === "busy");
    el.classList.toggle("go", goRuns.has(id) && !runs.has(id));
  });
}

function renderExtNote(ex) {
  const copy = `<button type="button" class="btn" data-copy-resume><span class="tk-wide">Copy resume command</span><span class="tk-narrow">Copy command</span></button>`;
  if (ex.status === "busy") {
    const cli = ex.app === "cli";
    return `<div class="tk busy"><span class="txt"><span class="spin"></span> <b>${cli ? "Working in a terminal on this computer" : "Working in another Claude app"}</b>${cli ? " (Claude CLI)." : "."}${cli ? `<span class="sub">Take over is possible once it finishes its reply or you answer its permission prompt there.</span>` : ""}</span><span class="btns"><button type="button" class="btn" disabled>Take over</button></span></div>`;
  }
  if (ex.app === "cli") {
    return `<div class="tk"><span class="txt"><b>Open in a terminal on this computer</b> (Claude CLI, idle).<span class="sub">Sending here would split the history. Take over to close it there and continue here.</span></span><span class="btns">${copy}<button type="button" class="btn primary" data-tk-open>Take over</button></span></div>`;
  }
  const title = ex.app === "desktop" ? "Open in the Claude desktop app" : "Open in another Claude app";
  return `<div class="tk"><span class="txt"><b>${title}</b>.<span class="sub">Close or archive it there first; ${esc(AGENT_NAME)} does not close another app's session.</span></span><span class="btns">${copy}</span></div>`;
}

let tkSid = null, tkCwd = null;
function openTakeOver() {
  const ex = state.sessionId ? ext.get(state.sessionId) : null;
  if (!ex || ex.app !== "cli" || ex.status === "busy") return;
  tkSid = state.sessionId;
  tkCwd = state.cwd;
  $("takeoverPid").textContent = String(ex.pid ?? "");
  $("takeoverResume").textContent = `claude --resume ${tkSid.slice(0, 8)}`;
  $("takeoverDlg").showModal();
}
function toastBad(msg) {
  toast(msg);
  const el = [...document.querySelectorAll(".toast")].pop();
  if (el) el.classList.add("bad");
}
async function confirmTakeOver() {
  const sid = tkSid, cwd = tkCwd;
  if (!sid) return;
  $("takeoverDlg").close();
  const r = await post("/takeover", { sid }).catch(() => null);
  const j = r ? await r.json().catch(() => null) : null;
  if (!r?.ok) return toastBad(j?.error || "Could not close the CLI.");
  ext.delete(sid);
  const rec = { time: `${pad2(new Date().getHours())}:${pad2(new Date().getMinutes())}`, cmd: resumeCmd(sid, cwd) };
  takenOver.set(sid, rec);
  if (state.sessionId === sid && renderTarget === wrap) add(takenOverHtml(sid, rec));
  render();
  toast("CLI closed. Continuing here.");
}
$("extNote").addEventListener("click", (e) => {
  if (e.target.closest("[data-tk-open]")) return openTakeOver();
  const b = e.target.closest("[data-copy-resume]");
  if (!b || !state.sessionId) return;
  navigator.clipboard.writeText(resumeCmd(state.sessionId, state.cwd)).then(() => {
    const orig = (b._orig ??= b.innerHTML);
    clearTimeout(b._t);
    b.textContent = "Copied";
    b._t = setTimeout(() => { b.innerHTML = orig; }, 1500);
  });
});
$("takeoverCancel").addEventListener("click", () => $("takeoverDlg").close());
$("takeoverGo").addEventListener("click", confirmTakeOver);
