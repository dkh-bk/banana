// Agent steps: a run of tool calls and thinking between two replies is one group. Closed, it is a single row
// ("Agent worked · 3 commands"); the step rows are built when it opens and dropped when it closes.
// Classic script: shares globals with the other public/js files; load order is in index.html.
const STEP_MODES = { collapsed: "Collapsed", expanded: "Expanded", hidden: "Hidden" };
const STEP_SESSIONS_MAX = 200; // sessions with their own choice; the oldest choice is dropped first
let stepsDefault = "collapsed", stepsBySid = {};
try {
  stepsDefault = STEP_MODES[localStorage.getItem("steps")] ? localStorage.getItem("steps") : "collapsed";
  stepsBySid = JSON.parse(localStorage.getItem("stepsBySession") || "{}") || {};
} catch {}
const stepsMode = () => stepsBySid[state.sessionId] || stepsDefault;
function repaintAllSteps() {
  document.querySelectorAll(".steps").forEach((g) => { g._open = false; paintSteps(g); });
  scroll();
}
function setStepsDefault(mode) {
  stepsDefault = mode;
  try { localStorage.setItem("steps", mode); } catch {}
  repaintAllSteps();
}
function setSessionSteps(sid, mode) { // no mode: follow the app default
  delete stepsBySid[sid];
  if (mode) stepsBySid[sid] = mode;
  for (const old of Object.keys(stepsBySid).slice(0, -STEP_SESSIONS_MAX)) delete stepsBySid[old];
  try { localStorage.setItem("stepsBySession", JSON.stringify(stepsBySid)); } catch {}
  repaintAllSteps();
}

// Plans and questions are for the reader, not work in between: always shown, never grouped.
const isSoloStep = (s) => s.name === "ExitPlanMode" || s.name === "AskUserQuestion";
// The group new steps go to: the last thing in the chat, looking past permission cards still waiting below it.
function lastSteps() {
  let el = renderTarget.lastElementChild;
  while (el?.classList.contains("perm")) el = el.previousElementSibling;
  return el?.classList.contains("steps") ? el : null;
}
function addStep(step) {
  let g = lastSteps();
  const solo = isSoloStep(step);
  if (!g || g._solo || solo) {
    g = add(`<div class="steps"><button type="button" class="steps-h" aria-expanded="false">${icon("chevron-right", 14)}<span class="st on">Agent working</span><span class="st off">Agent worked</span><span class="now"></span><span class="sum"></span><span class="bad"></span></button><div class="steps-b"></div></div>`);
    g._steps = [];
    g._solo = solo;
  }
  step.group = g;
  g._steps.push(step);
  if (openToolMap && step.id) openToolMap.set(step.id, step);
  touchSteps(g);
  if (!state.opening) scroll();
}
function findStep(id) {
  const hit = openToolMap?.get(id);
  if (hit) return hit;
  for (const g of [...renderTarget.querySelectorAll(".steps")].reverse()) {
    const s = g._steps.find((x) => x.id === id);
    if (s) return s;
  }
}
// While history is replayed a group changes with every message: paint it once, at the end (flushMarkdown).
const stepsDirty = new Set();
function touchSteps(g) {
  if (state.opening) stepsDirty.add(g);
  else paintSteps(g);
}
function flushSteps() {
  for (const g of stepsDirty) paintSteps(g);
  stepsDirty.clear();
}

const STEP_NOUNS = {
  "square-terminal": ["command", "commands"], "book-open": ["file read", "files read"], "search": ["search", "searches"],
  "square-pen": ["edit", "edits"], "globe": ["web lookup", "web lookups"], "users": ["agent", "agents"],
  "list-checks": ["to-do update", "to-do updates"], "wrench": ["other step", "other steps"],
};
function stepsSummary(steps) {
  const n = new Map();
  for (const s of steps) if (!s.think) { const k = toolMeta(s.name, s.kind).icon; n.set(k, (n.get(k) ?? 0) + 1); }
  const parts = [...n].map(([k, c]) => `${c} ${STEP_NOUNS[k][c > 1 ? 1 : 0]}`);
  const thoughts = steps.filter((s) => s.think).length;
  if (thoughts) parts.push(`${thoughts} thought${thoughts > 1 ? "s" : ""}`);
  return parts.join(", ");
}
function stepNow(s) {
  if (s.think) return "Thinking";
  const { label, arg } = formatTool(s.name, s.input, s.kind);
  return `${label} ${arg}`.trim().slice(0, 200);
}
function paintSteps(g) {
  const steps = g._steps, mode = stepsMode(), flat = g._solo || mode === "expanded" || steps.length < 2;
  const body = g.lastElementChild, head = g.firstElementChild;
  g.hidden = mode === "hidden" && !g._solo;
  g.classList.toggle("flat", flat);
  g.classList.toggle("working", steps.some((s) => s.running));
  head.hidden = flat;
  head.setAttribute("aria-expanded", String(!!g._open));
  if (!flat && !g.hidden) {
    const failed = steps.filter((s) => s.isError).length;
    head.querySelector(".now").textContent = stepNow(steps.findLast((s) => s.running) ?? steps.at(-1));
    head.querySelector(".sum").textContent = stepsSummary(steps);
    head.querySelector(".bad").textContent = failed ? `${failed} failed` : "";
  }
  if (!g.hidden && (flat || g._open)) {
    for (const s of steps) if (!s.el) body.append((s.el = s.think ? thinkRow(s) : toolRow(s)));
  } else if (body.firstChild) {
    body.textContent = "";
    for (const s of steps) s.el = null;
  }
}
document.addEventListener("click", (e) => {
  const g = e.target.closest(".steps-h")?.parentElement;
  if (!g) return;
  g._open = !g._open;
  paintSteps(g);
});

// A turn or replay ended with tools that never answered. With a message they count as failed.
function endSteps(root, message) {
  for (const g of root.querySelectorAll(".steps")) {
    for (const s of g._steps) {
      if (!s.running || s.think) continue;
      if (message) { s.result = message; s.isError = true; }
      s.running = false;
      if (s.el) syncToolRow(s);
    }
    touchSteps(g);
  }
}
// A page of older history can end in the middle of a run: join it with the rest.
function joinSteps(older, newer) {
  if (!older?._steps || !newer?._steps || older._solo || newer._solo) return;
  newer._steps.unshift(...older._steps);
  newer.lastElementChild.textContent = "";
  for (const s of newer._steps) { s.group = newer; s.el = null; }
  newer._open ||= older._open;
  older.remove();
  paintSteps(newer);
}

const stepsSelect = $("setSteps");
stepsSelect.innerHTML = Object.entries(STEP_MODES).map(([k, l]) => `<option value="${k}">${l}</option>`).join("");
stepsSelect.value = stepsDefault;
stepsSelect.addEventListener("change", () => setStepsDefault(stepsSelect.value));
