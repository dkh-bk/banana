import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { expandedSteps } from "./expanded-steps.js";

test.use(expandedSteps);

const REPO = basename(process.cwd());
const SANDBOX = join(import.meta.dirname, "..", "e2e-sandbox");

test.beforeAll(() => { mkdirSync(SANDBOX, { recursive: true }); });

async function pickModel(page: Page, label: string) {
  await page.locator("#modelBtn").click();
  await page.locator("#modelPop .mi", { hasText: label }).click();
  await expect(page.locator("#modelBtn")).toContainText(label);
}

async function openSandbox(page: Page) {
  await page.goto("/");
  await expect(page.locator("#projBtn")).toContainText(REPO);
  await page.locator("#projBtn").click();
  await page.getByText("Open folder…").click();
  await page.locator('#dirs [data-go$="/e2e-sandbox"]').click();
  await expect(page.locator("#dirInfo")).toContainText("e2e-sandbox");
  await page.getByRole("button", { name: "Open here" }).click();
  await expect(page.locator("#projBtn")).toContainText("e2e-sandbox");
  await pickModel(page, "Haiku 5.5");
  await page.locator("#mode").selectOption("default");
}

async function send(page: Page, text: string) {
  await page.locator("#prompt").fill(text);
  await page.locator("#prompt").press("Enter");
}

test.describe("Side chat API", () => {
  test("rejects side chat on an ACP backend", async ({ request }) => {
    const r = await request.post("/prompt", {
      data: { sessionId: randomUUID(), isNew: true, sideOf: "agy:x", text: "quick question", cwd: process.cwd(), model: "haiku", mode: "default" },
    });
    expect(r.status()).toBe(400);
    expect(await r.json()).toEqual({ error: "Not supported on this backend." });
  });

  test("follow-up of an unknown side chat returns 410", async ({ request }) => {
    const r = await request.post("/prompt", {
      data: { sessionId: randomUUID(), isNew: false, sideOf: randomUUID(), text: "hello again", cwd: process.cwd(), model: "haiku", mode: "default" },
    });
    expect(r.status()).toBe(410);
    expect(await r.json()).toEqual({ error: "This side chat has ended." });
  });

  test("lists no side chats for an unknown main session", async ({ request }) => {
    const r = await request.get(`/side-chats?from=${randomUUID()}`);
    expect(r.status()).toBe(200);
    expect(await r.json()).toEqual([]);
  });

  test("reopen of an unknown side chat returns 404 Gone", async ({ request }) => {
    const r = await request.post("/side-chat/reopen", { data: { sid: randomUUID() } });
    expect(r.status()).toBe(404);
    expect(await r.json()).toEqual({ error: "Gone." });
  });
});

test.describe("Side chat lifecycle", () => {
  test("a running side chat is not listed as a session", async ({ request }) => {
    const main = randomUUID(), side = randomUUID();
    // the Bash call waits for a permission answer, so the side chat stays running while the list is read
    const r = await request.post("/prompt", { data: { sessionId: side, isNew: true, sideOf: main, text: "Run the shell command `sleep 30` with the Bash tool.", cwd: SANDBOX, model: "haiku", effort: "low", mode: "default" } });
    expect(r.status()).toBe(202);
    await expect.poll(async () => (await (await request.get(`/side-chats?from=${main}`)).json())[0]?.busy, { timeout: 10_000 }).toBe(true);
    const ids = (await (await request.get("/sessions")).json()).sessions.map((s: any) => s.id);
    expect(ids).not.toContain(side);
    await request.post(`/sessions/${main}/delete`, { data: {} }); // ends main's side chats
  });

  test("Bypass is refused without ending the side chat, and deleting main ends its side chats", async ({ request }) => {
    const main = randomUUID(), side = randomUUID();
    const turn = async (data: object) => {
      const r = await request.post("/prompt", { data: { text: "Reply with one word: ok.", cwd: SANDBOX, model: "haiku", effort: "low", mode: "default", ...data } });
      return r.status();
    };
    const row = async () => (await (await request.get(`/side-chats?from=${main}`)).json())[0];
    const results = async () => (await row())?.log.filter((e: any) => e.type === "result").length ?? 0;
    const idle = (sid: string) => expect.poll(async () => (await request.get(`/context?id=${sid}`)).status(), { timeout: 60_000 }).not.toBe(409);

    expect(await turn({ sessionId: main, isNew: true })).toBe(202);
    await idle(main);
    expect(await turn({ sessionId: side, isNew: true, sideOf: main })).toBe(202);
    await expect.poll(results, { timeout: 60_000 }).toBe(1);
    await expect.poll(async () => (await row()).busy, { timeout: 10_000 }).toBe(false);

    expect(await turn({ sessionId: side, sideOf: main, mode: "bypassPermissions" })).toBe(202);
    await expect.poll(async () => (await row()).log.at(-1), { timeout: 10_000 }).toMatchObject({ type: "error", message: /Bypass/ });
    expect(await turn({ sessionId: side, sideOf: main })).toBe(202);
    await expect.poll(results, { timeout: 60_000 }).toBe(2);
    await expect.poll(async () => (await row()).busy, { timeout: 10_000 }).toBe(false);

    expect((await request.post(`/sessions/${main}/delete`, { data: {} })).status()).toBe(200);
    expect(await row()).toBeUndefined();
    await new Promise((r) => setTimeout(r, 4_000)); // the CLI must not write the transcript again while it quits
    const dirs = join(homedir(), ".claude", "projects");
    expect(readdirSync(dirs).filter((d) => existsSync(join(dirs, d, `${main}.jsonl`)))).toEqual([]);
  });
});

