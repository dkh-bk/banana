// App authentication endpoints: passkey registration & login, TOTP backup setup & login, session & passkey management.
import type { IncomingMessage, ServerResponse } from "node:http";
import { json, readJson, trusted, type Route } from "../lib/http.js";
import { isLocal } from "../lib/cfaccess.js";
import {
  checkRegistrationCode,
  checkSession,
  clearCookie,
  confirmTotp,
  createSession,
  disableTotp,
  fail,
  getRpConfig,
  limited,
  listSessions,
  loadStore,
  loginOptions,
  peekRegistrationCode,
  registrationOptions,
  revokeCurrentSession,
  revokeSession,
  saveStore,
  sessionCookie,
  setupTotp,
  verifyLogin,
  verifyRegistration,
  verifyTotp,
} from "../lib/auth.js";

const RATE_ERR = { error: "Too many attempts, try again later." };
const LOGIN_ERR = { error: "Login failed." };

function isAuthedOrLocal(req: IncomingMessage): { local: boolean; authed: boolean; ok: boolean } {
  const local = isLocal(req);
  const authed = !!checkSession(req);
  return { local, authed, ok: local || authed };
}

function sendWithCookie(res: ServerResponse, status: number, cookie: string, data: unknown) {
  res.writeHead(status, { "content-type": "application/json", "set-cookie": cookie }).end(JSON.stringify(data));
}

