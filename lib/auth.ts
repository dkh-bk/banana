// App authentication: WebAuthn passkeys (SPKI DER, no CBOR), RFC 6238 TOTP backup, revocable 7-day sliding sessions,
// one-time bootstrap registration code, and global in-memory rate-limiting.
import type { IncomingMessage } from "node:http";
import crypto from "node:crypto";
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isLocal } from "./cfaccess.js";

export type Passkey = {
  id: string;
  publicKey: string; // b64url SPKI DER
  alg: number; // -7 ES256, -8 Ed25519, -257 RS256
  signCount: number;
  name: string;
  createdAt: number;
};

export type TotpConfig = {
  secret: string; // base32
  lastStep?: number;
};

export type Session = {
  idHash: string; // hex sha256(token)
  createdAt: number;
  lastSeen: number;
  ua: string;
  ip: string;
};

export type RegistrationCode = {
  hash: string; // hex sha256(code)
  expiresAt: number;
};

export type AuthStore = {
  passkeys: Passkey[];
  totp: TotpConfig | null;
  pendingTotp?: string | null;
  sessions: Session[];
  registrationCode: RegistrationCode | null;
};

export const b64url = {
  encode: (b: Buffer | Uint8Array): string => Buffer.from(b).toString("base64url"),
  decode: (s: string): Buffer => Buffer.from(s, "base64url"),
};

export const sha256 = (data: Buffer | string): Buffer => crypto.createHash("sha256").update(data).digest();
export const sha256Hex = (data: Buffer | string): string => sha256(data).toString("hex");

function authFilePath(): string {
  return process.env.AUTH_FILE?.trim() || join(homedir(), ".config", "claude-sdk-web", "auth.json");
}

function emptyStore(): AuthStore {
  return { passkeys: [], totp: null, pendingTotp: null, sessions: [], registrationCode: null };
}

let cachedStore: AuthStore | null = null;
let cachedFile = "";
let cachedMtime = 0;

export function loadStore(): AuthStore {
  const file = authFilePath();
  let mtime = 0;
  try {
    mtime = statSync(file).mtimeMs;
  } catch {
    const s = emptyStore();
    cachedStore = s;
    cachedFile = file;
    cachedMtime = 0;
    return s;
  }
  if (cachedStore && cachedFile === file && cachedMtime === mtime) {
    return cachedStore;
  }
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    const s: AuthStore = {
      passkeys: Array.isArray(raw.passkeys) ? raw.passkeys : [],
      totp: raw.totp && typeof raw.totp.secret === "string" ? raw.totp : null,
      pendingTotp: typeof raw.pendingTotp === "string" ? raw.pendingTotp : null,
      sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
      registrationCode:
        raw.registrationCode && typeof raw.registrationCode.hash === "string" && typeof raw.registrationCode.expiresAt === "number"
          ? raw.registrationCode
          : null,
    };
    cachedStore = s;
    cachedFile = file;
    cachedMtime = mtime;
    return s;
  } catch {
    const s = emptyStore();
    cachedStore = s;
    cachedFile = file;
    cachedMtime = 0;
    return s;
  }
}

export function saveStore(store: AuthStore): void {
  const file = authFilePath();
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
  writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
  renameSync(tmp, file);
  cachedStore = store;
  cachedFile = file;
  try {
    cachedMtime = statSync(file).mtimeMs;
  } catch {
    cachedMtime = Date.now();
  }
}

// --- Base32 & TOTP (RFC 6238, SHA1, 6 digits, 30 s) ---

const B32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer | Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += B32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

