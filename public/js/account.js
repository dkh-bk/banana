// account menu (sidebar foot) + Settings (push notifications). Classic script: shares globals with the other public/js files; load order is in index.html.
// ---------- Account menu (sidebar foot) + Settings ----------
let acct = {};
getJson("/account").then((a) => {
  acct = a;
  $("acctAv").textContent = (a.name || a.email || "?")[0].toUpperCase();
  $("acctNm").innerHTML = esc(a.name || a.email || "Account") + (a.org ? ` <small>· ${esc(a.org)}</small>` : "");
}).catch(() => { $("acctNm").textContent = "Account"; });
$("acctBtn").addEventListener("click", () => {
  const btn = $("acctBtn");
  if (menuEl && btn.classList.contains("on")) return closeMenu();
  closeMenu();
  menuEl = document.createElement("div");
  menuEl.className = "menu";
  const mail = [acct.email, acct.access && acct.access !== acct.email ? `Access: ${acct.access}` : ""].filter(Boolean);
  menuEl.innerHTML = mail.map((m) => `<div class="mail">${esc(m)}</div>`).join("")
    + `<div class="mi" data-k="settings"><span>${icon("settings")} Settings</span><kbd>Ctrl ,</kbd></div><hr>`
    + `<div class="mi${acct.logout ? "" : " off"}" data-k="logout" title="${acct.logout ? "Sign out of Cloudflare Access" : "Only when opened through the public URL"}"><span>↪ Log out</span></div>`;
  document.body.append(menuEl);
  btn.classList.add("on");
  if (matchMedia("(min-width: 761px)").matches) { // open above the button, like Claude Code
    const b = btn.getBoundingClientRect();
    menuEl.style.left = b.left + "px"; menuEl.style.minWidth = b.width + "px";
    menuEl.style.top = Math.max(8, b.top - menuEl.offsetHeight - 6) + "px";
  }
  menuEl._run = () => {};
  menuEl.addEventListener("click", (e) => {
    const k = e.target.closest(".mi")?.dataset.k;
    if (k === "settings") { closeMenu(); openSettings(); }
    else if (k === "logout" && acct.logout) location.href = acct.logout;
  });
});
$("gearBtn").addEventListener("click", () => openSettings());
document.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key === ",") { e.preventDefault(); openSettings(); } });
$("setClose").addEventListener("click", () => $("setDlg").close());

// ---------- Theme & Accent ----------
function updateThemeColor() {
  const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  if (!bg) return;
  const metas = document.querySelectorAll('meta[name="theme-color"]');
  if (metas.length) {
    metas.forEach((m) => {
      m.removeAttribute("media");
      m.setAttribute("content", bg);
    });
  } else {
    const m = document.createElement("meta");
    m.name = "theme-color";
    m.content = bg;
    document.head.append(m);
  }
}

function getStoredTheme() {
  try { return localStorage.getItem("theme") || "system"; } catch { return "system"; }
}

function getStoredAccent() {
  try { return localStorage.getItem("accent") || "theme"; } catch { return "theme"; }
}

function updateThemeControls() {
  const cur = getStoredTheme();
  document.querySelectorAll("#themeSeg .seg-btn").forEach((b) => {
    const on = b.dataset.val === cur;
    b.classList.toggle("on", on);
    b.setAttribute("aria-checked", on ? "true" : "false");
  });
}

function updateAccentControls() {
  const cur = getStoredAccent();
  document.querySelectorAll("#accentSwatches .swatch").forEach((b) => {
    const on = b.dataset.accent === cur;
    b.classList.toggle("on", on);
    b.setAttribute("aria-checked", on ? "true" : "false");
  });
}

function setTheme(val) {
  if (val === "light" || val === "dark") {
    document.documentElement.dataset.theme = val;
    try { localStorage.setItem("theme", val); } catch {}
  } else {
    delete document.documentElement.dataset.theme;
    try { localStorage.setItem("theme", "system"); } catch {}
  }
  updateThemeControls();
  updateThemeColor();
  window.dispatchEvent(new Event("themechange"));
}

function setAccent(val) {
  if (val && val !== "theme") {
    document.documentElement.dataset.accent = val;
    try { localStorage.setItem("accent", val); } catch {}
  } else {
    delete document.documentElement.dataset.accent;
    try { localStorage.removeItem("accent"); } catch {}
  }
  updateAccentControls();
  window.dispatchEvent(new Event("themechange"));
}

