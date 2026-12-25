// Rewind: the ↺ button on a prompt goes back to just before it: the files (file checkpoints), the
// conversation (cut on the next prompt), or both, and puts that prompt back in the composer to edit.
// Classic script: shares globals with the other public/js files; load order is in index.html.
let rwPop = null;
const closeRw = () => { rwPop?.remove(); rwPop = null; };
function toast(msg) {
  const t = document.createElement("div");
  t.className = "toast";
  t.innerHTML = `${icon("rotate-ccw", 14)}<span>${esc(msg)}</span>`;
  document.body.append(t);
  setTimeout(() => t.remove(), 3500);
}
wrap.addEventListener("click", (e) => {
  const b = e.target.closest(".user .rw");
  if (b) { e.stopPropagation(); const u = b.closest(".user"); const again = rwPop?.previousElementSibling === u; closeRw(); if (!again) openRw(u); return; }
  const k = e.target.closest(".rwpop [data-k]")?.dataset.k;
  if (k === "cancel") closeRw();
  else if (k && rwPop) doRewind(rwPop.previousElementSibling, k);
});
addEventListener("keydown", (e) => { if (e.key === "Escape" && rwPop && !busy()) closeRw(); });

function paintRw(files, err) {
  const f = files?.filesChanged ?? [], ok = !!files?.canRewind && f.length > 0;
  const prev = !files ? `<div class="rw-prev muted">Checking files…</div>`
    : ok ? `<div class="rw-prev"><b>${f.length} file${f.length > 1 ? "s" : ""}</b> · <span class="add">+${files.insertions ?? 0}</span> <span class="del">−${files.deletions ?? 0}</span> will be restored</div>`
      + `<div class="rw-files">${f.slice(0, 8).map((p) => `<span class="mono" title="${esc(p)}">${esc(tilde(p))}</span>`).join("")}${f.length > 8 ? `<span class="muted">+${f.length - 8} more</span>` : ""}</div>`
    : files.canRewind ? `<div class="rw-prev muted">No file changes since this prompt.</div>`
    : `<div class="rw-prev muted">Code checkpoint not available for this turn.</div>`;
  const code = ok ? "" : " disabled";
  rwPop.innerHTML = `<div class="rw-h">${icon("rotate-ccw", 15)}<b>Rewind to here</b></div>${prev}
    <div class="rw-opts">
      <button type="button" class="btn primary" data-k="both"${code}>Restore code and conversation</button>
      <button type="button" class="btn" data-k="convo">Restore conversation only</button>
      <button type="button" class="btn" data-k="code"${code}>Restore code only</button>
      <button type="button" class="btn quiet" data-k="cancel">Cancel</button>
    </div>${err ? `<div class="err">✗ ${esc(err)}</div>` : ""}`;
  rwPop._files = files;
}
async function openRw(u) {
  if (busy() || state.backend !== "claude") return;
  rwPop = document.createElement("div");
  rwPop.className = "rwpop";
  u.after(rwPop);
  const pop = rwPop;
  paintRw(null);
  pop.scrollIntoView({ block: "nearest" });
  let files;
  try {
    const r = await post(`/sessions/${state.sessionId}/rewind`, { uuid: u.dataset.uuid, dryRun: true }), j = await r.json();
    if (!r.ok) throw new Error(j.error);
    files = j.files;
  } catch (err) { files = { canRewind: false, error: err.message }; }
  if (rwPop === pop) paintRw(files);
}
async function doRewind(u, k) {
  const files = rwPop._files, code = k !== "convo", convo = k !== "code";
  rwPop.querySelectorAll("button").forEach((b) => (b.disabled = true));
  let j;
  try {
    const r = await post(`/sessions/${state.sessionId}/rewind`, { uuid: u.dataset.uuid, code, convo });
    j = await r.json();
    if (!r.ok) throw new Error(j.error);
  } catch (err) { return paintRw(files, err.message); }
  closeRw();
  const n = code ? files?.filesChanged?.length ?? 0 : 0;
  if (convo) {
    const text = u._text ?? "";
    if (j.fresh) await newSession(state.cwd); // it was the first prompt: nothing is left of the conversation
    else {
      while (u.nextElementSibling) u.nextElementSibling.remove();
      u.remove();
      add(`<div class="rwmark">${icon("rotate-ccw", 12)} Rewound here</div>`);
    }
    $("prompt").value = text;
    $("prompt").focus();
    render();
  }
  if (typeof refreshFiles === "function") refreshFiles();
  toast(["Rewound", convo && "conversation", code && `${n} file${n === 1 ? "" : "s"} restored`].filter(Boolean).join(" · "));
}