export function base32Decode(str: string): Buffer {
  const clean = str.toUpperCase().replace(/=+$/, "").replace(/\s+/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = B32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) throw new Error("Invalid base32 character");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function totpCode(secretBase32: string, timeStepCounter: number): string {
  const key = base32Decode(secretBase32);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(Math.floor(timeStepCounter)));
  const hmac = crypto.createHmac("sha1", key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = ((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
  return code;
}

export function totpUri(secretBase32: string): string {
  return `otpauth://totp/claude-sdk-web?secret=${encodeURIComponent(secretBase32)}&issuer=claude-sdk-web`;
}

function safeCodeMatch(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

export function verifyTotp(code: string, now = Date.now()): boolean {
  if (typeof code !== "string" || !/^\d{6}$/.test(code.trim())) return false;
  const clean = code.trim();
  const store = loadStore();
  if (!store.totp?.secret) return false;
  const step = Math.floor(now / 1000 / 30);
  for (const delta of [0, -1, 1]) {
    const s = step + delta;
    if (store.totp.lastStep !== undefined && s <= store.totp.lastStep) continue; // no replay, no going back
    if (safeCodeMatch(totpCode(store.totp.secret, s), clean)) {
      store.totp.lastStep = s;
      saveStore(store);
      return true;
    }
  }
  return false;
}

export function setupTotp(): { secret: string; uri: string } {
  const secret = base32Encode(crypto.randomBytes(20));
  const store = loadStore();
  store.pendingTotp = secret;
  saveStore(store);
  return { secret, uri: totpUri(secret) };
}

export function confirmTotp(code: string, now = Date.now()): boolean {
  if (typeof code !== "string" || !/^\d{6}$/.test(code.trim())) return false;
  const clean = code.trim();
  const store = loadStore();
  const pending = store.pendingTotp;
  if (!pending) return false;
  const step = Math.floor(now / 1000 / 30);
  for (const delta of [0, -1, 1]) {
    const s = step + delta;
    if (safeCodeMatch(totpCode(pending, s), clean)) {
      store.totp = { secret: pending, lastStep: s };
      store.pendingTotp = null;
      saveStore(store);
      return true;
    }
  }
  return false;
}

export function disableTotp(): void {
  const store = loadStore();
  store.totp = null;
  store.pendingTotp = null;
  saveStore(store);
}

// --- Rate-limit (global in-memory: 5 failures in sliding 15 min window) ---

const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX_FAILS = 5;
let failures: number[] = [];

function pruneFailures(now = Date.now()): void {
  const cutoff = now - RATE_WINDOW_MS;
  failures = failures.filter((t) => t > cutoff);
}

export function limited(now = Date.now()): boolean {
  pruneFailures(now);
  return failures.length >= RATE_MAX_FAILS;
}

export function fail(now = Date.now()): void {
  pruneFailures(now);
  failures.push(now);
}

// --- Challenges (in-memory, 32 random bytes, single use, TTL 5 min) ---

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
type ChallengeEntry = { kind: "create" | "get"; expiresAt: number };
const challenges = new Map<string, ChallengeEntry>();

function issueChallenge(kind: "create" | "get", now = Date.now()): string {
  for (const [k, v] of challenges) {
    if (v.expiresAt <= now) challenges.delete(k);
  }
  const ch = b64url.encode(crypto.randomBytes(32));
  challenges.set(ch, { kind, expiresAt: now + CHALLENGE_TTL_MS });
  return ch;
}

function consumeChallenge(ch: unknown, kind: "create" | "get", now = Date.now()): boolean {
  if (typeof ch !== "string") return false;
  const entry = challenges.get(ch);
  if (!entry) return false;
  challenges.delete(ch);
  return entry.kind === kind && entry.expiresAt > now;
}

export function _resetForTests(): void {
  failures = [];
  challenges.clear();
  cachedStore = null;
  cachedFile = "";
  cachedMtime = 0;
}

// --- RP Config & WebAuthn ---

export function getRpConfig(): { rpId: string; origin: string } | null {
  const rpId = process.env.AUTH_RP_ID?.trim() || process.env.PUBLIC_HOST?.trim().replace(/:\d+$/, "");
  if (!rpId) return null;
  const origin = process.env.AUTH_ORIGIN?.trim() || `https://${rpId}`;
  return { rpId, origin };
}

const ALLOWED_ALGS = new Set([-7, -8, -257]);

export function registrationOptions(_authed = false) {
  const rp = getRpConfig();
  if (!rp) throw new Error("PUBLIC_HOST not set");
  const store = loadStore();
  return {
    challenge: issueChallenge("create"),
    rp: { id: rp.rpId, name: "claude-sdk-web" },
    user: {
      id: b64url.encode(Buffer.from("owner")),
      name: "owner",
      displayName: "Owner",
    },
    pubKeyCredParams: [
      { type: "public-key", alg: -7 },
      { type: "public-key", alg: -8 },
      { type: "public-key", alg: -257 },
    ],
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "required",
    },
    timeout: 60_000,
    attestation: "none",
    excludeCredentials: store.passkeys.map((p) => ({ id: p.id, type: "public-key" })),
  };
}

export function verifyRegistration(body: any): Passkey {
  const rp = getRpConfig();
  if (!rp) throw new Error("PUBLIC_HOST not set");
  if (!body || typeof body !== "object") throw new Error("Invalid registration payload");

  const { id, clientDataJSON, authenticatorData, publicKey, publicKeyAlgorithm, name } = body;
  if (
    typeof id !== "string" || !id ||
    typeof clientDataJSON !== "string" ||
    typeof authenticatorData !== "string" ||
    typeof publicKey !== "string" ||
    typeof publicKeyAlgorithm !== "number"
  ) {
    throw new Error("Missing registration fields");
  }

  if (!ALLOWED_ALGS.has(publicKeyAlgorithm)) {
    throw new Error("Unsupported publicKeyAlgorithm");
  }

  const clientDataBuf = b64url.decode(clientDataJSON);
  let clientData: any;
  try {
    clientData = JSON.parse(clientDataBuf.toString("utf8"));
  } catch {
    throw new Error("Invalid clientDataJSON");
  }

  if (clientData.type !== "webauthn.create") throw new Error("Invalid clientData.type");
  if (clientData.origin !== rp.origin) throw new Error("Origin mismatch");
  if (!consumeChallenge(clientData.challenge, "create")) throw new Error("Invalid or expired challenge");

  const authData = b64url.decode(authenticatorData);
  if (authData.length < 37) throw new Error("authenticatorData too short");

  const rpIdHash = authData.subarray(0, 32);
  if (!crypto.timingSafeEqual(rpIdHash, sha256(rp.rpId))) throw new Error("rpIdHash mismatch");

  const flags = authData[32];
  if ((flags & 0x01) === 0 || (flags & 0x04) === 0) throw new Error("UP or UV flag missing");

  const signCount = authData.readUInt32BE(33);

  const spkiBuf = b64url.decode(publicKey);
  try {
    crypto.createPublicKey({ key: spkiBuf, format: "der", type: "spki" });
  } catch {
    throw new Error("Invalid SPKI public key");
  }

  const store = loadStore();
  if (store.passkeys.some((p) => p.id === id)) {
    throw new Error("Duplicate credential id");
  }

  const normalizedId = b64url.encode(b64url.decode(id));
  if (normalizedId !== id) throw new Error("Invalid credential id encoding");

  const passkey: Passkey = {
    id,
    publicKey: b64url.encode(spkiBuf),
    alg: publicKeyAlgorithm,
    signCount,
    name: typeof name === "string" && name.trim() ? name.trim().slice(0, 64) : `Passkey ${store.passkeys.length + 1}`,
    createdAt: Date.now(),
  };

  store.passkeys.push(passkey);
  saveStore(store);
  return passkey;
}

export function loginOptions() {
  const rp = getRpConfig();
  if (!rp) throw new Error("PUBLIC_HOST not set");
  return {
    challenge: issueChallenge("get"),
    rpId: rp.rpId,
    userVerification: "required",
    timeout: 60_000,
    allowCredentials: [],
  };
}

export function verifyLogin(body: any): Passkey {
  const rp = getRpConfig();
  if (!rp) throw new Error("PUBLIC_HOST not set");
  if (!body || typeof body !== "object") throw new Error("Invalid login payload");

  const { id, clientDataJSON, authenticatorData, signature } = body;
  if (
    typeof id !== "string" || !id ||
    typeof clientDataJSON !== "string" ||
    typeof authenticatorData !== "string" ||
    typeof signature !== "string"
  ) {
    throw new Error("Missing login fields");
  }

  const clientDataBuf = b64url.decode(clientDataJSON);
  let clientData: any;
  try {
    clientData = JSON.parse(clientDataBuf.toString("utf8"));
  } catch {
    throw new Error("Invalid clientDataJSON");
  }

  if (clientData.type !== "webauthn.get") throw new Error("Invalid clientData.type");
  if (clientData.origin !== rp.origin) throw new Error("Origin mismatch");
  if (!consumeChallenge(clientData.challenge, "get")) throw new Error("Invalid or expired challenge");

  const authData = b64url.decode(authenticatorData);
  if (authData.length < 37) throw new Error("authenticatorData too short");

  const rpIdHash = authData.subarray(0, 32);
  if (!crypto.timingSafeEqual(rpIdHash, sha256(rp.rpId))) throw new Error("rpIdHash mismatch");

  const flags = authData[32];
  if ((flags & 0x01) === 0 || (flags & 0x04) === 0) throw new Error("UP or UV flag missing");

  const newSignCount = authData.readUInt32BE(33);

  const store = loadStore();
  const passkey = store.passkeys.find((p) => p.id === id);
  if (!passkey) throw new Error("Unknown credential");

  const keyObj = crypto.createPublicKey({
    key: b64url.decode(passkey.publicKey),
    format: "der",
    type: "spki",
  });

  const signedData = Buffer.concat([authData, sha256(clientDataBuf)]);
  const sigBuf = b64url.decode(signature);

  let ok = false;
  if (passkey.alg === -7) {
    ok = crypto.verify("sha256", signedData, { key: keyObj, dsaEncoding: "der" }, sigBuf);
  } else if (passkey.alg === -257) {
    ok = crypto.verify("sha256", signedData, keyObj, sigBuf);
  } else if (passkey.alg === -8) {
    ok = crypto.verify(null, signedData, keyObj, sigBuf);
  }
  if (!ok) throw new Error("Signature verification failed");

  if (passkey.signCount > 0 || newSignCount > 0) {
    if (newSignCount <= passkey.signCount) throw new Error("signCount regression");
    passkey.signCount = newSignCount;
    saveStore(store);
  }

  return passkey;
}

// --- Registration code (8+ random chars, store hash only, TTL 15 min, single use) ---

const REG_CODE_TTL_MS = 15 * 60 * 1000;

export function newRegistrationCode(now = Date.now()): string {
  const code = b64url.encode(crypto.randomBytes(9)); // 12 random url-safe chars
  const store = loadStore();
  store.registrationCode = {
    hash: sha256Hex(code),
    expiresAt: now + REG_CODE_TTL_MS,
  };
  saveStore(store);
  return code;
}

export function peekRegistrationCode(code: unknown, now = Date.now()): boolean {
  if (typeof code !== "string" || !code.trim()) return false;
  const store = loadStore();
  const rc = store.registrationCode;
  if (!rc || rc.expiresAt <= now) return false;
  const actual = Buffer.from(sha256Hex(code.trim()), "hex");
  const expected = Buffer.from(rc.hash, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export function checkRegistrationCode(code: unknown, now = Date.now()): boolean {
  if (!peekRegistrationCode(code, now)) return false;
  const store = loadStore();
  store.registrationCode = null;
  saveStore(store);
  return true;
}

export function ensureBootstrapCode(now = Date.now()): string | null {
  const store = loadStore();
  const hasPasskey = store.passkeys.length > 0;
  const hasTotp = !!store.totp?.secret;
  const hasValidCode = !!store.registrationCode && store.registrationCode.expiresAt > now;
  if (!hasPasskey && !hasTotp && !hasValidCode) {
    const code = newRegistrationCode(now);
    console.log(`[auth] First-time registration code (valid 15m): ${code}`);
    return code;
  }
  return null;
}

// --- Sessions (7 days sliding, refresh at most once per 10 min) ---

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_REFRESH_MS = 10 * 60 * 1000;
const COOKIE_NAME = "csw_session";

function extractSessionToken(req: IncomingMessage): string | null {
  const raw = req.headers?.cookie;
  if (typeof raw !== "string") return null;
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    if (k === COOKIE_NAME) {
      const v = part.slice(eq + 1).trim();
      return v || null;
    }
  }
  return null;
}

export function sessionCookie(token: string): string {
  return `${COOKIE_NAME}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=604800`;
}

export function clearCookie(): string {
  return `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`;
}

export function createSession(req: IncomingMessage, now = Date.now()): string {
  const token = b64url.encode(crypto.randomBytes(32));
  const idHash = sha256Hex(token);
  const uaRaw = req.headers?.["user-agent"];
  const ua = (typeof uaRaw === "string" ? uaRaw : "").slice(0, 200);
  const ipRaw = req.headers?.["cf-connecting-ip"];
  const ip = typeof ipRaw === "string" ? ipRaw.trim() : Array.isArray(ipRaw) ? ipRaw[0] ?? "" : "";

  const store = loadStore();
  store.sessions = store.sessions.filter((s) => now - s.lastSeen <= SESSION_TTL_MS);
  store.sessions.push({ idHash, createdAt: now, lastSeen: now, ua, ip });
  saveStore(store);
  return token;
}

const refreshedCookies = new WeakMap<IncomingMessage, string>();

export function getRefreshedCookie(req: IncomingMessage): string | undefined {
  return refreshedCookies.get(req);
}

export function checkSession(req: IncomingMessage, now = Date.now()): (Session & { refreshCookie?: string }) | null {
  const token = extractSessionToken(req);
  if (!token) return null;
  const idHash = sha256Hex(token);
  const store = loadStore();
  const idx = store.sessions.findIndex((s) => s.idHash === idHash);
  if (idx === -1) return null;
  const sess = store.sessions[idx];
  if (now - sess.lastSeen > SESSION_TTL_MS) {
    store.sessions.splice(idx, 1);
    saveStore(store);
    return null;
  }
  if (now - sess.lastSeen >= SESSION_REFRESH_MS) {
    sess.lastSeen = now;
    saveStore(store);
    const cookie = sessionCookie(token);
    refreshedCookies.set(req, cookie);
    return { ...sess, refreshCookie: cookie };
  }
  return sess;
}

export function revokeSession(idOrPrefix: string): boolean {
  if (typeof idOrPrefix !== "string" || !idOrPrefix) return false;
  const store = loadStore();
  const before = store.sessions.length;
  store.sessions = store.sessions.filter((s) => s.idHash !== idOrPrefix && s.idHash.slice(0, 16) !== idOrPrefix);
  if (store.sessions.length !== before) {
    saveStore(store);
    return true;
  }
  return false;
}

export function revokeCurrentSession(req: IncomingMessage): boolean {
  const token = extractSessionToken(req);
  if (!token) return false;
  return revokeSession(sha256Hex(token));
}

export function listSessions(currentReq: IncomingMessage, now = Date.now()) {
  const token = extractSessionToken(currentReq);
  const currentHash = token ? sha256Hex(token) : null;
  const store = loadStore();
  return store.sessions
    .filter((s) => now - s.lastSeen <= SESSION_TTL_MS)
    .map((s) => ({
      id: s.idHash.slice(0, 16),
      createdAt: s.createdAt,
      lastSeen: s.lastSeen,
      ua: s.ua,
      ip: s.ip,
      current: s.idHash === currentHash,
    }));
}

// --- Public paths & request gate ---

const PUBLIC_EXACT = new Set([
  "/login.html",
  "/js/login.js",
  "/app.css",
  "/sw.js",
  "/manifest.webmanifest",
  "/auth/status",
  "/auth/login/options",
  "/auth/login/verify",
  "/auth/totp/login",
  "/auth/register/options",
  "/auth/register/verify",
]);

export function isPublicPath(pathname: string): boolean {
  if (PUBLIC_EXACT.has(pathname)) return true;
  if (pathname.startsWith("/icons/") || pathname.startsWith("/vendor/")) return true;
  return false;
}

export function gate(req: IncomingMessage, pathname: string): boolean {
  if (isLocal(req)) return true;
  if (checkSession(req)) return true;
  if (isPublicPath(pathname)) return true;
  return false;
}
