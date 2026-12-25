import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

const WORK_DIR = join(homedir(), ".cache", "claude-sdk-app", "e2e-acp-work");
test.beforeAll(() => { mkdirSync(WORK_DIR, { recursive: true }); });

const frames = (page: Page, ms: number) => page.waitForTimeout(ms);
// Boot ends by opening an empty session, which clears whatever a test already put in the log.
async function openApp(page: Page) {
  await page.goto("/");
  await expect(page.locator("#projects .proj").first()).toBeVisible();
  await frames(page, 1000);
}

test("a request with an unparsable URL gets 400 and the server stays up", async ({ request, baseURL }) => {
  const port = new URL(baseURL!).port;
  const status = await new Promise<number | string>((done) => {
    // node:http sends the path as is; fetch and Playwright would normalize it
    httpRequest({ host: "localhost", port, path: "//" }, (r) => { r.resume(); done(r.statusCode ?? 0); })
      .on("error", (e) => done(e.message)).end();
  });
  expect(status).toBe(400);
  expect((await request.get("/version")).status()).toBe(200);
});

test("streaming follows the bottom, but not once the reader scrolled up", async ({ page }) => {
  await openApp(page);
  const gap = () => page.locator("#log").evaluate((l) => Math.round(l.scrollHeight - l.scrollTop - l.clientHeight));
  await page.evaluate(() => (window as any).addText("line\n\n".repeat(200)));
  await expect.poll(gap).toBeLessThan(5);
  await page.evaluate(() => (window as any).addText("tail\n\n".repeat(20)));
  await frames(page, 300);
  expect(await gap()).toBeLessThan(5);

  await page.locator("#log").hover();
  await page.mouse.wheel(0, -1500);
  await frames(page, 300);
  const top = await page.locator("#log").evaluate((l) => l.scrollTop);
  await page.evaluate(() => (window as any).addText("more\n\n".repeat(20)));
  await frames(page, 400);
  expect(Math.abs((await page.locator("#log").evaluate((l) => l.scrollTop)) - top)).toBeLessThan(5);

  await page.mouse.wheel(0, 100_000);
  await frames(page, 300);
  await page.evaluate(() => (window as any).addText("end\n\n".repeat(20)));
  await frames(page, 400);
  expect(await gap()).toBeLessThan(5);
});

test("a long streamed reply leaves the page most of its time", async ({ page }) => {
  await openApp(page);
  const r = await page.evaluate(async () => {
    const w = window as any;
    const unit = "## Title\n\nSome **bold** `code`\n\n- one\n- two\n\n```ts\nconst a: number = 1;\nfunction foo(x: string) { return x + a; }\n```\n\n";
    w.addText(unit.repeat(Math.ceil((80 * 1024) / unit.length)));
    await new Promise((f) => setTimeout(f, 1500));
    let blocked = 0, last = performance.now();
    const t0 = last;
    while (last - t0 < 3000) {
      w.addText("word ");
      await new Promise((f) => setTimeout(f, 10));
      const now = performance.now();
      blocked += Math.max(0, now - last - 25); // the 10 ms wait, plus slack
      last = now;
    }
    const share = blocked / (last - t0);
    w.addText("THE_END");
    await new Promise((f) => setTimeout(f, 2500));
    return { share, end: document.querySelector("#wrap")!.textContent!.includes("THE_END") };
  });
  expect(r.end).toBe(true);
  expect(r.share).toBeLessThan(0.6); // 0.8 when every frame renders the whole reply
});

test("session list reloads asked for at the same time share requests", async ({ page }) => {
  await openApp(page);
  let n = 0;
  page.on("request", (r) => { if (new URL(r.url()).pathname === "/sessions") n++; });
  await page.evaluate(() => Promise.all(Array.from({ length: 6 }, () => (window as any).loadSessions())));
  expect(n).toBeGreaterThan(0);
  expect(n).toBeLessThanOrEqual(2); // one in flight, one more for changes made since it started
});

test("plan usage is cached between page loads", async ({ request }) => {
  const first = await (await request.get("/usage")).json();
  const t = Date.now();
  const second = await (await request.get("/usage")).json();
  expect(Date.now() - t).toBeLessThan(100); // a new CLI takes 300 ms or more
  expect(second).toEqual(first);
});

test("stop ends an agent turn even when the agent ignores the cancel", async ({ request }) => {
  const r = await request.post("/prompt", { data: { backend: "agy", isNew: true, sessionId: randomUUID(), text: "ignorecancel", cwd: WORK_DIR } });
  const { sessionId: sid } = await r.json();
  await request.post("/interrupt", { data: { sid } });
  // running: false once the server has dropped the turn
  await expect.poll(async () => (await (await request.post("/interrupt", { data: { sid } })).json()).running, { timeout: 12_000 }).toBe(false);
});