test.describe("Side chat UI", () => {
  test("a reconnect restores the part of a reply that was missed", async ({ page }) => {
    const main = randomUUID(), sid = randomUUID();
    const log = [{ type: "busy", sid }, { type: "user", text: "q", sid }, { type: "text", text: "part ".repeat(20) + "FINAL_ANSWER", sid }, { type: "result", subtype: "success", turns: 1, cost: 0, sid }];
    await page.route("**/side-chats?*", (r) => r.fulfill({ json: [{ sid, from: main, title: "q", closed: false, ended: false, busy: false, log, seq: 23 }] }));
    await page.goto("/");
    await expect(page.locator("#projects .proj").first()).toBeVisible();
    await page.evaluate(`state.sessionId = scSession = "${main}"; newSideTab("${main}", { sid: "${sid}", title: "q", started: true });
      onSideEvent({ type: "busy", sid: "${sid}" }); onSideEvent({ type: "user", text: "q", sid: "${sid}" });
      for (let i = 0; i < 20; i++) onSideEvent({ type: "text", text: "part ", sid: "${sid}" });
      loadSideChats()`);
    await expect(page.locator("#sLogs .sc-log")).toContainText("FINAL_ANSWER");
    await expect(page.locator("#sLogs .sc-log .user")).toHaveCount(1);
  });

  test("events that arrive while the log is loading are shown once", async ({ page }) => {
    const main = randomUUID(), sid = randomUUID();
    const log = [{ type: "user", text: "q", sid, seq: 1 }, { type: "text", text: "one two ", sid, seq: 2 }];
    await page.route("**/side-chats?*", async (r) => {
      await new Promise((f) => setTimeout(f, 500));
      await r.fulfill({ json: [{ sid, from: main, title: "q", closed: false, ended: false, busy: true, log, seq: 3 }] });
    });
    await page.goto("/");
    await expect(page.locator("#projects .proj").first()).toBeVisible();
    await page.evaluate(`state.sessionId = scSession = "${main}"; newSideTab("${main}", { sid: "${sid}", title: "q", started: true });
      loadSideChats();
      onSideEvent({ type: "text", text: "two ", sid: "${sid}", seq: 3 });
      onSideEvent({ type: "text", text: "three", sid: "${sid}", seq: 4 })`);
    await expect(page.locator("#sLogs .sc-log .text")).toHaveText("one two three");
  });

  test("side chat answers from main's context, mid-turn, with tools, and is not saved", async ({ page, request }) => {
    await openSandbox(page);
    await send(page, "The secret word is PELICAN. Reply with one word: ok. Do not use any tools.");
    await expect(page.locator("#wrap .result")).toHaveCount(1, { timeout: 90_000 });
    await expect(page.locator("#send")).toHaveText(/Send/, { timeout: 30_000 });
    await send(page, "Run exactly this bash command: sleep 8 && echo done . Then reply with one word: finished.");
    await expect(page.locator("#wrap .tool.running")).toBeVisible({ timeout: 60_000 });
    const rows = page.locator("#projects .s");
    const rowsBefore = await rows.count();
    await page.locator("#prompt").fill("/btw what is the secret word? Answer with just the word.");
    await expect(page.locator("#box")).toHaveClass(/btw/);
    await page.locator("#prompt").press("Enter");
    await expect(page.locator("#sidechat .stab")).toHaveCount(1);
    await expect(page.locator("#sidechat .stab").first()).toContainText("what is the secret word");
    await expect(page.locator("#sidechat .sc-log")).toContainText(/pelican/i, { timeout: 60_000 });
    await expect(page.locator("#wrap .user")).toHaveCount(2);
    const sid = await page.evaluate<string>("state.sessionId");
    expect(JSON.stringify(await (await request.get("/sessions/" + sid)).json())).not.toContain("secret word?");
    await expect(rows).toHaveCount(rowsBefore);
  });

  test("side chat follow-up and tools", async ({ page }) => {
    await page.goto("/");
    await pickModel(page, "Haiku 5.5");
    await page.locator("#mode").selectOption("default");
    await send(page, "Reply with one word: ok.");
    await expect(page.locator("#wrap .result")).toHaveCount(1, { timeout: 90_000 });
    await expect(page.locator("#send")).toHaveText(/Send/, { timeout: 30_000 });
    await page.locator("#prompt").fill("/btw Reply with one word: ok.");
    await page.locator("#prompt").press("Enter");
    await expect(page.locator("#sidechat .sc-log .result")).toHaveCount(1, { timeout: 60_000 });
    await page.locator("#sPrompt").fill("Use the Read tool on package.json and reply with its name field.");
    await page.locator("#sPrompt").press("Enter");
    await expect(page.locator("#sidechat .tool").last()).toBeVisible({ timeout: 60_000 });
    await expect(page.locator("#sidechat .sc-log")).toContainText("banana", { timeout: 60_000 });
    await page.locator("#prompt").fill("/btw Reply with one word: second.");
    await page.locator("#prompt").press("Enter");
    await expect(page.locator("#sidechat .stab")).toHaveCount(2);
    await expect(page.locator("#sidechat .stab.on")).toContainText("second");
  });

  test("Ctrl+; toggles the pane", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#prompt")).toBeVisible();
    await page.keyboard.press("Control+;");
    await expect(page.locator("#sidechat")).toBeVisible();
    await expect(page.locator("#sidechat .sc-empty")).toBeVisible();
    await page.keyboard.press("Control+;");
    await expect(page.locator("#sidechat")).toBeHidden();
  });

  test("y/n answer the side chat's permission card when focus is in the side chat", async ({ page }) => {
    await openSandbox(page);
    await page.locator("#scBtn").click();
    await page.locator("#sPrompt").fill("Run exactly this bash command: touch hi.txt");
    await page.locator("#sPrompt").press("Enter");
    const card = page.locator("#sidechat .perm");
    await expect(card).toBeVisible({ timeout: 60_000 });
    await expect(page.locator("#log .perm")).toHaveCount(0);
    await card.getByRole("button", { name: /Yes/ }).focus();
    await page.keyboard.press("y");
    await expect(card).toHaveCount(0);
    await expect(page.locator("#log .perm")).toHaveCount(0);
    await expect(page.locator("#sidechat .sc-log .result")).toHaveCount(1, { timeout: 60_000 });
  });
});


