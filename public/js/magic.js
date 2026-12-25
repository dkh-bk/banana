// Light "magic" effects: composer aura, ink streaming, send flight, session swap, odometer badges,
// alive Monkey on the empty screen, done feedback (blip + buzz). Classic script: shares globals with the
// other public/js files; load order is in index.html. Other files call these behind `typeof fn === "function"`.
// Cost rules: animate only transform / opacity / filter / a registered @property, one-shot effects clean up
// after themselves, no rAF loops, nothing runs under prefers-reduced-motion.
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const EASE = "cubic-bezier(.2,.8,.2,1)";

// Hidden tab: pause every infinite CSS animation (see html.page-hidden in app.css).
document.addEventListener("visibilitychange", () => document.documentElement.classList.toggle("page-hidden", document.hidden));

// ---------- composer aura: colored ring that follows the agent's state ----------
const AURA_OF = { thinking: "think", reading: "tool", editing: "tool", bash: "tool", web: "tool", subagent: "tool", permission: "perm", error: "error", done: "done" };
const auraEl = document.createElement("span");
auraEl.className = "aura";
auraEl.setAttribute("aria-hidden", "true");
$("box")?.prepend(auraEl);
function setAura(monkeySt) {
  const box = $("box"), a = AURA_OF[monkeySt] || "";
  if (!box || (box.dataset.aura || "") === a) return;
  if (a) box.dataset.aura = a; else delete box.dataset.aura;
}

// ---------- ink streaming: freshly streamed text fades in from a slight blur ----------
// renderText rewrites the whole reply on every chunk, so remember which character ranges arrived in the last
// INK_MS and re-wrap them after each render, with a negative delay so their fade carries on instead of restarting.
const INK_MS = 280;
function inkStream(el) {
  const now = performance.now(), len = el.textContent.length, prev = el._inkLen ?? 0;
  el._inkLen = len;
  if (prev === Infinity || calm()) return; // replayed text (marked in addText) is shown as is
  const segs = (el._inkSegs ?? []).filter((s) => now - s.t < INK_MS);
  if (len > prev) segs.push({ from: prev, to: len, t: now });
  el._inkSegs = segs;
  for (const s of segs) inkWrap(el, s.from, Math.min(s.to, len), now - s.t);
}
function inkWrap(root, from, to, age) {
  if (to <= from) return;
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), hits = [];
  let pos = 0, n;
  while ((n = w.nextNode())) {
    const L = n.data.length, a = Math.max(from, pos), b = Math.min(to, pos + L);
    if (b > a && /\S/.test(n.data.slice(a - pos, b - pos)) && !n.parentNode.closest("button")) hits.push([n, a - pos, b - pos]);
    pos += L;
    if (pos >= to) break;
  }
  for (const [node, a, b] of hits) {
    let t = node;
    if (a > 0) t = t.splitText(a);
    if (b - a < t.data.length) t.splitText(b - a);
    const s = document.createElement("span");
    s.className = "ink";
    if (age > 0) s.style.animationDelay = `-${Math.round(age)}ms`;
    t.replaceWith(s);
    s.append(t);
  }
}

// ---------- send flight: the prompt bubble flies from the composer into the timeline (FLIP) ----------
let flight = null;
function armFlight() {
  const r = $("prompt")?.getBoundingClientRect();
  flight = r ? { right: r.right, top: r.top, t: Date.now() } : null;
}
function flyIn(el) {
  const f = flight;
  flight = null;
  if (!f || Date.now() - f.t > 4000 || calm() || !el.animate) return;
  const r = el.getBoundingClientRect();
  el.classList.remove("enter");
  el.animate([
    { transform: `translate(${f.right - r.right}px, ${f.top - r.top}px) scale(.94)`, opacity: 0.5 },
    { transform: "none", opacity: 1 },
  ], { duration: 360, easing: EASE });
}

