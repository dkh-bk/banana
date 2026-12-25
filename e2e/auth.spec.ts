import { test, expect } from "@playwright/test";
import crypto from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import { PORT } from "../lib/http.js";

const TEST_AUTH_FILE = join(tmpdir(), `csw-auth-unit-${process.pid}.json`);
process.env.AUTH_FILE = TEST_AUTH_FILE;
process.env.AUTH_RP_ID = "example.test";
process.env.AUTH_ORIGIN = "https://example.test";

import {
  _resetForTests,
  b64url,
  base32Decode,
  base32Encode,
  checkRegistrationCode,
  checkSession,
  confirmTotp,
  createSession,
  ensureBootstrapCode,
  fail,
  gate,
  limited,
  listSessions,
  loadStore,
  loginOptions,
  newRegistrationCode,
  registrationOptions,
  revokeSession,
  saveStore,
  setupTotp,
  sha256,
  totpCode,
  verifyLogin,
  verifyRegistration,
  verifyTotp,
} from "../lib/auth.js";

function cleanTestAuthFile() {
  try {
    rmSync(TEST_AUTH_FILE, { force: true });
  } catch {}
}

test.beforeEach(() => {
  process.env.AUTH_FILE = TEST_AUTH_FILE;
  process.env.AUTH_RP_ID = "example.test";
  process.env.AUTH_ORIGIN = "https://example.test";
  cleanTestAuthFile();
  _resetForTests();
});

test.afterAll(() => {
  cleanTestAuthFile();
});

function buildAuthData(rpId: string, flags = 0x05, signCount = 1): Buffer {
  const rpHash = sha256(rpId);
  const tail = Buffer.alloc(5);
  tail[0] = flags;
  tail.writeUInt32BE(signCount, 1);
  return Buffer.concat([rpHash, tail]);
}

function buildClientData(type: "webauthn.create" | "webauthn.get", challenge: string, origin = "https://example.test"): string {
  return b64url.encode(Buffer.from(JSON.stringify({ type, challenge, origin })));
}

function fakeReq(headers: Record<string, string> = {}): IncomingMessage {
  return { headers } as unknown as IncomingMessage;
}

test.describe("TOTP (RFC 6238)", () => {
  test("base32 encode/decode roundtrip and RFC 6238 SHA1 vector at T=59 -> 287082", () => {
    const asciiSecret = Buffer.from("12345678901234567890", "ascii");
    const secretB32 = base32Encode(asciiSecret);
    expect(base32Decode(secretB32).equals(asciiSecret)).toBe(true);
    const step = Math.floor(59 / 30); // counter = 1
    expect(totpCode(secretB32, step)).toBe("287082");
  });

  test("verifyTotp accepts ±1 step and rejects replay of the same step", () => {
    const { secret } = setupTotp();
    const t0 = 1_700_000_000_000;
    const step0 = Math.floor(t0 / 1000 / 30);
    // Confirm setup with -1 step
    expect(confirmTotp(totpCode(secret, step0 - 1), t0)).toBe(true);
    // Replay of step0 - 1 rejected
    expect(verifyTotp(totpCode(secret, step0 - 1), t0)).toBe(false);
    // Current step0 accepted
    expect(verifyTotp(totpCode(secret, step0), t0)).toBe(true);
    // Replay of step0 rejected
    expect(verifyTotp(totpCode(secret, step0), t0)).toBe(false);
    // +1 step accepted
    expect(verifyTotp(totpCode(secret, step0 + 1), t0)).toBe(true);
  });
});