const lookOf = () => document.documentElement.dataset.look || "warm";
function updateLookControls() {
  document.querySelectorAll("#lookCards .look").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.look === lookOf())));
}
function setLook(val) {
  if (val === "warm") delete document.documentElement.dataset.look;
  else document.documentElement.dataset.look = val;
  try { val === "warm" ? localStorage.removeItem("look") : localStorage.setItem("look", val); } catch {}
  updateLookControls();
  updateThemeColor();
  window.dispatchEvent(new Event("themechange"));
}
$("lookCards")?.addEventListener("click", (e) => {
  const b = e.target.closest(".look");
  if (b) setLook(b.dataset.look);
});

$("themeSeg")?.addEventListener("click", (e) => {
  const b = e.target.closest(".seg-btn");
  if (b?.dataset.val) setTheme(b.dataset.val);
});
$("accentSwatches")?.addEventListener("click", (e) => {
  const b = e.target.closest(".swatch");
  if (b?.dataset.accent) setAccent(b.dataset.accent);
});

updateLookControls();
updateThemeControls();
updateAccentControls();
updateThemeColor();
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if (!document.documentElement.dataset.theme) updateThemeColor();
});

const pushOk = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const pushSub = async () => (await navigator.serviceWorker.ready).pushManager.getSubscription();
async function openSettings() {
  closeNav();
  updateThemeControls();
  updateAccentControls();
  $("setNote").textContent = "";
  $("setPush").disabled = !pushOk;
  $("setPush").checked = pushOk && Notification.permission === "granted" && !!(await pushSub().catch(() => null));
  if (!pushOk) $("setNote").textContent = /iPhone|iPad/.test(navigator.userAgent)
    ? "On iPhone/iPad: Share → Add to Home Screen, then open the app from there." : "This browser doesn't support push notifications.";
  loadAuthSection();
  if (!$("setDlg").open) $("setDlg").showModal();
}

// ---------- Security (Passkey, TOTP, Sessions) ----------
let authStatus = null;

function shortUa(ua) {
  if (!ua) return "Other browser";
  let os = "Other device";
  if (/iPhone/i.test(ua)) os = "iPhone";
  else if (/iPad/i.test(ua)) os = "iPad";
  else if (/Macintosh|Mac OS/i.test(ua)) os = "macOS";
  else if (/Windows/i.test(ua)) os = "Windows";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/Linux/i.test(ua)) os = "Linux";

  let b = "Web";
  if (/Edg\//i.test(ua)) b = "Edge";
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) b = "Chrome";
  else if (/Firefox\//i.test(ua)) b = "Firefox";
  else if (/Safari\//i.test(ua) && !/Chrome/i.test(ua)) b = "Safari";

  return `${b} · ${os}`;
}

function relTime(ts) {
  if (!ts) return "";
  const ms = typeof ts === "number" ? ts : new Date(ts).getTime();
  if (isNaN(ms)) return "";
  const diff = Date.now() - ms;
  if (diff < 60000) return "just now";
  return ago(ms);
}

async function loadAuthSection() {
  const sec = $("secAuth");
  if (!sec) return;
  try {
    const res = await fetch("/auth/status");
    if (!res.ok) {
      sec.hidden = true;
      return;
    }
    authStatus = await res.json();
    sec.hidden = false;
    renderAuthSection(authStatus);
  } catch (err) {
    sec.hidden = true;
  }
}

function renderAuthSection(status) {
  const logoutRow = $("authLogoutRow");
  if (logoutRow) logoutRow.hidden = !!status.local;
  renderPasskeys();
  renderTotpSection(!!status.hasTotp);
  renderSessions();
}

async function renderPasskeys() {
  const list = $("authPasskeysList");
  const note = $("authPasskeyNote");
  if (!list) return;
  if (note) note.hidden = true;
  try {
    const passkeys = await getJson("/auth/passkeys");
    if (!Array.isArray(passkeys) || !passkeys.length) {
      list.innerHTML = '<div class="auth-empty">No passkeys yet.</div>';
      return;
    }
    list.innerHTML = passkeys.map((pk) => `
      <div class="auth-item" data-id="${esc(pk.id)}">
        <div class="auth-item-info">
          <span class="auth-item-title">${esc(pk.name || "Passkey")}</span>
          <span class="auth-item-sub">${pk.createdAt ? new Date(pk.createdAt).toLocaleString("vi-VN") : ""}</span>
        </div>
        <button type="button" class="btn btn-sm danger" data-del-pk="${esc(pk.id)}">Delete</button>
      </div>
    `).join("");
  } catch (err) {
    list.innerHTML = '<div class="auth-empty">Could not load passkeys.</div>';
  }
}

$("authPasskeysList")?.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-del-pk]");
  if (!btn) return;
  const id = btn.dataset.delPk;
  btn.disabled = true;
  const note = $("authPasskeyNote");
  if (note) note.hidden = true;
  try {
    const r = await post("/auth/passkeys/delete", { id });
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      throw new Error(j.error || "Could not delete the passkey.");
    }
    await renderPasskeys();
  } catch (err) {
    if (note) { note.textContent = err.message || String(err); note.hidden = false; }
  } finally {
    btn.disabled = false;
  }
});

