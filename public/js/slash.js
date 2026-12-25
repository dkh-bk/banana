// "/" command menu in the composer, like Claude Code: built-in commands, skills and project commands
// (asked of the CLI per folder), filtered as you type. Loaded before events.js so its keydown runs first.
// Classic script: shares globals with the other public/js files; load order is in index.html.
const slash = { cmds: new Map(), acpCmds: new Map(), list: [], sel: 0 }; // cmds: cwd → Promise<command[]>, acpCmds: sid → Promise<command[]>
// Handled here instead of by the CLI: they change this page, not the session.
const LOCAL_CMDS = [
  { name: "resume", description: "Search and continue a previous session", argumentHint: "" },
  { name: "clear", description: "Start a new session with empty context", argumentHint: "" },
  { name: "model", description: "Set the model for the next turns", argumentHint: Object.keys(MODEL_INFO).join("|") },
  { name: "effort", description: "Set the effort level for the next turns", argumentHint: Object.keys(EFFORT_INFO).join("|"), claudeOnly: true },
  { name: "btw", description: "Ask a quick side question without adding it to the conversation", argumentHint: "<question>", claudeOnly: true },
  { name: "voice", description: "Dictate the prompt by voice (or hold Space / click 🎤)", argumentHint: "vi|en" },
];
const ACP_DISABLED_EXTRA = [
  { name: "rewind", description: "Restore code and conversation to a checkpoint", argumentHint: "", claudeOnly: true },
];
function commandsFor(cwd) {
  if (!slash.cmds.has(cwd)) {
    const p = getJson("/commands?cwd=" + encodeURIComponent(cwd)).then((d) => d.commands, () => (slash.cmds.delete(cwd), []));
    slash.cmds.set(cwd, p);
  }
  return slash.cmds.get(cwd);
}
function commandsForAcp(sid) {
  if (!sid || !isAcpSid(sid)) return Promise.resolve([]);
  if (!slash.acpCmds.has(sid)) {
    const p = getJson("/commands?sid=" + encodeURIComponent(sid)).then((d) => d.commands || [], () => (slash.acpCmds.delete(sid), []));
    slash.acpCmds.set(sid, p);
  }
  return slash.acpCmds.get(sid);
}
// Fuzzy like Claude Code: the typed letters must appear in order in the name. Better matches first:
// exact, prefix, a word start ("review" in "code-review" / "x:review"), a substring, then scattered letters.
function matchScore(name, q) {
  if (!q) return 5;
  if (name === q) return 0;
  if (name.startsWith(q)) return 1;
  if (name.split(/[-:_]/).some((w) => w.startsWith(q))) return 2;
  if (name.includes(q)) return 3;
  let i = 0, first = -1;
  for (let k = 0; k < name.length; k++)
    if (name[k] === q[i]) { if (first < 0) first = k; if (++i === q.length) return 4 + first / 100 + name.length / 10000; } // earlier + shorter wins
  return -1;
}
function rankCommands(cmds, query) {
  const q = query.toLowerCase();
  return cmds.map((c, i) => ({ c, i, sc: matchScore(c.name.toLowerCase(), q) })).filter((x) => x.sc >= 0)
    .sort((a, b) => a.sc - b.sc || a.i - b.i).map((x) => x.c);
}
const closeSlash = () => { $("slashPop").hidden = true; slash.list = []; };
async function updateSlash() {
  const v = $("prompt").value, m = /^\/(\S*)$/.exec(v);
  if (!m) return closeSlash();
  if (!claudeLike()) {
    const sid = state.sessionId, remote = await commandsForAcp(sid);
    if ($("prompt").value !== v) return;
    if (state.sessionId !== sid) return updateSlash();
    const remoteNames = new Set(remote.map((c) => c.name));
    const enabled = [...remote, ...LOCAL_CMDS.filter((c) => !c.claudeOnly && !remoteNames.has(c.name))];
    const disabled = [...LOCAL_CMDS.filter((c) => c.claudeOnly), ...ACP_DISABLED_EXTRA].map((c) => ({ ...c, disabled: true }));
    slash.list = [...rankCommands(enabled, m[1]), ...rankCommands(disabled, m[1])].slice(0, 300); // user plugins add many skills; the popover scrolls, like the CLI list
    const firstEnabled = slash.list.findIndex((c) => !c.disabled);
    slash.sel = firstEnabled >= 0 ? firstEnabled : 0;
    if (!slash.list.length) return closeSlash();
    renderSlash();
    return;
  }
  const cwd = state.cwd, remote = await commandsFor(cwd);
  if ($("prompt").value !== v) return; // typed on while loading; that input event takes over
  if (state.cwd !== cwd) return updateSlash(); // folder changed (page still starting, or another session opened)
  const local = new Set(LOCAL_CMDS.map((c) => c.name));
  slash.list = rankCommands([...LOCAL_CMDS, ...remote.filter((c) => !local.has(c.name))], m[1]).slice(0, 300); // user plugins add many skills; the popover scrolls, like the CLI list
  slash.sel = 0;
  if (!slash.list.length) return closeSlash();
  renderSlash();
}
function renderSlash() {
  $("slashPop").innerHTML = slash.list.map((c, i) => c.disabled
    ? `<div class="item sc disabled" data-i="${i}"><span><b>/${esc(c.name)}</b>${c.argumentHint ? ` <i>${esc(c.argumentHint)}</i>` : ""}</span><div class="sc-right"><small>${esc(c.description)}</small><span class="claude-only">Claude only</span></div></div>`
    : `<div class="item sc${i === slash.sel ? " sel" : ""}" data-i="${i}"><span><b>/${esc(c.name)}</b>${c.argumentHint ? ` <i>${esc(c.argumentHint)}</i>` : ""}</span><small>${esc(c.description)}</small></div>`).join("");
  $("slashPop").hidden = false;
  $("slashPop").querySelector(".sel")?.scrollIntoView({ block: "nearest" });
}
function pickSlash(i) {
  const c = slash.list[i];
  if (!c || c.disabled) return;
  $("prompt").value = "/" + c.name + " ";
  closeSlash(); $("prompt").focus();
}
$("prompt").addEventListener("input", updateSlash);
$("prompt").addEventListener("blur", () => setTimeout(closeSlash, 150)); // after a click on an item
$("slashPop").addEventListener("mousedown", (e) => e.preventDefault()); // keep focus in the textarea
$("slashPop").addEventListener("click", (e) => { const i = e.target.closest("[data-i]")?.dataset.i; if (i != null) pickSlash(+i); });
$("prompt").addEventListener("keydown", (e) => {
  if ($("slashPop").hidden || e.isComposing) return;
  const n = slash.list.length;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") slash.sel = (slash.sel + (e.key === "ArrowDown" ? 1 : n - 1)) % n, renderSlash();
  else if (e.key === "Tab" && !e.shiftKey) pickSlash(slash.sel);
  else if (e.key === "Enter" && !e.shiftKey) {
    // Enter on an exact name with nothing to add runs it; otherwise it completes the name first.
    const c = slash.list[slash.sel];
    if (c?.disabled) return closeSlash();
    if (c && $("prompt").value === "/" + c.name && !c.argumentHint) return closeSlash();
    pickSlash(slash.sel);
  } else if (e.key === "Escape") closeSlash();
  else return;
  e.preventDefault(); e.stopImmediatePropagation();
});
// /clear, /model x, /effort x: true if handled on the page.
function runLocalCommand(text) {
  const [, name, arg = ""] = /^\/(\S+)\s*(.*)$/.exec(text) ?? [];
  if (name === "clear") { newSession(state.cwd); return true; }
  if (name === "resume") { openSearch(); return true; }
  if (name === "voice") { runVoiceCommand(arg); return true; }
  if (name === "btw") {
    if (!claudeLike()) {
      add(`<div class="err">✗ /btw is only available on Claude and Go sessions.</div>`);
      return true;
    }
    openSideChat(arg.trim() || undefined); $("box").classList.remove("btw"); return true;
  }
  if (name === "effort" && !claudeLike()) {
    add(`<div class="err">✗ Thinking level is not available on this backend.</div>`);
    return true;
  }
  const sel = name === "model" ? $("model") : name === "effort" ? $("effort") : null;
  if (!sel) return false;
  const v = arg.trim().toLowerCase(), opt = [...sel.options].find((o) => o.value === v || o.textContent.toLowerCase().startsWith(v));
  if (!v) name === "model" ? modelMenu(false) : modelMenu(true);
  else if (opt) { sel.value = opt.value; render(); }
  else add(`<div class="err">✗ Unknown ${name}: ${esc(arg)}. Use ${esc(LOCAL_CMDS.find((c) => c.name === name).argumentHint)}.</div>`);
  return true;
}