export const routes: Route[] = [
  {
    method: "GET",
    match: "/auth/status",
    handle: async (req, res) => {
      const { local, authed } = isAuthedOrLocal(req);
      const store = loadStore();
      json(res, 200, {
        local,
        authed,
        hasPasskey: store.passkeys.length > 0,
        hasTotp: !!store.totp?.secret,
        rpReady: !!getRpConfig(),
      });
    },
  },
  {
    method: "POST",
    match: "/auth/register/options",
    handle: async (req, res) => {
      if (!trusted(req, true)) return json(res, 403, { error: "Forbidden" });
      if (!getRpConfig()) return json(res, 400, { error: "PUBLIC_HOST not set" });
      const body = await readJson(req, 20_000);
      const { ok, authed } = isAuthedOrLocal(req);
      if (!ok) {
        if (limited()) return json(res, 429, RATE_ERR);
        if (!peekRegistrationCode(body?.code)) {
          fail();
          return json(res, 401, LOGIN_ERR);
        }
      }
      json(res, 200, registrationOptions(authed));
    },
  },
  {
    method: "POST",
    match: "/auth/register/verify",
    handle: async (req, res) => {
      if (!trusted(req, true)) return json(res, 403, { error: "Forbidden" });
      if (!getRpConfig()) return json(res, 400, { error: "PUBLIC_HOST not set" });
      const body = await readJson(req, 20_000);
      const { ok, authed } = isAuthedOrLocal(req);
      if (!ok) {
        if (limited()) return json(res, 429, RATE_ERR);
        if (!checkRegistrationCode(body?.code)) {
          fail();
          return json(res, 401, LOGIN_ERR);
        }
      }
      try {
        const pk = verifyRegistration(body);
        if (!authed) {
          const token = createSession(req);
          return sendWithCookie(res, 200, sessionCookie(token), {
            ok: true,
            passkey: { id: pk.id, name: pk.name, createdAt: pk.createdAt },
          });
        }
        json(res, 200, { ok: true, passkey: { id: pk.id, name: pk.name, createdAt: pk.createdAt } });
      } catch {
        if (!ok) fail();
        json(res, 400, LOGIN_ERR);
      }
    },
  },
  {
    method: "POST",
    match: "/auth/login/options",
    handle: async (req, res) => {
      if (!trusted(req, true)) return json(res, 403, { error: "Forbidden" });
      if (!getRpConfig()) return json(res, 400, { error: "PUBLIC_HOST not set" });
      await readJson(req, 20_000);
      if (limited()) return json(res, 429, RATE_ERR);
      json(res, 200, loginOptions());
    },
  },
  {
    method: "POST",
    match: "/auth/login/verify",
    handle: async (req, res) => {
      if (!trusted(req, true)) return json(res, 403, { error: "Forbidden" });
      if (!getRpConfig()) return json(res, 400, { error: "PUBLIC_HOST not set" });
      const body = await readJson(req, 20_000);
      if (limited()) return json(res, 429, RATE_ERR);
      try {
        verifyLogin(body);
        const token = createSession(req);
        sendWithCookie(res, 200, sessionCookie(token), { ok: true });
      } catch {
        fail();
        json(res, 401, LOGIN_ERR);
      }
    },
  },
  {
    method: "POST",
    match: "/auth/totp/login",
    handle: async (req, res) => {
      if (!trusted(req, true)) return json(res, 403, { error: "Forbidden" });
      const body = await readJson(req, 20_000);
      if (limited()) return json(res, 429, RATE_ERR);
      const store = loadStore();
      if (!store.totp?.secret) return json(res, 400, LOGIN_ERR);
      if (!verifyTotp(body?.code)) {
        fail();
        return json(res, 401, LOGIN_ERR);
      }
      const token = createSession(req);
      sendWithCookie(res, 200, sessionCookie(token), { ok: true });
    },
  },
  {
    method: "POST",
    match: "/auth/totp/setup",
    handle: async (req, res) => {
      if (!trusted(req, true)) return json(res, 403, { error: "Forbidden" });
      await readJson(req, 20_000);
      if (!isAuthedOrLocal(req).ok) return json(res, 401, { error: "Login required" });
      json(res, 200, setupTotp());
    },
  },
  {
    method: "POST",
    match: "/auth/totp/confirm",
    handle: async (req, res) => {
      if (!trusted(req, true)) return json(res, 403, { error: "Forbidden" });
      const body = await readJson(req, 20_000);
      if (!isAuthedOrLocal(req).ok) return json(res, 401, { error: "Login required" });
      if (!confirmTotp(body?.code)) return json(res, 400, { error: "Invalid code." });
      json(res, 200, { ok: true });
    },
  },
  {
    method: "POST",
    match: "/auth/totp/disable",
    handle: async (req, res) => {
      if (!trusted(req, true)) return json(res, 403, { error: "Forbidden" });
      await readJson(req, 20_000);
      if (!isAuthedOrLocal(req).ok) return json(res, 401, { error: "Login required" });
      disableTotp();
      json(res, 200, { ok: true });
    },
  },
  {
    method: "GET",
    match: "/auth/sessions",
    handle: async (req, res) => {
      if (!isAuthedOrLocal(req).ok) return json(res, 401, { error: "Login required" });
      json(res, 200, listSessions(req));
    },
  },
  {
    method: "POST",
    match: "/auth/sessions/revoke",
    handle: async (req, res) => {
      if (!trusted(req, true)) return json(res, 403, { error: "Forbidden" });
      const body = await readJson(req, 20_000);
      if (!isAuthedOrLocal(req).ok) return json(res, 401, { error: "Login required" });
      const ok = typeof body?.id === "string" && revokeSession(body.id);
      json(res, 200, { ok });
    },
  },
  {
    method: "GET",
    match: "/auth/passkeys",
    handle: async (req, res) => {
      if (!isAuthedOrLocal(req).ok) return json(res, 401, { error: "Login required" });
      const store = loadStore();
      json(res, 200, store.passkeys.map((p) => ({ id: p.id, name: p.name, createdAt: p.createdAt })));
    },
  },
  {
    method: "POST",
    match: "/auth/passkeys/delete",
    handle: async (req, res) => {
      if (!trusted(req, true)) return json(res, 403, { error: "Forbidden" });
      const body = await readJson(req, 20_000);
      if (!isAuthedOrLocal(req).ok) return json(res, 401, { error: "Login required" });
      const id = body?.id;
      if (typeof id !== "string" || !id) return json(res, 400, { error: "Missing passkey id." });
      const store = loadStore();
      const idx = store.passkeys.findIndex((p) => p.id === id);
      if (idx === -1) return json(res, 404, { error: "Passkey not found." });
      if (store.passkeys.length <= 1 && !store.totp?.secret) {
        return json(res, 400, { error: "Cannot delete the last passkey when TOTP is not configured." });
      }
      store.passkeys.splice(idx, 1);
      saveStore(store);
      json(res, 200, { ok: true });
    },
  },
  {
    method: "POST",
    match: "/auth/logout",
    handle: async (req, res) => {
      if (!trusted(req, true)) return json(res, 403, { error: "Forbidden" });
      await readJson(req, 20_000);
      if (!isAuthedOrLocal(req).ok) return json(res, 401, { error: "Login required" });
      revokeCurrentSession(req);
      sendWithCookie(res, 200, clearCookie(), { ok: true });
    },
  },
];