$("authAddPasskeyBtn")?.addEventListener("click", async () => {
  const note = $("authPasskeyNote");
  if (note) note.hidden = true;
  if (!window.PublicKeyCredential) {
    if (note) { note.textContent = "This browser does not support WebAuthn / passkeys."; note.hidden = false; }
    return;
  }
  const btn = $("authAddPasskeyBtn");
  btn.disabled = true;
  try {
    const name = prompt("Passkey name:", "Passkey") ?? undefined;
    const optRes = await post("/auth/register/options", {});
    if (!optRes.ok) {
      const j = await optRes.json().catch(() => ({}));
      throw new Error(j.error || "Could not get registration options.");
    }
    const options = await optRes.json();
    const createOpts = {
      publicKey: {
        ...options,
        challenge: fromB64u(options.challenge),
        user: {
          ...options.user,
          id: fromB64u(options.user.id),
        },
        excludeCredentials: (options.excludeCredentials || []).map((c) => ({
          id: fromB64u(c.id),
          type: c.type || "public-key",
          transports: c.transports,
        })),
      },
    };
    const cred = await navigator.credentials.create(createOpts);
    if (!cred) throw new Error("Could not create the passkey.");
    const resp = cred.response;
    const verifyRes = await post("/auth/register/verify", {
      name: name?.trim() || undefined,
      id: cred.id || b64u(cred.rawId),
      clientDataJSON: b64u(resp.clientDataJSON),
      authenticatorData: b64u(resp.getAuthenticatorData ? resp.getAuthenticatorData() : resp.authenticatorData),
      publicKey: resp.getPublicKey ? b64u(resp.getPublicKey()) : undefined,
      publicKeyAlgorithm: resp.getPublicKeyAlgorithm ? resp.getPublicKeyAlgorithm() : undefined,
    });
    if (!verifyRes.ok) {
      const j = await verifyRes.json().catch(() => ({}));
      throw new Error(j.error || "Passkey verification failed.");
    }
    await renderPasskeys();
  } catch (err) {
    if (err.name !== "NotAllowedError" && err.name !== "AbortError") {
      if (note) { note.textContent = err.message || String(err); note.hidden = false; }
    }
  } finally {
    btn.disabled = false;
  }
});

function renderTotpSection(hasTotp) {
  const statusBadge = $("authTotpStatus");
  const body = $("authTotpBody");
  const note = $("authTotpNote");
  if (note) note.hidden = true;
  if (!body) return;
  if (hasTotp) {
    if (statusBadge) { statusBadge.textContent = "On"; statusBadge.className = "auth-status-badge okay"; }
    body.innerHTML = '<button type="button" class="btn btn-sm danger" id="authDisableTotpBtn">Turn off TOTP</button>';
  } else {
    if (statusBadge) { statusBadge.textContent = "Off"; statusBadge.className = "auth-status-badge"; }
    body.innerHTML = '<button type="button" class="btn btn-sm" id="authSetupTotpBtn">Set up TOTP</button>';
  }
}

