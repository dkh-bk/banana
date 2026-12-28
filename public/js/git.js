// Git tools: the History view of an open file in the Files panel. Classic script: shares globals with the other public/js files; load order is in index.html.
// ---------- File history (Files panel) ----------
let histView = null; // the list currently shown: { cwd, file, commits, more }
const histStale = (v) => histView !== v || FP.cwd !== v.cwd || FP.active !== v.file || !FP.hist.has(v.file);

function histRow(c) {
  const when = new Date(c.at * 1000).toLocaleString();
  const add = c.add == null ? "" : `<b>+${c.add}</b>`;
  const del = c.del == null ? "" : `${add ? " " : ""}<i>\u2212${c.del}</i>`;
  return `<div class="hc"><button type="button" class="hrow" data-sha="${esc(c.sha)}" data-path="${esc(c.path)}" aria-expanded="false">`
    + `<span class="hs" title="${esc(c.subject)}">${esc(c.subject)}</span>`
    + `<span class="hn mono">${add}${del}</span>`
    + `<span class="hm" title="${esc(when)}">${esc(c.author)}, ${ago(c.at * 1000)} ago</span>`
    + `<span class="hm mono" title="${esc(c.sha)}">${esc(c.sha.slice(0, 7))}</span></button></div>`;
}

// Called by renderCode while `p` is in FP.hist: fills #fCode with the commits of the file.
function renderHistory(p) {
  const box = $("fCode"), v = { cwd: FP.cwd, file: p, commits: [], more: false };
  histView = v;
  box.innerHTML = '<div class="fhist"><div class="fnote">Loading…</div></div>';
  getJson("/git/log" + fqs({ path: p, skip: 0 })).then((j) => {
    if (histStale(v)) return;
    if (j.repo === false) { box.innerHTML = '<div class="fhist"><div class="fnote">This file is not in a git repository.</div></div>'; return; }
    v.commits = j.commits; v.more = j.more;
    box.innerHTML = '<div class="fhist">' + v.commits.map(histRow).join("")
      + (v.more ? '<div class="hmore"><button type="button" class="fbtn">Load more</button></div>' : "")
      + (v.commits.length ? "" : '<div class="fnote">No commits for this file yet.</div>') + "</div>";
  }, (err) => {
    if (histStale(v)) return;
    box.innerHTML = `<div class="fhist"><div class="fnote">${esc(err.message)}</div></div>`;
  });
}

async function toggleDiff(row, v) {
  const on = row.getAttribute("aria-expanded") !== "true";
  row.setAttribute("aria-expanded", on ? "true" : "false");
  row._tok = (row._tok || 0) + 1;
  const tok = row._tok;
  row.nextElementSibling?.remove();
  if (!on) return;
  const box = document.createElement("div");
  box.className = "hdiff mono";
  box.innerHTML = '<div class="h">Loading…</div>';
  row.after(box);
  try {
    const j = await getJson("/git/diff" + fqs({ path: v.file, sha: row.dataset.sha, at: row.dataset.path }));
    if (histStale(v) || row._tok !== tok || !box.isConnected) return;
    if (!j.patch) { box.innerHTML = '<div class="h">No text changes to show.</div>'; return; }
    box.innerHTML = j.patch.split("\n").map((l) => `<div class="${l[0] === "+" ? "a" : l[0] === "-" ? "d" : l[0] === "@" ? "h" : ""}">${esc(l)}</div>`).join("")
      + (j.truncated ? '<div class="h">Diff cut at 200 KB.</div>' : "");
  } catch (err) {
    if (histStale(v) || row._tok !== tok || !box.isConnected) return;
    box.innerHTML = `<div>${esc(err.message)}</div>`;
  }
}

$("fCode").addEventListener("click", async (e) => {
  const box = $("fCode"), v = histView;
  if (!v || !e.target.closest(".fhist")) return;
  const btn = e.target.closest(".hmore button");
  if (btn) {
    btn.disabled = true;
    try {
      const j = await getJson("/git/log" + fqs({ path: v.file, skip: v.commits.length }));
      if (histStale(v) || !btn.isConnected) return;
      v.commits.push(...j.commits); v.more = j.more;
      box.querySelector(".hmore")?.remove();
      box.querySelector(".fhist").insertAdjacentHTML("beforeend", j.commits.map(histRow).join("")
        + (v.more ? '<div class="hmore"><button type="button" class="fbtn">Load more</button></div>' : ""));
    } catch (err) {
      if (histStale(v) || !btn.isConnected) return;
      btn.disabled = false;
      btn.closest(".hmore").textContent = err.message;
    }
    return;
  }
  const row = e.target.closest(".hrow");
  if (row) toggleDiff(row, v);
});
