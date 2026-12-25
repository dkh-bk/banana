import { test, expect } from "@playwright/test";
import { generateKeyPairSync, sign } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { IncomingMessage } from "node:http";
import { isLocal, verifyAccess, _resetCacheForTests } from "../lib/cfaccess.js";
import { PORT } from "../lib/http.js";

let server: Server;
let certsUrl: string;

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicJwk = {
  ...publicKey.export({ format: "jwk" }),
  kid: "k1",
  alg: "RS256",
};

test.beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ keys: [publicJwk] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  certsUrl = `http://127.0.0.1:${port}/cdn-cgi/access/certs`;

  process.env.CF_ACCESS_TEAM = "t";
  process.env.CF_ACCESS_AUD = "aud1";
  process.env.ALLOWED_EMAILS = "a@x.com, B@y.com";
  process.env.CF_ACCESS_CERTS_URL = certsUrl;
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test.beforeEach(() => {
  _resetCacheForTests();
  process.env.CF_ACCESS_TEAM = "t";
  process.env.CF_ACCESS_AUD = "aud1";
  process.env.ALLOWED_EMAILS = "a@x.com, B@y.com";
  process.env.CF_ACCESS_CERTS_URL = certsUrl;
});

function makeToken(
  payloadOverrides: Record<string, unknown> = {},
  headerOverrides: Record<string, unknown> = {},
  key = privateKey
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = {
    alg: "RS256",
    kid: "k1",
    ...headerOverrides,
  };
  const payload = {
    aud: "aud1",
    iss: "https://t.cloudflareaccess.com",
    exp: now + 3600,
    email: "a@x.com",
    ...payloadOverrides,
  };

  const h = Buffer.from(JSON.stringify(header)).toString("base64url");
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = sign("RSA-SHA256", Buffer.from(`${h}.${p}`), key).toString("base64url");
  return `${h}.${p}.${sig}`;
}

function fakeReq(token?: string, extraHeaders: Record<string, string> = {}): IncomingMessage {
  const headers: Record<string, string> = { ...extraHeaders };
  if (token !== undefined) {
    headers["cf-access-jwt-assertion"] = token;
  }
  return { headers } as unknown as IncomingMessage;
}

test.describe("Cloudflare Access Verification", () => {
  test("valid token returns lowercase email a@x.com", async () => {
    const token = makeToken();
    const result = await verifyAccess(fakeReq(token));
    expect(result).toBe("a@x.com");
  });

  test("uppercase email B@Y.COM returns b@y.com", async () => {
    const token = makeToken({ email: "B@Y.COM" });
    const result = await verifyAccess(fakeReq(token));
    expect(result).toBe("b@y.com");
  });

  test("wrong aud returns null", async () => {
    const token = makeToken({ aud: "aud-wrong" });
    const result = await verifyAccess(fakeReq(token));
    expect(result).toBeNull();
  });

  test("wrong iss returns null", async () => {
    const token = makeToken({ iss: "https://wrong.cloudflareaccess.com" });
    const result = await verifyAccess(fakeReq(token));
    expect(result).toBeNull();
  });

  test("expired token returns null", async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = makeToken({ exp: now - 60 });
    const result = await verifyAccess(fakeReq(token));
    expect(result).toBeNull();
  });

  test("email not listed returns null", async () => {
    const token = makeToken({ email: "c@z.com" });
    const result = await verifyAccess(fakeReq(token));
    expect(result).toBeNull();
  });

  test("bad signature signed by another key returns null", async () => {
    const otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const token = makeToken({}, {}, otherKey.privateKey);
    const result = await verifyAccess(fakeReq(token));
    expect(result).toBeNull();
  });

  test("alg none returns null", async () => {
    const h = Buffer.from(JSON.stringify({ alg: "none", kid: "k1" })).toString("base64url");
    const p = Buffer.from(
      JSON.stringify({
        aud: "aud1",
        iss: "https://t.cloudflareaccess.com",
        exp: Math.floor(Date.now() / 1000) + 3600,
        email: "a@x.com",
      })
    ).toString("base64url");
    const token = `${h}.${p}.`;
    const result = await verifyAccess(fakeReq(token));
    expect(result).toBeNull();
  });

  test("alg HS256 returns null", async () => {
    const token = makeToken({}, { alg: "HS256" });
    const result = await verifyAccess(fakeReq(token));
    expect(result).toBeNull();
  });

  test("unknown kid returns null", async () => {
    const token = makeToken({}, { kid: "unknown-k" });
    const result = await verifyAccess(fakeReq(token));
    expect(result).toBeNull();
  });

  test("missing header returns null", async () => {
    const result = await verifyAccess(fakeReq());
    expect(result).toBeNull();
  });

  test("missing env CF_ACCESS_TEAM returns null", async () => {
    delete process.env.CF_ACCESS_TEAM;
    const token = makeToken();
    const result = await verifyAccess(fakeReq(token));
    expect(result).toBeNull();
  });

  test("missing env CF_ACCESS_AUD returns null", async () => {
    delete process.env.CF_ACCESS_AUD;
    const token = makeToken();
    const result = await verifyAccess(fakeReq(token));
    expect(result).toBeNull();
  });

  test("missing env ALLOWED_EMAILS returns null", async () => {
    delete process.env.ALLOWED_EMAILS;
    const token = makeToken();
    const result = await verifyAccess(fakeReq(token));
    expect(result).toBeNull();
  });
});

test.describe("isLocal", () => {
  test("localhost host returns true", () => {
    expect(isLocal(fakeReq(undefined, { host: `localhost:${PORT}` }))).toBe(true);
    expect(isLocal(fakeReq(undefined, { host: `127.0.0.1:${PORT}` }))).toBe(true);
  });

  test("localhost host + cf-connecting-ip returns false", () => {
    expect(
      isLocal(fakeReq(undefined, { host: `localhost:${PORT}`, "cf-connecting-ip": "1.2.3.4" }))
    ).toBe(false);
  });

  test("app.example.com returns false", () => {
    expect(isLocal(fakeReq(undefined, { host: "app.example.com" }))).toBe(false);
  });
});