$("authTotpBody")?.addEventListener("click", async (e) => {
  const setupBtn = e.target.closest("#authSetupTotpBtn");
  const disableBtn = e.target.closest("#authDisableTotpBtn");
  const copyBtn = e.target.closest("#authCopySecretBtn");
  const cancelBtn = e.target.closest("#authCancelTotpBtn");
  const confirmBtn = e.target.closest("#authConfirmTotpBtn");
  const note = $("authTotpNote");
  if (note) note.hidden = true;

  if (disableBtn) {
    disableBtn.disabled = true;
    try {
      const r = await post("/auth/totp/disable", {});
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error || "Could not turn off TOTP.");
      }
      if (authStatus) authStatus.hasTotp = false;
      renderTotpSection(false);
    } catch (err) {
      if (note) { note.textContent = err.message || String(err); note.hidden = false; }
      disableBtn.disabled = false;
    }
  } else if (setupBtn) {
    setupBtn.disabled = true;
    try {
      const r = await post("/auth/totp/setup", {});
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error || "Could not start TOTP setup.");
      }
      const data = await r.json();
      $("authTotpBody").innerHTML = `
        <div class="totp-setup">
          <div class="totp-secret-row">
            <span class="totp-lbl">Secret key:</span>
            <code class="mono totp-secret" id="authTotpSecretVal">${esc(data.secret)}</code>
            <button type="button" class="btn btn-sm" id="authCopySecretBtn">Copy</button>
          </div>
          ${data.uri ? `<div class="totp-link-row"><a href="${esc(data.uri)}" class="login-link">Open in authenticator app</a></div>` : ""}
          <div class="totp-confirm-row">
            <input type="text" id="authTotpConfirmCode" placeholder="6-digit code" maxlength="6" inputmode="numeric" class="input-text">
            <button type="button" class="btn primary btn-sm" id="authConfirmTotpBtn">Confirm</button>
            <button type="button" class="btn btn-sm" id="authCancelTotpBtn">Cancel</button>
          </div>
        </div>
      `;
    } catch (err) {
      if (note) { note.textContent = err.message || String(err); note.hidden = false; }
      setupBtn.disabled = false;
    }
  } else if (copyBtn) {
    const code = $("authTotpSecretVal")?.textContent;
    if (code) {
      navigator.clipboard.writeText(code).then(() => {
        copyBtn.textContent = "Copied";
        setTimeout(() => { if (copyBtn) copyBtn.textContent = "Copy"; }, 2000);
      }).catch(() => {});
    }
  } else if (cancelBtn) {
    renderTotpSection(authStatus?.hasTotp ?? false);
  } else if (confirmBtn) {
    const codeInput = $("authTotpConfirmCode");
    const code = codeInput?.value.trim();
    if (!code) {
      if (note) { note.textContent = "Please enter the 6-digit TOTP code."; note.hidden = false; }
      codeInput?.focus();
      return;
    }
    confirmBtn.disabled = true;
    try {
      const r = await post("/auth/totp/confirm", { code });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error || "Incorrect confirmation code.");
      }
      if (authStatus) authStatus.hasTotp = true;
      renderTotpSection(true);
    } catch (err) {
      if (note) { note.textContent = err.message || String(err); note.hidden = false; }
      confirmBtn.disabled = false;
    }
  }
});

async function renderSessions() {
  const list = $("authSessionsList");
  const note = $("authSessionNote");
  if (!list) return;
  if (note) note.hidden = true;
  try {
    const sessions = await getJson("/auth/sessions");
    if (!Array.isArray(sessions) || !sessions.length) {
      list.innerHTML = '<div class="auth-empty">No active sessions.</div>';
      return;
    }
    list.innerHTML = sessions.map((s) => `
      <div class="auth-item" data-id="${esc(s.id)}">
        <div class="auth-item-info">
          <span class="auth-item-title">${esc(shortUa(s.ua))}${s.current ? ' <span class="badge-current">this session</span>' : ""}</span>
          <span class="auth-item-sub">${esc(s.ip || "")}${s.lastSeen ? ` · ${relTime(s.lastSeen)}` : ""}</span>
        </div>
        ${s.current ? "" : `<button type="button" class="btn btn-sm danger" data-revoke-sid="${esc(s.id)}">Revoke</button>`}
      </div>
    `).join("");
  } catch (err) {
    list.innerHTML = '<div class="auth-empty">Could not load sessions.</div>';
  }
}

$("authSessionsList")?.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-revoke-sid]");
  if (!btn) return;
  const id = btn.dataset.revokeSid;
  btn.disabled = true;
  const note = $("authSessionNote");
  if (note) note.hidden = true;
  try {
    const r = await post("/auth/sessions/revoke", { id });
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      throw new Error(j.error || "Could not revoke the session.");
    }
    await renderSessions();
  } catch (err) {
    if (note) { note.textContent = err.message || String(err); note.hidden = false; }
  } finally {
    btn.disabled = false;
  }
});

$("authLogoutBtn")?.addEventListener("click", async () => {
  try {
    await post("/auth/logout", {});
  } catch {}
  location.href = "/login.html";
});
$("setPush").addEventListener("change", async (e) => {
  const box = e.target, on = box.checked;
  box.disabled = true; $("setNote").textContent = "";
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (on) {
      if (await Notification.requestPermission() !== "granted") throw new Error("Notifications are blocked for this site. Allow them in the browser's site settings.");
      if (!sub) {
        const { key } = await getJson("/push/key");
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)) });
      }
      const r = await post("/push/subscribe", { sub: sub.toJSON() });
      if (!r.ok) throw new Error((await r.json()).error);
    } else if (sub) {
      await post("/push/unsubscribe", { endpoint: sub.endpoint });
      await sub.unsubscribe();
    }
  } catch (err) {
    box.checked = !on;
    $("setNote").textContent = err.message || String(err);
  } finally { box.disabled = false; }
});