// ---------- session swap: the chat slides in when another session is opened ----------
function swapIn() {
  if (calm() || !wrap.animate) return;
  wrap.animate([{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], { duration: 240, easing: EASE });
}

// ---------- odometer: +N / −M badges roll their digits up when a tool row appears ----------
function odometer(row) {
  if (state.opening || calm() || !row) return;
  row.querySelectorAll(".diff-badge").forEach((b) => {
    const txt = b.textContent;
    let i = 0;
    b.innerHTML = [...txt].map((ch) => /\d/.test(ch)
      ? `<span class="odo"><span class="odo-s" style="--d:${ch};animation-delay:${i++ * 70}ms">0123456789</span></span>`
      : esc(ch)).join("");
    b.setAttribute("aria-label", txt);
    setTimeout(() => { b.textContent = txt; b.removeAttribute("aria-label"); }, 700 + i * 70);
  });
}

// ---------- alive Monkey on the empty screen ----------
// Eyes follow the pointer (≤10 updates/s), look down at the composer while you type, nap after 2 min without
// input (startle on wake), coffee in the morning, yawns late at night, 5 quick clicks throw a banana.
const NAP_MS = 120000;
let napTimer = 0, lastLook = 0, clicks = [];
const aliveHost = () => wrap.querySelector(".empty-mk .monkey");
const COFFEE = `<g class="mk-coffee">
  <path class="mk-steam" d="M84 82 q-2.2 -3 0 -6 q2.2 -3 0 -6 M89.5 82 q-2.2 -3 0 -6 q2.2 -3 0 -6" stroke="#b9b2a8" stroke-width="1.4" stroke-linecap="round" fill="none"/>
  <path d="M92 88.5 q4.5 0 4.5 4 q0 4 -4.5 4" stroke="#e8ded2" stroke-width="2" fill="none"/>
  <rect x="79.5" y="85" width="13" height="13.5" rx="3" fill="#fffdf7" stroke="#d8cbbb" stroke-width="1"/>
  <rect x="79.5" y="89" width="13" height="3" fill="#c96442" opacity=".85"/>
</g>`;
function aliveMonkey() {
  const host = aliveHost();
  if (!host) return;
  host.classList.add("alive");
  const h = new Date().getHours();
  host.dataset.tod = h >= 5 && h < 11 ? "morning" : h >= 23 || h < 5 ? "night" : "";
  if (host.dataset.tod === "morning") host.querySelector(".mk-whole")?.insertAdjacentHTML("beforeend", COFFEE);
  const n = +(localStorage.getItem("bananas") || 0);
  if (n) host.title = `🍌 × ${n}`;
  poke(false);
}
function napping(host, on) {
  host.classList.toggle("asleep", on);
  host.closest(".empty-mk")?.classList.toggle("sleeping", on);
}
// Any input: wake up (with a startle if it was asleep) and restart the nap countdown.
function poke(startle = true) {
  const host = aliveHost();
  clearTimeout(napTimer);
  if (!host) return;
  if (host.classList.contains("asleep")) {
    napping(host, false);
    if (startle && !calm()) oneShot(host, "startle");
  }
  napTimer = setTimeout(() => { const m = aliveHost(); if (m) napping(m, true); }, NAP_MS);
}
function oneShot(el, cls) {
  el.classList.remove(cls);
  void el.getBoundingClientRect();
  el.classList.add(cls);
  el.addEventListener("animationend", () => el.classList.remove(cls), { once: true });
}
function look(host, x, y) {
  host.style.setProperty("--px", `${x.toFixed(2)}px`);
  host.style.setProperty("--py", `${y.toFixed(2)}px`);
}
addEventListener("pointermove", (e) => {
  const now = Date.now();
  if (now - lastLook < 100) return;
  lastLook = now;
  const host = aliveHost();
  if (!host) return;
  poke();
  const r = host.getBoundingClientRect();
  const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height * 0.4), d = Math.hypot(dx, dy) || 1;
  const k = Math.min(1, d / 160) * 2.4;
  look(host, (dx / d) * k, (dy / d) * k);
}, { passive: true });
$("prompt")?.addEventListener("input", () => {
  const host = aliveHost();
  if (!host) return;
  poke();
  look(host, -0.6, 2.4); // eyes down at the composer
});
wrap.addEventListener("click", (e) => {
  const host = e.target.closest(".empty-mk .monkey");
  if (!host) return;
  poke();
  const now = Date.now();
  clicks = clicks.filter((t) => now - t < 2000).concat(now);
  if (!calm()) oneShot(host, "boop");
  if (clicks.length < 5) return;
  clicks = [];
  const n = +(localStorage.getItem("bananas") || 0) + 1;
  try { localStorage.setItem("bananas", String(n)); } catch {}
  host.title = `🍌 × ${n}`;
  const b = document.createElement("span");
  b.className = "banana";
  b.textContent = "🍌";
  b.setAttribute("aria-hidden", "true");
  host.parentElement.append(b);
  b.addEventListener("animationend", () => b.remove(), { once: true });
  if (calm()) setTimeout(() => b.remove(), 800);
});

// ---------- done feedback: soft blip + light buzz (opt-in in Settings) ----------
const soundOn = () => { try { return localStorage.getItem("doneSound") === "1"; } catch { return false; } };
let actx = null;
function blip(ok) {
  try {
    actx ??= new AudioContext();
    if (actx.state === "suspended") actx.resume();
    const t0 = actx.currentTime;
    (ok ? [660, 880] : [440, 330]).forEach((f, i) => {
      const o = actx.createOscillator(), g = actx.createGain(), t = t0 + i * 0.09;
      o.type = "sine";
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.05, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
      o.connect(g).connect(actx.destination);
      o.start(t);
      o.stop(t + 0.09);
    });
  } catch {}
}
function doneFeedback(ok) {
  if (!soundOn()) return;
  blip(ok);
  if (matchMedia("(pointer: coarse)").matches) navigator.vibrate?.(ok ? 30 : [40, 60, 40]);
}
const soundBox = $("setSound");
if (soundBox) {
  soundBox.checked = soundOn();
  soundBox.addEventListener("change", () => {
    try { localStorage.setItem("doneSound", soundBox.checked ? "1" : "0"); } catch {}
    if (soundBox.checked) blip(true); // preview, and unlocks audio with this click
  });
}
// Browsers only allow audio after a user gesture: warm the context up on the first tap when sound is on.
addEventListener("pointerdown", () => { if (soundOn() && !actx) { try { actx = new AudioContext(); } catch {} } }, { once: true, passive: true });
