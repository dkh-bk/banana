import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A server of its own, reached as a remote client: the Access header makes isLocal() false, so the login gate applies.
const PORT = 3198, BASE = `http://localhost:${PORT}`, TOKEN = "e2e-login-token";
const SID = "00000000-0000-4000-8000-000000000001";
const dir = mkdtempSync(join(tmpdir(), "csw-login-e2e-"));
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
let certs: Server, app: ChildProcess, jwt: string;

test.use({ baseURL: BASE });

test.beforeAll(async () => {
  certs = createServer((_req, res) => res.end(JSON.stringify({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1" }] })));
  await new Promise<void>((r) => certs.listen(0, "127.0.0.1", r));
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = `${b64({ alg: "RS256", kid: "k1" })}.${b64({ aud: "aud1", iss: "https://t.cloudflareaccess.com", exp: Math.floor(Date.now() / 1000) + 3600, email: "a@x.com" })}`;
  jwt = `${head}.${sign("RSA-SHA256", Buffer.from(head), privateKey).toString("base64url")}`;
  const now = Date.now();
  writeFileSync(join(dir, "auth.json"), JSON.stringify({
    passkeys: [], sessions: [{ idHash: createHash("sha256").update(TOKEN).digest("hex"), createdAt: now, lastSeen: now, ua: "", ip: "" }],
  }));
  app = spawn(process.execPath, ["--import", "tsx", "server.ts"], { stdio: "ignore", env: {
    ...process.env, PORT: String(PORT), HOT_RELOAD: "off", ACP_FAKE: "1",
    AUTH_FILE: join(dir, "auth.json"), ACP_CACHE_FILE: join(dir, "acp.json"), PLUGINS_FILE: join(dir, "plugins.json"),
    FAVORITES_FILE: join(dir, "favorites.json"), QUICK_CHAT_KEPT_FILE: join(dir, "kept.json"),
    CF_ACCESS_TEAM: "t", CF_ACCESS_AUD: "aud1", ALLOWED_EMAILS: "a@x.com",
    CF_ACCESS_CERTS_URL: `http://127.0.0.1:${(certs.address() as AddressInfo).port}/`,
  } });
  await expect.poll(() => fetch(`${BASE}/login.html`).then((r) => r.status, () => 0)).toBe(200);
});
test.afterAll(async () => {
  app?.kill();
  await new Promise((r) => certs.close(r));
  rmSync(dir, { recursive: true, force: true });
});
test.beforeEach(({ context }) => context.setExtraHTTPHeaders({ "cf-access-jwt-assertion": jwt }));

const isDeepLink = (u: string) => u === `${BASE}/?session=${SID}`;
const logIn = (context: import("@playwright/test").BrowserContext) =>
  context.addCookies([{ name: "csw_session", value: TOKEN, url: BASE, httpOnly: true, sameSite: "Strict" }]);

test("a session link survives the login page", async ({ page, context }) => {
  await page.goto(`/?session=${SID}`);
  await expect(page).toHaveURL(`${BASE}/login.html?session=${SID}`);
  await logIn(context); // signed in already, but the first navigation came without the cookie
  await Promise.all([page.waitForRequest((r) => isDeepLink(r.url()), { timeout: 5000 }), page.reload()]);
});

test("a session link survives a TOTP sign-in", async ({ page, context }) => {
  await page.route("**/auth/totp/login", async (route) => { await logIn(context); await route.fulfill({ json: { ok: true } }); });
  await page.goto(`/login.html?session=${SID}`);
  await page.waitForLoadState("networkidle");
  const back = page.waitForRequest((r) => isDeepLink(r.url()), { timeout: 5000 });
  await page.evaluate(() => {
    (document.getElementById("totpCode") as HTMLInputElement).value = "123456";
    document.getElementById("totpForm")!.dispatchEvent(new Event("submit", { cancelable: true }));
  });
  await back;
});

test("a login that expires while the page loads keeps the session link", async ({ page, context }) => {
  await logIn(context);
  await page.route(/\/sessions(\?.*)?$/, (route) => route.fulfill({ status: 401, json: { error: "Login required" } }));
  await page.route("**/auth/status", (route) => route.fulfill({ json: { authed: false } }));
  await page.goto(`/?session=${SID}`);
  await expect(page).toHaveURL(`${BASE}/login.html?session=${SID}`, { timeout: 5000 });
});

test("only the session comes back from the login page", async ({ page, context }) => {
  await logIn(context);
  const home = page.waitForRequest((r) => new URL(r.url()).pathname === "/", { timeout: 5000 });
  await page.goto("/login.html?next=https://evil.example&x=1").catch(() => {}); // the redirect may interrupt the load
  expect((await home).url()).toBe(`${BASE}/`);
});