test.describe("Side chat persistence and phone", () => {
  test("side chat survives a reload", async ({ page }) => {
    await openSandbox(page);
    await send(page, "Reply with one word: ok.");
    await expect(page.locator("#wrap .result")).toHaveCount(1, { timeout: 90_000 });
    await expect(page.locator("#send")).toHaveText(/Send/, { timeout: 30_000 });
    await page.locator("#prompt").fill("/btw Reply with one word: ok.");
    await page.locator("#prompt").press("Enter");
    await expect(page.locator("#sidechat .sc-log .result")).toHaveCount(1, { timeout: 60_000 });
    await expect(page.locator("#sidechat .sc-log .text").last()).toContainText(/ok/i);
    await page.reload();
    await expect(page.locator("#sidechat .stab")).toHaveCount(1, { timeout: 30_000 });
    await expect(page.locator("#sidechat .stab").first()).toContainText("Reply with one word");
    await page.keyboard.press("Control+;");
    await expect(page.locator("#sidechat")).toBeVisible();
    await expect(page.locator("#sidechat .sc-log .result")).toHaveCount(1);
    await expect(page.locator("#sidechat .sc-log .text").last()).toContainText(/ok/i);
  });

  test("tabs follow the main session", async ({ page }) => {
    await openSandbox(page);
    await send(page, "Reply with one word: ok.");
    await expect(page.locator("#wrap .result")).toHaveCount(1, { timeout: 90_000 });
    await expect(page.locator("#send")).toHaveText(/Send/, { timeout: 30_000 });
    const sid = await page.evaluate<string>("state.sessionId");
    await page.locator("#prompt").fill("/btw Reply with one word: ok.");
    await page.locator("#prompt").press("Enter");
    await expect(page.locator("#sidechat .sc-log .result")).toHaveCount(1, { timeout: 60_000 });
    await page.locator("#newBtn").click();
    await expect(page.locator("#sidechat .stab")).toHaveCount(0);
    await page.locator(`.proj[data-cwd="${SANDBOX}"]`).evaluate((el) => ((el as HTMLDetailsElement).open = true));
    await page.locator(`.s[data-id="${sid}"]`).click();
    await expect(page.locator("#sidechat .stab")).toHaveCount(1);
    await expect(page.locator("#sidechat .sc-log .result")).toHaveCount(1);
  });

  test("close then reopen", async ({ page, request }) => {
    await openSandbox(page);
    await send(page, "Reply with one word: ok.");
    await expect(page.locator("#wrap .result")).toHaveCount(1, { timeout: 90_000 });
    await expect(page.locator("#send")).toHaveText(/Send/, { timeout: 30_000 });
    const mainSid = await page.evaluate<string>("state.sessionId");
    await page.locator("#prompt").fill("/btw Reply with one word: ok.");
    await page.locator("#prompt").press("Enter");
    await expect(page.locator("#sidechat .sc-log .result")).toHaveCount(1, { timeout: 60_000 });
    await page.locator("#sidechat .stab [data-x]").click();
    await expect(page.locator("#sidechat .stab")).toHaveCount(0);
    await expect(page.locator("#sidechat .sc-empty")).toContainText("Reopen “Reply with one word: ok.”");
    const list1 = await (await request.get(`/side-chats?from=${mainSid}`)).json();
    expect(list1.filter((x: any) => x.closed)).toHaveLength(1);
    const tab1Sid = list1.find((x: any) => x.closed).sid;
    await page.locator("#sidechat .sc-empty [data-reopen]").click();
    await expect(page.locator("#sidechat .stab")).toHaveCount(1);
    await expect(page.locator("#sidechat .sc-log .result")).toHaveCount(1);
    await page.locator("#sNew").click();
    await page.locator("#sPrompt").fill("Reply with one word: yes.");
    await page.locator("#sPrompt").press("Enter");
    await expect(page.locator("#sidechat .sc-log:not([hidden]) .result")).toHaveCount(1, { timeout: 60_000 });
    await page.locator("#sidechat .stab").filter({ hasText: "Reply with one word: ok." }).locator("[data-x]").click();
    await expect(page.locator("#sidechat .stab")).toHaveCount(1);
    await page.locator("#sidechat .stab [data-x]").click();
    await expect(page.locator("#sidechat .stab")).toHaveCount(0);
    await expect(page.locator("#sidechat .sc-empty")).toContainText("Reopen “Reply with one word: yes.”");
    const list2 = await (await request.get(`/side-chats?from=${mainSid}`)).json();
    expect(list2).toHaveLength(1);
    expect(list2[0].closed).toBe(true);
    expect(list2[0].sid).not.toBe(tab1Sid);
  });

  test("phone pill", async ({ page }) => {
    await openSandbox(page);
    await page.locator("#scBtn").click();
    await page.locator("#sPrompt").fill("Run exactly this bash command: touch hi.txt");
    await page.locator("#sPrompt").press("Enter");
    await expect(page.locator("#sidechat .stab .run")).toBeVisible({ timeout: 60_000 });
    await page.locator("#sMin").click();
    await expect(page.locator("#sidechat")).toBeHidden();
    await expect(page.locator("#scBtn")).toHaveClass(/busy/);
    await page.setViewportSize({ width: 375, height: 812 });
    const pill = page.locator("#scPill");
    await expect(pill).toBeVisible();
    await expect(pill).toHaveText("1 side chat · 1 working");
    await pill.click();
    await expect(page.locator("#sidechat")).toBeVisible();
    await expect(pill).toBeHidden();
    await expect(page.locator("#side")).toHaveClass(/sc/);
    expect(await page.locator("#side").evaluate((el) => getComputedStyle(el).top)).toBe("56px");
  });
});
