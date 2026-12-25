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

const $ = (id) => document.getElementById(id);
const errEl = $("loginErr");
const noteEl = $("loginNote");

function showError(msg) {
  errEl.textContent = msg;
  errEl.hidden = !msg;
}

function showNote(msg) {
  noteEl.textContent = msg;
  noteEl.hidden = !msg;
}

// Back to the app on the session the link asked for; nothing else is taken from the query.
function goHome() {
  const sid = new URLSearchParams(location.search).get("session");
  location.href = sid ? "/?session=" + encodeURIComponent(sid) : "/";
}

let rpReady = true;
let passkeySupported = true;

async function init() {
  try {
    const res = await fetch("/auth/status");
    if (!res.ok) {
      if (res.status === 429) {
        showError("Too many requests. Please try again later.");
      }
      return;
    }
    const status = await res.json();
    if (status.authed || status.local) {
      goHome();
      return;
    }

    passkeySupported = typeof window !== "undefined" && !!window.PublicKeyCredential;
    rpReady = status.rpReady !== false;

    if (!passkeySupported) {
      $("passkeyBtn").disabled = true;
      $("regBtn").disabled = true;
      showNote("This browser does not support WebAuthn / passkeys.");
    } else if (!rpReady) {
      $("passkeyBtn").disabled = true;
      $("regBtn").disabled = true;
      showNote("Passkeys are not available on this domain.");
    }

    if (status.hasTotp) {
      $("totpSec").hidden = false;
    } else {
      $("totpSec").hidden = true;
    }

    if (!status.hasPasskey) {
      $("regSec").hidden = false;
      $("regToggleWrap").hidden = true;
    } else {
      $("regSec").hidden = true;
      $("regToggleWrap").hidden = false;
    }
  } catch (err) {
    showError("Cannot reach the authentication server.");
  }
}

$("passkeyBtn").addEventListener("click", async () => {
  showError("");
  const btn = $("passkeyBtn");
  btn.disabled = true;
  try {
    const optRes = await fetch("/auth/login/options", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    if (!optRes.ok) {
      const j = await optRes.json().catch(() => ({}));
      throw new Error(j.error || (optRes.status === 429 ? "Too many requests. Please try again later." : `Error ${optRes.status}`));
    }
    const options = await optRes.json();
    const cred = await navigator.credentials.get({
      publicKey: {
        challenge: fromB64u(options.challenge),
        rpId: options.rpId,
        userVerification: options.userVerification || "preferred",
        timeout: options.timeout || 60000,
        allowCredentials: (options.allowCredentials || []).map((c) => ({
          id: fromB64u(c.id),
          type: c.type || "public-key",
          transports: c.transports,
        })),
      },
    });
    if (!cred) throw new Error("No response from the security key.");

    const verifyRes = await fetch("/auth/login/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: cred.id || b64u(cred.rawId),
        clientDataJSON: b64u(cred.response.clientDataJSON),
        authenticatorData: b64u(cred.response.authenticatorData),
        signature: b64u(cred.response.signature),
      }),
    });
    if (!verifyRes.ok) {
      const j = await verifyRes.json().catch(() => ({}));
      throw new Error(j.error || (verifyRes.status === 429 ? "Too many requests. Please try again later." : "Passkey verification failed."));
    }
    goHome();
  } catch (err) {
    if (err.name !== "NotAllowedError" && err.name !== "AbortError") {
      showError(err.message || String(err));
    }
  } finally {
    if (passkeySupported && rpReady) btn.disabled = false;
  }
});

$("totpForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  showError("");
  const code = $("totpCode").value.trim();
  if (!code) {
    showError("Please enter the TOTP code.");
    $("totpCode").focus();
    return;
  }
  const btn = $("totpBtn");
  btn.disabled = true;
  try {
    const res = await fetch("/auth/totp/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j.error || (res.status === 429 ? "Too many requests. Please try again later." : "Incorrect TOTP code."));
    }
    goHome();
  } catch (err) {
    showError(err.message || String(err));
  } finally {
    btn.disabled = false;
  }
});

$("regToggleLink")?.addEventListener("click", (e) => {
  e.preventDefault();
  $("regSec").hidden = false;
  $("regToggleWrap").hidden = true;
  $("regCode").focus();
});

$("regForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  showError("");
  const code = $("regCode").value.trim();
  const btn = $("regBtn");
  btn.disabled = true;
  try {
    const optRes = await fetch("/auth/register/options", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(code ? { code } : {}),
    });
    if (!optRes.ok) {
      const j = await optRes.json().catch(() => ({}));
      throw new Error(j.error || (optRes.status === 429 ? "Too many requests. Please try again later." : "Could not get registration options."));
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
    if (!cred) throw new Error("Could not create the security key.");

    const resp = cred.response;
    const verifyBody = {
      code: code || undefined,
      id: cred.id || b64u(cred.rawId),
      clientDataJSON: b64u(resp.clientDataJSON),
      authenticatorData: b64u(resp.getAuthenticatorData ? resp.getAuthenticatorData() : resp.authenticatorData),
      publicKey: resp.getPublicKey ? b64u(resp.getPublicKey()) : undefined,
      publicKeyAlgorithm: resp.getPublicKeyAlgorithm ? resp.getPublicKeyAlgorithm() : undefined,
    };

    const verifyRes = await fetch("/auth/register/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(verifyBody),
    });
    if (!verifyRes.ok) {
      const j = await verifyRes.json().catch(() => ({}));
      throw new Error(j.error || (verifyRes.status === 429 ? "Too many requests. Please try again later." : "Passkey registration failed."));
    }
    goHome();
  } catch (err) {
    if (err.name !== "NotAllowedError" && err.name !== "AbortError") {
      showError(err.message || String(err));
    }
  } finally {
    if (passkeySupported && rpReady) btn.disabled = false;
  }
});

init();