test.describe("WebAuthn Passkeys (P-256 and Ed25519)", () => {
  test("full passkey register + login with P-256 (ES256)", () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const spki = publicKey.export({ format: "der", type: "spki" });
    const credId = b64url.encode(crypto.randomBytes(16));

    const regOpts = registrationOptions(true);
    const regClientData = buildClientData("webauthn.create", regOpts.challenge);
    const regAuthData = buildAuthData("example.test", 0x05, 1);

    const stored = verifyRegistration({
      id: credId,
      name: "Test P-256",
      clientDataJSON: regClientData,
      authenticatorData: b64url.encode(regAuthData),
      publicKey: b64url.encode(spki),
      publicKeyAlgorithm: -7,
    });
    expect(stored.id).toBe(credId);
    expect(stored.signCount).toBe(1);

    // Duplicate credential id rejected
    const regOpts2 = registrationOptions(true);
    expect(() =>
      verifyRegistration({
        id: credId,
        clientDataJSON: buildClientData("webauthn.create", regOpts2.challenge),
        authenticatorData: b64url.encode(regAuthData),
        publicKey: b64url.encode(spki),
        publicKeyAlgorithm: -7,
      })
    ).toThrow(/Duplicate/);

    // Login with P-256
    const logOpts = loginOptions();
    const logClientData = buildClientData("webauthn.get", logOpts.challenge);
    const logAuthData = buildAuthData("example.test", 0x05, 2);
    const signedData = Buffer.concat([logAuthData, sha256(b64url.decode(logClientData))]);
    const sig = crypto.sign("sha256", signedData, { key: privateKey, dsaEncoding: "der" });

    const loggedIn = verifyLogin({
      id: credId,
      clientDataJSON: logClientData,
      authenticatorData: b64url.encode(logAuthData),
      signature: b64url.encode(sig),
    });
    expect(loggedIn.signCount).toBe(2);
  });

  test("Ed25519 (-8) registration and login", () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const spki = publicKey.export({ format: "der", type: "spki" });
    const credId = b64url.encode(crypto.randomBytes(16));

    const regOpts = registrationOptions(true);
    verifyRegistration({
      id: credId,
      name: "Ed25519 Key",
      clientDataJSON: buildClientData("webauthn.create", regOpts.challenge),
      authenticatorData: b64url.encode(buildAuthData("example.test", 0x05, 0)),
      publicKey: b64url.encode(spki),
      publicKeyAlgorithm: -8,
    });

    const logOpts = loginOptions();
    const logClientData = buildClientData("webauthn.get", logOpts.challenge);
    const logAuthData = buildAuthData("example.test", 0x05, 0);
    const signedData = Buffer.concat([logAuthData, sha256(b64url.decode(logClientData))]);
    const sig = crypto.sign(null, signedData, privateKey);

    const res = verifyLogin({
      id: credId,
      clientDataJSON: logClientData,
      authenticatorData: b64url.encode(logAuthData),
      signature: b64url.encode(sig),
    });
    expect(res.id).toBe(credId);
  });

  test("rejects wrong origin, wrong rpId, missing UV, reused challenge, and signCount regression", () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const spki = publicKey.export({ format: "der", type: "spki" });
    const credId = b64url.encode(crypto.randomBytes(16));

    const regOpts = registrationOptions(true);
    verifyRegistration({
      id: credId,
      clientDataJSON: buildClientData("webauthn.create", regOpts.challenge),
      authenticatorData: b64url.encode(buildAuthData("example.test", 0x05, 5)),
      publicKey: b64url.encode(spki),
      publicKeyAlgorithm: -7,
    });

    const signAssertion = (clientDataB64: string, authData: Buffer) => {
      const data = Buffer.concat([authData, sha256(b64url.decode(clientDataB64))]);
      return b64url.encode(crypto.sign("sha256", data, { key: privateKey, dsaEncoding: "der" }));
    };

    // 1. Reused challenge
    const ch1 = loginOptions().challenge;
    const cd1 = buildClientData("webauthn.get", ch1);
    const ad1 = buildAuthData("example.test", 0x05, 6);
    verifyLogin({ id: credId, clientDataJSON: cd1, authenticatorData: b64url.encode(ad1), signature: signAssertion(cd1, ad1) });
    expect(() =>
      verifyLogin({ id: credId, clientDataJSON: cd1, authenticatorData: b64url.encode(ad1), signature: signAssertion(cd1, ad1) })
    ).toThrow(/challenge/);

    // 2. Wrong origin
    const ch2 = loginOptions().challenge;
    const cdWrongOrigin = buildClientData("webauthn.get", ch2, "https://evil.test");
    const ad2 = buildAuthData("example.test", 0x05, 7);
    expect(() =>
      verifyLogin({
        id: credId,
        clientDataJSON: cdWrongOrigin,
        authenticatorData: b64url.encode(ad2),
        signature: signAssertion(cdWrongOrigin, ad2),
      })
    ).toThrow(/Origin/);

    // 3. Wrong rpId
    const ch3 = loginOptions().challenge;
    const cd3 = buildClientData("webauthn.get", ch3);
    const adWrongRp = buildAuthData("other.test", 0x05, 7);
    expect(() =>
      verifyLogin({
        id: credId,
        clientDataJSON: cd3,
        authenticatorData: b64url.encode(adWrongRp),
        signature: signAssertion(cd3, adWrongRp),
      })
    ).toThrow(/rpIdHash/);

    // 4. Missing UV (only UP = 0x01)
    const ch4 = loginOptions().challenge;
    const cd4 = buildClientData("webauthn.get", ch4);
    const adNoUv = buildAuthData("example.test", 0x01, 7);
    expect(() =>
      verifyLogin({
        id: credId,
        clientDataJSON: cd4,
        authenticatorData: b64url.encode(adNoUv),
        signature: signAssertion(cd4, adNoUv),
      })
    ).toThrow(/UV/);

    // 5. signCount regression (stored is 6, send 6)
    const ch5 = loginOptions().challenge;
    const cd5 = buildClientData("webauthn.get", ch5);
    const adRegress = buildAuthData("example.test", 0x05, 6);
    expect(() =>
      verifyLogin({
        id: credId,
        clientDataJSON: cd5,
        authenticatorData: b64url.encode(adRegress),
        signature: signAssertion(cd5, adRegress),
      })
    ).toThrow(/signCount/);
  });
});

