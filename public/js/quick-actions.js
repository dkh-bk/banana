// Quick actions: saved messages as buttons above the composer. A click fills the composer, it never sends.
// Classic script: shares globals with the other public/js files; load order is in index.html.
function renderQuickActions() {
  $("qaRow").innerHTML = state.quickActions.map((t) =>
    `<button type="button" class="nchip" data-qa="${esc(t)}" title="${esc(t)}"><span class="t">${esc(t)}</span></button>`).join("");
}
$("qaRow").addEventListener("click", (e) => {
  const text = e.target.closest("[data-qa]")?.dataset.qa;
  if (!text) return;
  const ta = $("prompt"), typed = ta.value.trimEnd();
  ta.value = typed ? `${typed}\n${text}` : text;
  ta.focus();
  ta.selectionStart = ta.selectionEnd = ta.value.length;
  ta.dispatchEvent(new Event("input", { bubbles: true }));
});

const qaItem = (text) => `<div class="qa-item"><input value="${esc(text)}" placeholder="Message" aria-label="Message" autocomplete="off">
  <button type="button" class="btn" data-qa-del title="Delete" aria-label="Delete">${icon("x", 14)}</button></div>`;
$("qaEdit").addEventListener("click", () => {
  $("qaList").innerHTML = state.quickActions.map(qaItem).join("");
  $("qaErr").textContent = "";
  $("qaDlg").showModal();
});
$("qaList").addEventListener("click", (e) => { if (e.target.closest("[data-qa-del]")) e.target.closest(".qa-item").remove(); });
$("qaAdd").addEventListener("click", () => {
  $("qaList").insertAdjacentHTML("beforeend", qaItem(""));
  $("qaList").lastElementChild.querySelector("input").focus();
});
$("qaCancel").addEventListener("click", () => $("qaDlg").close());
$("qaForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const r = await post("/quick-actions", { actions: [...$("qaList").querySelectorAll("input")].map((i) => i.value) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    state.quickActions = j.quickActions;
    renderQuickActions();
    $("qaDlg").close();
  } catch (err) {
    $("qaErr").textContent = err.message || "Could not save.";
  }
});
