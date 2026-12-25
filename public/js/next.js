// Next-step slot above the composer (prompt suggestion chip + ghost text, or Continue button).
// Classic script: shares globals with the other public/js files; load order is in index.html.
const NEXT_STORAGE_PREFIX = "monkey.next.";
const nextSlots = new Map();
let lastNextKey = "";

function loadNext(sid) {
  if (!sid) return null;
  if (nextSlots.has(sid)) return nextSlots.get(sid);
  try {
    const raw = localStorage.getItem(NEXT_STORAGE_PREFIX + sid);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (v && (v.kind === "suggest" || v.kind === "continue") && typeof v.text === "string" && v.text) {
      nextSlots.set(sid, v);
      return v;
    }
  } catch {}
  return null;
}

function setNext(sid, kind, text) {
  if (!sid || !text || (kind !== "suggest" && kind !== "continue")) return;
  const entry = { kind, text: String(text) };
  nextSlots.set(sid, entry);
  try { localStorage.setItem(NEXT_STORAGE_PREFIX + sid, JSON.stringify(entry)); } catch {}
  if (sid === state.sessionId) renderNext();
}

function clearNext(sid) {
  if (!sid) return;
  nextSlots.delete(sid);
  try { localStorage.removeItem(NEXT_STORAGE_PREFIX + sid); } catch {}
  if (sid === state.sessionId) renderNext();
}

function acceptSuggestion() {
  const sid = state.sessionId;
  if (!sid || busy()) return false;
  const slot = loadNext(sid);
  if (!slot || slot.kind !== "suggest") return false;
  const ta = $("prompt");
  if (!ta) return false;
  ta.value = slot.text;
  ta.selectionStart = ta.selectionEnd = slot.text.length;
  clearNext(sid);
  ta.focus();
  render();
  return true;
}

function sendContinue() {
  const sid = state.sessionId;
  if (!sid || busy()) return;
  const slot = loadNext(sid);
  const text = slot?.kind === "continue" && slot.text ? slot.text : "tiếp tục";
  clearNext(sid);
  const ta = $("prompt");
  if (!ta) return;
  ta.value = text;
  $("form").requestSubmit();
}

function syncResultContinueLinks() {
  const links = wrap.querySelectorAll(".result .cont-lnk");
  if (!links.length) return;
  const results = wrap.querySelectorAll(".result");
  const lastRes = results[results.length - 1];
  let isLastTurn = !!lastRes && !busy();
  if (isLastTurn) {
    for (let n = lastRes.nextElementSibling; n; n = n.nextElementSibling) {
      if (n.classList.contains("user")) { isLastTurn = false; break; }
    }
  }
  links.forEach((btn) => {
    btn.hidden = !(isLastTurn && btn.closest(".result") === lastRes);
  });
}

function renderNext() {
  syncResultContinueLinks();
  const row = $("nextRow"), ghost = $("ghost"), ta = $("prompt"), box = $("box");
  if (!row || !ghost || !ta) return;
  const sid = state.sessionId;
  const slot = sid && !busy() ? loadNext(sid) : null;
  const empty = ta.value === "";
  if (!slot || !empty) {
    lastNextKey = "";
    row.hidden = true;
    row.innerHTML = "";
    ghost.hidden = true;
    ghost.innerHTML = "";
    box?.classList.remove("has-ghost");
    return;
  }
  const key = `${slot.kind}:${slot.text}`;
  if (key !== lastNextKey || row.hidden) {
    lastNextKey = key;
    if (slot.kind === "suggest") {
      row.innerHTML = `<button type="button" class="nchip" data-next="suggest" title="Fill the composer"><svg class="ic" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/></svg><span class="t">${esc(slot.text)}</span></button>`;
      ghost.innerHTML = `<span class="ghost-t">${esc(slot.text)}</span><span class="kbd">Tab</span>`;
      ghost.hidden = false;
      box?.classList.add("has-ghost");
    } else {
      row.innerHTML = `<button type="button" class="nchip cont" data-next="continue" title='Send "tiếp tục"'><span class="ic" aria-hidden="true">↻</span><span class="t">Continue</span></button>`;
      ghost.hidden = true;
      ghost.innerHTML = "";
      box?.classList.remove("has-ghost");
    }
    row.hidden = false;
  }
}

$("nextRow")?.addEventListener("click", (e) => {
  const act = e.target.closest("[data-next]")?.dataset.next;
  if (act === "suggest") acceptSuggestion();
  else if (act === "continue") sendContinue();
});
wrap?.addEventListener("click", (e) => {
  if (e.target.closest(".cont-lnk")) sendContinue();
});
$("prompt")?.addEventListener("input", renderNext);

if (typeof render === "function") {
  const _origRender = render;
  render = function (...args) {
    const res = _origRender.apply(this, args);
    if (typeof renderNext === "function") renderNext();
    return res;
  };
}
renderNext();