test.describe("Rate-limiting, Sessions, Registration Codes, and Gate", () => {
  test("rate-limit trips after 5 failures and clears after 15 min window", () => {
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 4; i++) {
      fail(t0 + i * 1000);
      expect(limited(t0 + i * 1000)).toBe(false);
    }
    fail(t0 + 5000);
    expect(limited(t0 + 5000)).toBe(true);
    // After 15 minutes + 1s from first fail, 1 slot frees up
    expect(limited(t0 + 15 * 60 * 1000 + 1)).toBe(false);
  });

  test("session create, check, refresh cookie after 10m, list, revoke, and 7-day expiry", () => {
    const t0 = 1_700_000_000_000;
    const reqCreate = fakeReq({ "user-agent": "TestBrowser/1.0", "cf-connecting-ip": "203.0.113.5" });
    const token = createSession(reqCreate, t0);

    const reqWithCookie = () => fakeReq({ cookie: `csw_session=${token}` });

    // Immediate check: valid, no refresh cookie yet
    const s1 = checkSession(reqWithCookie(), t0 + 60_000);
    expect(s1).not.toBeNull();
    expect(s1?.refreshCookie).toBeUndefined();

    // After 10m: refreshes lastSeen and returns refreshCookie
    const t10m = t0 + 10 * 60 * 1000;
    const s2 = checkSession(reqWithCookie(), t10m);
    expect(s2?.refreshCookie).toContain(`csw_session=${token}`);

    // List sessions shows current: true and 16-hex id
    const list = listSessions(reqWithCookie(), t10m);
    expect(list).toHaveLength(1);
    expect(list[0].current).toBe(true);
    expect(list[0].id).toMatch(/^[0-9a-f]{16}$/);
    expect(list[0].ip).toBe("203.0.113.5");

    // Expiry after 7 days past lastSeen
    const tExpired = t10m + 7 * 24 * 60 * 60 * 1000 + 1;
    expect(checkSession(reqWithCookie(), tExpired)).toBeNull();

    // Create another session and revoke by 16-char id prefix
    const token2 = createSession(reqCreate, t0);
    const req2 = fakeReq({ cookie: `csw_session=${token2}` });
    const id2 = listSessions(req2, t0)[0].id;
    expect(revokeSession(id2)).toBe(true);
    expect(checkSession(req2, t0)).toBeNull();
  });

  test("registration code single-use, expiry, and ensureBootstrapCode", () => {
    const t0 = 1_700_000_000_000;
    const code = ensureBootstrapCode(t0);
    expect(typeof code).toBe("string");
    expect(code!.length).toBeGreaterThanOrEqual(8);

    // Calling ensureBootstrapCode again while valid code exists returns null
    expect(ensureBootstrapCode(t0 + 1000)).toBeNull();

    // Wrong code fails without consuming
    expect(checkRegistrationCode("wrong-code", t0 + 1000)).toBe(false);

    // Correct code succeeds once, then is consumed
    expect(checkRegistrationCode(code, t0 + 1000)).toBe(true);
    expect(checkRegistrationCode(code, t0 + 1000)).toBe(false);

    // Expiry after 15 minutes
    const code2 = newRegistrationCode(t0);
    expect(checkRegistrationCode(code2, t0 + 15 * 60 * 1000 + 1)).toBe(false);

    // File mtime reload check: external edit on disk is picked up
    const store = loadStore();
    store.totp = { secret: "JBSWY3DPEHPK3PXP" };
    saveStore(store);
    expect(loadStore().totp?.secret).toBe("JBSWY3DPEHPK3PXP");
  });

  test("gate() allows local, blocks remote without session except public paths, allows remote with session", () => {
    const localReq = fakeReq({ host: `localhost:${PORT}` });
    expect(gate(localReq, "/sessions")).toBe(true);
    expect(gate(localReq, "/")).toBe(true);

    const remoteUnauthed = fakeReq({ host: "app.example.com", "cf-connecting-ip": "1.2.3.4" });
    expect(gate(remoteUnauthed, "/")).toBe(false);
    expect(gate(remoteUnauthed, "/sessions")).toBe(false);
    expect(gate(remoteUnauthed, "/login.html")).toBe(true);
    expect(gate(remoteUnauthed, "/js/login.js")).toBe(true);
    expect(gate(remoteUnauthed, "/app.css")).toBe(true);
    expect(gate(remoteUnauthed, "/icons/icon-192.png")).toBe(true);
    expect(gate(remoteUnauthed, "/vendor/xterm.js")).toBe(true);
    expect(gate(remoteUnauthed, "/auth/status")).toBe(true);
    expect(gate(remoteUnauthed, "/auth/login/options")).toBe(true);
    expect(gate(remoteUnauthed, "/auth/totp/setup")).toBe(false);

    const token = createSession(remoteUnauthed);
    const remoteAuthed = fakeReq({
      host: "app.example.com",
      "cf-connecting-ip": "1.2.3.4",
      cookie: `csw_session=${token}`,
    });
    expect(gate(remoteAuthed, "/")).toBe(true);
    expect(gate(remoteAuthed, "/sessions")).toBe(true);
    expect(gate(remoteAuthed, "/auth/totp/setup")).toBe(true);
  });
});
