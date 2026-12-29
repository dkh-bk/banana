import { test, expect, type APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const WORK = join(homedir(), ".cache", "claude-sdk-app", "e2e-review-ui-work");

test.beforeAll(() => { mkdirSync(WORK, { recursive: true }); });

async function createAgyHost(request: APIRequestContext, text = "host setup prompt"): Promise<string> {
  const r = await request.post("/prompt", {
    data: { backend: "agy", isNew: true, sessionId: randomUUID(), text, cwd: WORK, mode: "default" },
  });
  expect(r.status()).toBe(202);
  const { sessionId } = await r.json();
  for (let i = 0; i < 100; i++) {
    const gr = await request.get(`/sessions/${encodeURIComponent(sessionId)}?cwd=${encodeURIComponent(WORK)}`);
    if (gr.status() === 200) return sessionId as string;
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error(`agy host ${sessionId} did not become readable`);
}

test.describe("review composer (Task 3)", () => {
  test("@ at start lists reviewers then files", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#prompt")).toBeVisible();
    await expect(page.locator("#projBtn")).not.toContainText("…");
    await page.locator("#prompt").pressSequentially("@");
    const rows = page.locator("#atPop .item");
    await expect(rows.nth(0)).toContainText("@agy");
    await expect(rows.nth(1)).toContainText("@go");
    await expect(rows.nth(2)).toContainText("@claude");
    await expect(page.locator("#atPop")).toContainText("Call another agent");

    // @ mid-sentence is a file mention only: no reviewer rows
    await page.locator("#prompt").fill("fix @a");
    await expect(page.locator("#atPop .item.rv")).toHaveCount(0);
  });

  test("picking a reviewer sets reviewer mode", async ({ page }) => {
    await page.goto("/");
    await page.waitForFunction("typeof state !== 'undefined' && state.backends && state.backends.agy");
    await page.locator("#prompt").pressSequentially("@");
    await page.locator("#atPop .item.rv", { hasText: "@agy" }).click();
    await expect(page.locator("#box")).toHaveClass(/to-agy/);
    await expect(page.locator("#rvBar")).toBeVisible();
    await expect(page.locator("#rvChips")).toContainText(/Conversation · \d+ messages/);
    await expect(page.locator("#rvToken")).toContainText("@agy");
    // Backspace on empty text after the token returns to a normal prompt
    await page.locator("#prompt").focus();
    await page.locator("#prompt").press("Backspace");
    await expect(page.locator("#box")).not.toHaveClass(/to-agy/);
    await expect(page.locator("#rvBar")).toBeHidden();
  });

  test("sending a review posts /review", async ({ page, request }) => {
    const host = await createAgyHost(request);
    await page.goto("/");
    await page.waitForFunction("connects > 0 && !syncing");
    await page.evaluate(`state.sessionId = ${JSON.stringify(host)}; state.cwd = ${JSON.stringify(WORK)}; state.backend = "agy"; state.env = "agy"; render();`);
    await page.locator("#prompt").pressSequentially("@");
    await page.locator("#atPop .item.rv", { hasText: "@agy" }).click();
    await expect(page.locator("#box")).toHaveClass(/to-agy/);
    await page.locator("#prompt").fill("Check the plan above");
    const reqP = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/review");
    await page.locator("#prompt").press("Enter");
    const req = await reqP;
    const body = req.postDataJSON();
    expect(body.reviewer).toBe("agy");
    expect(body.host).toBe(host);
    expect(body.conversation).toBe(true);
    expect(body.text).toBe("Check the plan above");
    await expect(page.locator("#prompt")).toHaveValue("");
    await expect(page.locator("#box")).not.toHaveClass(/to-agy/);
    await expect(page.locator("#rvBar")).toBeHidden();
  });
});

async function openHost(page: import("@playwright/test").Page, host: string, opts: { env?: string } = {}) {
  await page.goto(`/?session=${encodeURIComponent(host)}`);
  await page.waitForFunction("connects > 0 && !syncing");
  await page.evaluate(`state.cwd = ${JSON.stringify(WORK)};${opts.env ? ` state.env = ${JSON.stringify(opts.env)}; state.backend = "claude";` : ""} render();`);
}

async function pickReviewer(page: import("@playwright/test").Page, env: string) {
  await page.locator("#prompt").pressSequentially("@");
  await page.locator("#atPop .item.rv", { hasText: "@" + env }).click();
  await expect(page.locator("#box")).toHaveClass(new RegExp("to-" + env));
}

test("the access chip switches to full access, is sent, shown on the card and remembered per agent", async ({ page, request }) => {
  const host = await createAgyHost(request);
  await openHost(page, host);
  await pickReviewer(page, "agy");
  const chip = page.locator("[data-rv-access]");
  await expect(chip).toHaveText("Review only");
  await chip.click();
  await expect(chip).toHaveText("Full access");
  await page.locator("#prompt").fill("slow work");
  const reqP = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/review");
  await page.locator("#prompt").press("Enter");
  expect((await reqP).postDataJSON().access).toBe("full");
  const card = page.locator(".rv").first();
  await expect(card.locator(".ro")).toHaveText("full access");
  // a message to the host while the agent edits is sent, with a warning
  await page.locator("#prompt").fill("hello host");
  await page.locator("#prompt").press("Enter");
  await expect(page.locator(".toast")).toContainText("agy is still working with full access");
  await expect(card.locator(".fold")).toHaveText(/tools? · /, { timeout: 15_000 });
  await card.locator("[data-rv-send]").click();
  await expect(page.locator("#prompt")).toHaveValue(/^agy .*worked in this folder/);
  await page.locator("#prompt").fill("");
  await page.reload();
  await page.waitForFunction("connects > 0 && !syncing");
  await expect(page.locator(".rv .ro").first()).toHaveText("full access");
  await pickReviewer(page, "agy");
  await expect(chip).toHaveText("Full access");
  await page.locator("#prompt").press("Backspace");
  await pickReviewer(page, "claude");
  await expect(chip).toHaveText("Review only");
});

test.describe("review cards (Task 4)", () => {
  test("review card streams and folds", async ({ page, request }) => {
    const host = await createAgyHost(request);
    await openHost(page, host);
    const before = await page.locator("#wrap > .text").count();
    await pickReviewer(page, "agy");
    await page.locator("#prompt").fill("slow review request");
    await page.locator("#prompt").press("Enter");
    const card = page.locator(".rv").first();
    await expect(card).toBeVisible();
    await expect(card).toContainText("notes only");
    await expect(card.locator(".ask")).toContainText("slow review request");
    await expect(card.locator(".tl").first()).toBeVisible();
    await expect(card.locator(".stopb")).toBeVisible();
    await expect(card.locator(".fold")).toHaveText(/\d+ tools? · /, { timeout: 15_000 });
    await expect(card.locator(".text")).toContainText("tick");
    expect(await page.locator("#wrap > .text").count()).toBe(before);
  });

  test("the thread follows a growing review card until the reader scrolls up", async ({ page }) => {
    const sid = "00000000-0000-4000-8000-00000000e2e9";
    await page.route((u) => u.pathname === "/reviews", (r) => r.fulfill({ json: { reviews: [{ id: "rv-follow", reviewer: "agy", ask: "check", startedAt: Date.now() }] } }));
    await page.goto("/");
    await page.waitForFunction("connects > 0 && !syncing");
    const emit = (e: object) => page.evaluate((ev) => (window as any).onEvent({ data: JSON.stringify(ev) }), { review: "rv-follow", host: sid, ...e });
    const gap = () => page.evaluate<number>("log.scrollHeight - log.scrollTop - log.clientHeight");
    await page.evaluate(`state.sessionId = ${JSON.stringify(sid)}; addText("line\\n\\n".repeat(60), true); scroll(true);`);
    await emit({ type: "text", text: "note\n\n".repeat(30) });
    await expect(page.locator(".rv .ask")).toContainText("check");
    await expect.poll(gap).toBeLessThan(5);
    await page.evaluate("log.scrollTop = 0");
    await page.waitForTimeout(100);
    await emit({ type: "text", text: "more\n\n".repeat(30) });
    expect(await page.evaluate("log.scrollTop")).toBe(0);
  });

  test("send to host prefills, never sends", async ({ page, request }) => {
    const host = await createAgyHost(request);
    await openHost(page, host, { env: "claude" });
    const res = await request.post("/review", { data: { host, reviewer: "agy", text: "fast review ask", cwd: WORK } });
    expect(res.status()).toBe(202);
    const card = page.locator(".rv");
    await expect(card).toHaveCount(1);
    await expect(card.locator(".acts")).toBeVisible({ timeout: 15_000 });
    await expect(card.locator("[data-rv-send]")).toContainText("Send to Claude");
    let promptPosts = 0;
    page.on("request", (r) => { if (r.method() === "POST" && new URL(r.url()).pathname === "/prompt") promptPosts++; });
    await card.locator("[data-rv-send]").click();
    await expect(page.locator("#prompt")).toHaveValue(/^Review from agy/);
    expect(await page.locator("#prompt").inputValue()).toContain("> ");
    await page.waitForTimeout(300);
    expect(promptPosts).toBe(0);
  });

  test("ask again and copy", async ({ page, context, request }) => {
    const host = await createAgyHost(request);
    await openHost(page, host, { env: "claude" });
    const res = await request.post("/review", { data: { host, reviewer: "agy", text: "fast review ask", cwd: WORK } });
    expect(res.status()).toBe(202);
    const card = page.locator(".rv");
    await expect(card.locator(".acts")).toBeVisible({ timeout: 15_000 });
    await expect(card.locator("[data-rv-again]")).toHaveText("Reply to agy");
    await card.locator("[data-rv-again]").click();
    await expect(page.locator("#box")).toHaveClass(/to-agy/);
    await expect(page.locator("#prompt")).toHaveValue("");
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await card.locator("[data-rv-copy]").click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("Hello from fake ACP.");
  });

  test("cards survive reload", async ({ page, request }) => {
    const host = await createAgyHost(request);
    await page.goto(`/?session=${encodeURIComponent(host)}`);
    await page.waitForFunction("connects > 0 && !syncing");
    const res = await request.post("/review", { data: { host, reviewer: "agy", text: "reload ask", cwd: WORK } });
    expect(res.status()).toBe(202);
    await expect(page.locator(".rv")).toHaveCount(1);
    await expect(page.locator(".rv .acts")).toBeVisible({ timeout: 15_000 });
    const text = (await page.locator(".rv .text").innerText()).trim();
    expect(text.length).toBeGreaterThan(0);
    await page.reload();
    await page.waitForFunction("connects > 0 && !syncing");
    await expect(page.locator(".rv")).toHaveCount(1);
    await expect(page.locator(".rv .ask")).toContainText("reload ask");
    await expect(page.locator(".rv .text")).toContainText(text.slice(0, 12));
  });

  test("after reload a card sits after the host turn it reviewed, not at the end", async ({ page, request }) => {
    const host = await createAgyHost(request, "first host prompt");
    const res = await request.post("/review", { data: { host, reviewer: "agy", text: "placed ask", cwd: WORK } });
    expect(res.status()).toBe(202);
    const ctx = async () => (await (await request.get(`/review/context?host=${encodeURIComponent(host)}&reviewer=agy&cwd=${encodeURIComponent(WORK)}`)).json());
    await expect.poll(async () => (await (await request.get(`/reviews?host=${encodeURIComponent(host)}`)).json()).reviews[0]?.status, { timeout: 15_000 }).toBe("done");
    expect((await request.post("/prompt", { data: { sessionId: host, text: "second host prompt", cwd: WORK, mode: "default" } })).status()).toBe(202);
    await expect.poll(async () => (await ctx()).newMessages, { timeout: 15_000 }).toBe(2);
    await openHost(page, host);
    await expect(page.locator(".rv")).toHaveCount(1);
    await expect(page.locator(".rv + .user")).toContainText("second host prompt");
    await expect(page.locator(".rv")).toHaveClass(/collapsed/);
  });

  test("a card whose turn is older than the loaded page waits under Load older, then moves into place", async ({ page, request }) => {
    const host = await createAgyHost(request, "first host prompt");
    expect((await request.post("/review", { data: { host, reviewer: "agy", text: "old ask", cwd: WORK } })).status()).toBe(202);
    await expect.poll(async () => (await (await request.get(`/reviews?host=${encodeURIComponent(host)}`)).json()).reviews[0]?.status, { timeout: 15_000 }).toBe("done");
    // a fake turn is 5 events (prompt, thinking, tool, result, reply): 9 more make 50, so the review's spot (5)
    // is outside the 40 loaded and one "Load older" reaches the start
    for (let i = 0; i < 9; i++) {
      expect((await request.post("/prompt", { data: { sessionId: host, text: `later prompt ${i}`, cwd: WORK, mode: "default" } })).status()).toBe(202);
      await expect.poll(async () => (await request.get(`/sessions/${encodeURIComponent(host)}?cwd=${encodeURIComponent(WORK)}`)).status(), { timeout: 15_000 }).toBe(200);
    }
    await openHost(page, host);
    await expect(page.locator(".older-bar + .rv")).toHaveCount(1);
    // A Playwright click scrolls up first, and the app then loads the page by itself and removes the button.
    await page.locator(".older-btn").evaluate((b: HTMLElement) => b.click());
    await expect(page.locator(".rv + .user")).toContainText("later prompt 0");
  });

  test("clicking the card header collapses and expands it", async ({ page, request }) => {
    const host = await createAgyHost(request);
    await openHost(page, host);
    expect((await request.post("/review", { data: { host, reviewer: "agy", text: "collapse ask", cwd: WORK } })).status()).toBe(202);
    const card = page.locator(".rv");
    await expect(card.locator(".acts")).toBeVisible({ timeout: 15_000 });
    await card.locator(".rh").click();
    await expect(card.locator(".rv-text")).toBeHidden();
    await expect(card.locator(".acts")).toBeHidden();
    await expect(card.locator(".rv-one")).toBeVisible();
    await expect(card.locator(".rv-one")).toContainText("Hello from fake ACP");
    await expect(card.locator(".ask")).toContainText("collapse ask");
    await card.locator(".rh").click();
    await expect(card.locator(".rv-text")).toBeVisible();
    await expect(card.locator(".acts")).toBeVisible();
  });

  test("the header arrow shows Open chat on hover and opens that reviewer's chat", async ({ page, request }) => {
    const host = await createAgyHost(request);
    await openHost(page, host);
    expect((await request.post("/review", { data: { host, reviewer: "agy", text: "open chat ask", cwd: WORK } })).status()).toBe(202);
    const card = page.locator(".rv");
    await expect(card.locator(".acts")).toBeVisible({ timeout: 15_000 });
    const open = card.locator(".rv-open");
    await expect(open.locator(".lb")).toBeHidden();
    await open.hover();
    await expect(open.locator(".lb")).toHaveText("Open chat");
    await expect(open.locator(".lb")).toBeVisible();
    await open.click();
    await expect(page.locator("#notes")).toBeVisible();
    await expect(page.locator("#nHead")).toContainText("agy");
    await expect(page.locator("#nBody")).toContainText("open chat ask");
    await expect(card.locator(".rv-text")).toBeVisible();
  });

  test("stop", async ({ page, request }) => {
    const host = await createAgyHost(request);
    await openHost(page, host);
    await pickReviewer(page, "agy");
    await page.locator("#prompt").fill("slow stop review");
    const reqP = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/review/stop");
    await page.locator("#prompt").press("Enter");
    const card = page.locator(".rv").first();
    await expect(card.locator(".stopb")).toBeVisible();
    await card.locator(".stopb").click();
    await reqP;
    await expect(card).toHaveAttribute("data-status", "stopped");
    await expect(card).toContainText("stopped");
  });

  test("ask again shows new messages and resumes the same reviewer", async ({ page, request }) => {
    const host = await createAgyHost(request, "first host prompt");
    await openHost(page, host, { env: "claude" });
    const ctx = async () => (await (await request.get(`/review/context?host=${encodeURIComponent(host)}&reviewer=agy&cwd=${encodeURIComponent(WORK)}`)).json());
    const res = await request.post("/review", { data: { host, reviewer: "agy", text: "fast review ask", cwd: WORK } });
    expect(res.status()).toBe(202);
    const first = await res.json();
    await expect(page.locator(".rv .acts")).toBeVisible({ timeout: 15_000 });
    const covered = (await ctx()).messages;

    const turn = await request.post("/prompt", { data: { sessionId: host, text: "second host prompt", cwd: WORK, mode: "default" } });
    expect(turn.status()).toBe(202);
    await expect.poll(async () => (await ctx()).newMessages, { timeout: 15_000 }).toBe(2);

    await page.locator(".rv [data-rv-again]").click();
    await expect(page.locator("#box")).toHaveClass(/to-agy/);
    await expect(page.locator("#box")).toContainText("+2 new messages");
    const sent = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/review");
    await page.locator("#prompt").fill("check again");
    await page.locator("#prompt").press("Enter");
    const second = await (await (await sent).response())!.json();
    expect(second.sid).toBe(first.sid);
    await expect(page.locator(".rv")).toHaveCount(2);
    await expect(page.locator(".rv").nth(1).locator(".acts")).toBeVisible({ timeout: 15_000 });
    const md = readFileSync(join(WORK, ".agent-tmp", `review-${host.replace(/^[^:]*:/, "").slice(0, 8)}.md`), "utf8");
    expect(md).toContain("second host prompt");
    expect(md).not.toContain("first host prompt");
    expect(md).toContain(`(from message ${covered + 1})`);
  });

  test("two tabs on the same host both show the live card", async ({ page, context, request }) => {
    const host = await createAgyHost(request);
    await page.goto(`/?session=${encodeURIComponent(host)}`);
    await page.waitForFunction("connects > 0 && !syncing");
    const page2 = await context.newPage();
    await page2.goto(`/?session=${encodeURIComponent(host)}`);
    await page2.waitForFunction("connects > 0 && !syncing");
    const res = await request.post("/review", { data: { host, reviewer: "agy", text: "share review", cwd: WORK } });
    expect(res.status()).toBe(202);
    await expect(page.locator(".rv")).toHaveCount(1);
    await expect(page2.locator(".rv")).toHaveCount(1);
  });
});
