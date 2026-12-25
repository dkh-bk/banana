// Styled card for the SDK's synthetic /usage reply. Unknown lines stay visible as muted text.
function isUsageText(t) {
  return /^Current (session|week)\b.*\d+% used/m.test(String(t || ""));
}
function usageCard(raw) {
  const color = (p) => (p >= 90 ? "var(--bad)" : p >= 75 ? "#e5a50a" : "#4b88e8");
  const bar = (p, cls) => `<div class="ubar ${cls || ""}"><div class="ufill" style="width:${p}%;background:${color(p)}"></div></div>`;
  const clamp = (n) => Math.min(100, Math.max(0, +n));
  const lines = String(raw).replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
  let h = "", first = true;
  for (const l of lines) {
    let m;
    if ((m = l.match(/^(Current [^:]+):\s*(\d+)% used(?:\s*·\s*resets\s+(.+))?$/i))) {
      const p = clamp(m[2]);
      h += `<div class="uc-lim"><div class="uc-top"><b>${esc(m[1])}</b><span>${p}% used</span></div>${bar(p)}` +
        (m[3] ? `<div class="uc-sub">Resets ${esc(m[3])}</div>` : "") + `</div>`;
    } else if (/^What's contributing/i.test(l)) {
      h += `<div class="uc-title">${esc(l)}</div>`;
    } else if ((m = l.match(/^(Last \w+)(\s*·.*)?$/i))) {
      h += `<div class="uc-head"><b>${esc(m[1])}</b><span>${esc(m[2] || "")}</span></div>`;
    } else if ((m = l.match(/^(\d+)%\s+(.*)$/))) {
      const p = clamp(m[1]);
      const i = m[2].indexOf(" · ");
      const title = i < 0 ? m[2] : m[2].slice(0, i), det = i < 0 ? "" : m[2].slice(i + 3);
      h += `<div class="uc-row"><span class="uc-pct">${p}%</span><div class="uc-main"><span>${esc(title)}</span>` +
        (det ? ` <small>· ${esc(det)}</small>` : "") + `${bar(p, "thin")}</div></div>`;
    } else if ((m = l.match(/^(Top [^:]+:)(.*)$/i))) {
      h += `<div class="uc-note"><b>${esc(m[1])}</b>${esc(m[2])}</div>`;
    } else {
      h += `<div class="${first ? "uc-hdr" : "uc-note"}">${esc(l)}</div>`;
    }
    first = false;
  }
  return `<div class="ucard">${h}</div>`;
}
