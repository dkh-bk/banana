// Meeting room view for reviewers (docs/plan-meeting-room.md). Offline: fake agy hosts and reviewers.
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const WORK = join(homedir(), ".cache", "claude-sdk-app", "e2e-meeting-room-work");
test.beforeAll(() => { mkdirSync(WORK, { recursive: true }); });

async function createAgyHost(request: APIRequestContext, text = "host setup prompt"): Promise<string> {
  const r = await request.post("/prompt", { data: { backend: "agy", isNew: true, sessionId: randomUUID(), text, cwd: WORK, mode: "default" } });
  expect(r.status()).toBe(202);
  const { sessionId } = await r.json();
  for (let i = 0; i < 100; i++) {
    if ((await request.get(`/sessions/${encodeURIComponent(sessionId)}?cwd=${encodeURIComponent(WORK)}`)).status() === 200) return sessionId as string;
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error(`agy host ${sessionId} did not become readable`);
}

async function openHost(page: Page, host: string) {
  await page.goto(`/?session=${encodeURIComponent(host)}`);
  await page.waitForFunction("connects > 0 && !syncing");
  await page.evaluate(`state.cwd = ${JSON.stringify(WORK)}; render();`);
}

async function review(request: APIRequestContext, host: string, text: string) {
  const res = await request.post("/review", { data: { host, reviewer: "agy", text, cwd: WORK } });
  expect(res.status()).toBe(202);
  const out = await res.json();
  await expect.poll(async () => (await (await request.get(`/reviews?host=${encodeURIComponent(host)}`)).json()).reviews.find((r: any) => r.id === out.id)?.status, { timeout: 15_000 }).toBe("done");
  return out as { id: string; sid: string };
}

test.describe("meeting turns (Task 1)", () => {
  test("meeting look appears once a session has a review", async ({ page, request }) => {
    const host = await createAgyHost(request);
    await openHost(page, host);
    await expect(page.locator("#wrap > .who").first()).toContainText("Monkey");
    await review(request, host, "first look");
    const card = page.locator(".rv");
    await expect(card.locator(".mr-sys")).toContainText(/You asked agy(?! again)/);
    await expect(card.locator(".user.ask")).toContainText("@agy first look");
    await expect(card.locator(".rh")).not.toContainText("notes only");
    await expect(page.locator("#wrap > .who").first()).toContainText("host");
    await expect(page.locator("#wrap > .who").first()).not.toContainText("Monkey");
  });

  test("a session without reviews keeps the Monkey label", async ({ page, request }) => {
    const host = await createAgyHost(request);
    await openHost(page, host);
    await expect(page.locator("#wrap > .who").first()).toContainText("Monkey");
    await expect(page.locator(".rv")).toHaveCount(0);
  });

  test("second call says again and both cards stay before the next host message", async ({ page, request }) => {
    const host = await createAgyHost(request, "first host prompt");
    await review(request, host, "one");
    await review(request, host, "two");
    expect((await request.post("/prompt", { data: { sessionId: host, text: "next host prompt", cwd: WORK, mode: "default" } })).status()).toBe(202);
    await expect.poll(async () => (await (await request.get(`/review/context?host=${encodeURIComponent(host)}&reviewer=agy&cwd=${encodeURIComponent(WORK)}`)).json()).newMessages, { timeout: 15_000 }).toBe(2);
    await openHost(page, host);
    await expect(page.locator(".rv")).toHaveCount(2);
    await expect(page.locator(".rv").nth(0).locator(".mr-sys")).toContainText(/You asked agy(?! again)/);
    await expect(page.locator(".rv").nth(1).locator(".mr-sys")).toContainText("You asked agy again");
    await expect(page.locator(".rv + .user")).toContainText("next host prompt");
  });
});

test.describe("participants bar (Task 2)", () => {
  test("participants bar lists host, reviewers and invites", async ({ page, request }) => {
    const host = await createAgyHost(request);
    await openHost(page, host);
    await expect(page.locator("#room")).toBeHidden();
    await review(request, host, "bar ask");
    const chips = page.locator("#room .mr-pp");
    await expect(page.locator("#room")).toBeVisible();
    await expect(chips.nth(0)).toContainText("host");
    await expect(chips.nth(1)).toContainText("agy");
    await expect(chips.nth(1)).toContainText("1 turn");
    expect(await page.locator("#room .mr-pp.mr-ghost").count()).toBeGreaterThan(0);
    await expect(page.locator("#room .mr-pp.mr-ghost", { hasText: "agy" })).toHaveCount(0);
  });

  test("speaking ring while a review runs", async ({ page, request }) => {
    const host = await createAgyHost(request);
    await openHost(page, host);
    expect((await request.post("/review", { data: { host, reviewer: "agy", text: "slow ring", cwd: WORK } })).status()).toBe(202);
    const av = page.locator("#room .mr-pp:not(.mr-host)[data-env=agy] .mr-av");
    await expect(av).toHaveClass(/speaking/);
    await expect(av).not.toHaveClass(/speaking/, { timeout: 15_000 });
  });

  test("chip menu: ask to speak", async ({ page, request }) => {
    const host = await createAgyHost(request);
    await review(request, host, "menu ask");
    await openHost(page, host);
    await page.locator("#room .mr-pp:not(.mr-host)[data-env=agy]").click();
    await expect(page.locator(".menu")).toContainText("Ask to speak");
    await expect(page.locator(".menu")).toContainText("Open agy's notes");
    await page.locator(".menu .mi", { hasText: "Ask to speak" }).click();
    await expect(page.locator("#box")).toHaveClass(/to-agy/);
  });

  test("switching to a session without reviews clears the meeting", async ({ page, request }) => {
    const plain = await createAgyHost(request, "plain host");
    const host = await createAgyHost(request);
    await review(request, host, "switch ask");
    await openHost(page, host);
    await expect(page.locator("#room")).toBeVisible();
    await page.evaluate(`openSession(${JSON.stringify(plain)}, ${JSON.stringify(WORK)})`);
    await expect(page.locator("#wrap .user").first()).toContainText("plain host");
    await expect(page.locator("#room")).toBeHidden();
    await expect(page.locator("#wrap > .who").first()).toContainText("Monkey");
  });
});

test.describe("notes pane (Task 3)", () => {
  const openNotesFor = async (page: Page, env: string) => {
    await page.locator(`#room .mr-pp:not(.mr-host)[data-env=${env}]`).click();
    await page.locator(".menu .mi", { hasText: "notes" }).click();
  };

  test("notes pane lists a participant's turns", async ({ page, request }) => {
    const host = await createAgyHost(request);
    await review(request, host, "first note ask");
    await review(request, host, "second note ask");
    await openHost(page, host);
    await openNotesFor(page, "agy");
    const notes = page.locator("#notes");
    await expect(notes).toBeVisible();
    await expect(notes.locator(".mr-q")).toHaveCount(2);
    await expect(notes.locator(".mr-q").nth(0)).toContainText("first note ask");
    await expect(notes.locator(".mr-a")).toHaveCount(2);
    await expect(notes.locator(".mr-a").nth(0)).toContainText("Hello from fake ACP");
    await expect(notes.locator(".mr-meta")).toContainText("2 turns");
  });

  test("notes composer sends a follow-up to the same reviewer", async ({ page, request }) => {
    const host = await createAgyHost(request);
    const first = await review(request, host, "pane first");
    expect((await request.post("/prompt", { data: { sessionId: host, text: "host moves on", cwd: WORK, mode: "default" } })).status()).toBe(202);
    await expect.poll(async () => (await (await request.get(`/review/context?host=${encodeURIComponent(host)}&reviewer=agy&cwd=${encodeURIComponent(WORK)}`)).json()).newMessages, { timeout: 15_000 }).toBe(2);
    await openHost(page, host);
    await openNotesFor(page, "agy");
    await expect(page.locator("#notes")).toContainText("+2 new messages");
    await expect(page.locator("#notes")).not.toContainText(/reviewer|write only|notes only/i);
    const sent = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/review");
    await page.locator("#nPrompt").fill("pane follow up");
    await page.locator("#nSend").click();
    const req = await sent;
    expect(req.postDataJSON().reviewer).toBe("agy");
    expect((await (await req.response())!.json()).sid).toBe(first.sid);
    await expect(page.locator("#wrap .rv")).toHaveCount(2);
    await expect(page.locator("#notes .mr-q")).toHaveCount(2);
    await expect(page.locator("#notes .mr-a").nth(1)).toContainText("Hello from fake ACP", { timeout: 15_000 });
  });

  test("notes and side chat exclude each other", async ({ page, request }) => {
    const host = await createAgyHost(request);
    await review(request, host, "exclusive ask");
    await openHost(page, host);
    await openNotesFor(page, "agy");
    await expect(page.locator("#notes")).toBeVisible();
    await page.locator("#filesBtn").click();
    await expect(page.locator("#notes")).toBeHidden();
    await openNotesFor(page, "agy");
    await expect(page.locator("#notes")).toBeVisible();
    await expect(page.locator("#files")).toBeHidden();
  });
});

test.describe("meeting perf (final review)", () => {
  test("a streaming review does not repaint host labels", async ({ page, request }) => {
    const host = await createAgyHost(request);
    await review(request, host, "turn the meeting on");
    await openHost(page, host);
    await expect(page.locator("#wrap > .who").first()).toContainText("host");
    await page.evaluate(() => {
      (window as any).__whoMut = 0;
      const mo = new MutationObserver((m) => { (window as any).__whoMut += m.length; });
      document.querySelectorAll("#wrap > .who").forEach((el) => mo.observe(el, { childList: true, subtree: true, characterData: true }));
    });
    expect((await request.post("/review", { data: { host, reviewer: "agy", text: "slow stream", cwd: WORK } })).status()).toBe(202);
    await expect(page.locator(".rv").nth(1).locator(".acts")).toBeVisible({ timeout: 15_000 });
    expect(await page.evaluate(() => (window as any).__whoMut)).toBe(0);
  });
});

test.describe("meeting minors", () => {
  test("session-menu shortcut keys with the chip menu open raise no page error", async ({ page, request }) => {
    const host = await createAgyHost(request);
    await review(request, host, "keys ask");
    await openHost(page, host);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.locator("#room .mr-pp:not(.mr-host)[data-env=agy]").click();
    await expect(page.locator(".menu")).toBeVisible();
    await page.keyboard.press("d");
    await page.waitForTimeout(200);
    expect(errors).toEqual([]);
  });

  test("closing the chip menu by an outside click clears the chip highlight", async ({ page, request }) => {
    const host = await createAgyHost(request);
    await review(request, host, "highlight ask");
    await openHost(page, host);
    const chip = page.locator("#room .mr-pp:not(.mr-host)[data-env=agy]");
    await chip.click();
    await expect(page.locator(".menu")).toBeVisible();
    await page.locator("#wrap").click({ position: { x: 5, y: 5 } });
    await expect(page.locator(".menu")).toHaveCount(0);
    await expect(chip).not.toHaveClass(/\bon\b/);
  });

  test("notes send button stops a speaking participant", async ({ page, request }) => {
    const host = await createAgyHost(request);
    await openHost(page, host);
    const res = await request.post("/review", { data: { host, reviewer: "agy", text: "slow notes stop", cwd: WORK } });
    const { id } = await res.json();
    await expect(page.locator("#room .mr-pp:not(.mr-host)[data-env=agy] .mr-av")).toHaveClass(/speaking/);
    await page.evaluate("openNotes('agy')");
    const send = page.locator("#nSend");
    await expect(send).toHaveClass(/\bstop\b/);
    await expect(send).toHaveAttribute("aria-label", "Stop");
    await send.click();
    await expect(send).not.toHaveClass(/\bstop\b/);
    await expect(send).toHaveAttribute("aria-label", "Send");
    await expect.poll(async () => (await (await request.get(`/reviews?host=${encodeURIComponent(host)}`)).json()).reviews.find((r: any) => r.id === id)?.status, { timeout: 15_000 }).not.toBe("running");
  });

  test("notes send button takes the color of the open participant", async ({ page, request }) => {
    const host = await createAgyHost(request);
    await review(request, host, "color ask");
    await openHost(page, host);
    await page.evaluate("openNotes('go'); openNotes('agy');");
    await expect(page.locator("#nSend")).toHaveClass(/\bagy\b/);
    await expect(page.locator("#nSend")).not.toHaveClass(/\bgo\b/);
  });
});
