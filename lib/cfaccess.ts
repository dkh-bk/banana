import type { IncomingMessage } from "node:http";
import crypto from "node:crypto";
import { PORT } from "./http.js";

type JwksCacheEntry = {
  keys: Map<string, any>;
  fetchedAt: number;
  lastRefetchAt: number;
};

const jwksCache = new Map<string, JwksCacheEntry>();
let warnedMissingConfig = false;

export function _resetCacheForTests(): void {
  jwksCache.clear();
  warnedMissingConfig = false;
}

export function isLocal(req: IncomingMessage): boolean {
  const host = req.headers?.host;
  if (host !== `127.0.0.1:${PORT}` && host !== `localhost:${PORT}`) {
    return false;
  }
  const h = req.headers ?? {};
  for (const k of Object.keys(h)) {
    const lk = k.toLowerCase();
    if (lk === "cf-connecting-ip" || lk === "cf-ray" || lk === "cf-access-jwt-assertion") {
      if (h[k] !== undefined) return false;
    }
  }
  return true;
}

async function fetchJwks(certsUrl: string): Promise<Map<string, any>> {
  const res = await fetch(certsUrl, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { keys?: any[] };
  const map = new Map<string, any>();
  if (Array.isArray(data.keys)) {
    for (const key of data.keys) {
      if (key && typeof key.kid === "string") {
        map.set(key.kid, key);
      }
    }
  }
  return map;
}

async function getJwk(certsUrl: string, kid: string): Promise<any | null> {
  const now = Date.now();
  let entry = jwksCache.get(certsUrl);

  const isExpired = !entry || now - entry.fetchedAt > 3600_000;
  if (isExpired) {
    const canFetch = !entry || now - entry.lastRefetchAt > 60_000;
    if (canFetch) {
      if (entry) entry.lastRefetchAt = now;
      try {
        const keys = await fetchJwks(certsUrl);
        entry = { keys, fetchedAt: now, lastRefetchAt: now };
        jwksCache.set(certsUrl, entry);
      } catch {
        if (!entry) return null;
      }
    }
  }

  if (entry && !entry.keys.has(kid)) {
    const canRefetch = now - entry.lastRefetchAt > 60_000;
    if (canRefetch) {
      entry.lastRefetchAt = now;
      try {
        const keys = await fetchJwks(certsUrl);
        entry.keys = keys;
        entry.fetchedAt = now;
      } catch {
        // Keep old cache
      }
    }
  }

  return entry?.keys.get(kid) ?? null;
}

export async function verifyAccess(req: IncomingMessage): Promise<string | null> {
  try {
    const team = process.env.CF_ACCESS_TEAM?.trim();
    const aud = process.env.CF_ACCESS_AUD?.trim();
    const allowedEmailsRaw = process.env.ALLOWED_EMAILS;

    const allowedEmails = allowedEmailsRaw
      ? allowedEmailsRaw
          .split(",")
          .map((e) => e.trim().toLowerCase())
          .filter(Boolean)
      : [];

    if (!team || !aud || !allowedEmailsRaw || allowedEmails.length === 0) {
      if (!warnedMissingConfig) {
        console.warn("Cloudflare Access configuration missing (CF_ACCESS_TEAM, CF_ACCESS_AUD, or ALLOWED_EMAILS)");
        warnedMissingConfig = true;
      }
      return null;
    }

    let rawToken = req.headers?.["cf-access-jwt-assertion"];
    if (rawToken === undefined && req.headers) {
      for (const k of Object.keys(req.headers)) {
        if (k.toLowerCase() === "cf-access-jwt-assertion") {
          rawToken = req.headers[k];
          break;
        }
      }
    }

    const token =
      typeof rawToken === "string"
        ? rawToken.trim()
        : Array.isArray(rawToken)
          ? rawToken[0]?.trim()
          : null;
    if (!token) return null;

    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [hB64, pB64, sigB64] = parts;
    if (!hB64 || !pB64 || !sigB64) return null;

    const header = JSON.parse(Buffer.from(hB64, "base64url").toString("utf8"));
    if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid.trim()) {
      return null;
    }

    const payload = JSON.parse(Buffer.from(pB64, "base64url").toString("utf8"));

    const audMatch = Array.isArray(payload.aud)
      ? payload.aud.includes(aud)
      : payload.aud === aud;
    if (!audMatch) return null;

    if (payload.iss !== `https://${team}.cloudflareaccess.com`) return null;

    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== "number" || payload.exp <= now - 30) return null;

    if (payload.nbf !== undefined && (typeof payload.nbf !== "number" || payload.nbf > now + 30)) {
      return null;
    }

    if (typeof payload.email !== "string") return null;
    const email = payload.email.trim().toLowerCase();
    if (!allowedEmails.includes(email)) return null;

    const certsUrl =
      process.env.CF_ACCESS_CERTS_URL?.trim() ||
      `https://${team}.cloudflareaccess.com/cdn-cgi/access/certs`;

    const jwk = await getJwk(certsUrl, header.kid);
    if (!jwk) return null;

    const key = crypto.createPublicKey({ key: jwk, format: "jwk" });
    const sig = Buffer.from(sigB64, "base64url");
    const valid = crypto.verify(
      "RSA-SHA256",
      Buffer.from(`${hB64}.${pB64}`),
      key,
      sig
    );
    if (!valid) return null;

    return email;
  } catch {
    return null;
  }
}
