import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { logTestSession } from "../lib/e2e-log.js";

const PROJECT_DIR = join(homedir(), ".claude", "projects", "-e2e-sandbox-go-env");
const CACHE_ROOT = join(homedir(), ".cache", "claude-sdk-app");
const BLOCKED_DIR = join(CACHE_ROOT, "e2e-go-blocked");
const WORK_DIR = join(CACHE_ROOT, "e2e-go-work");
const CWD = process.cwd();
const GO_DIR = process.env.GO_SESSIONS_DIR ?? join(tmpdir(), "csw-go-sessions-e2e");

// Folders start closed on the home view; open the one holding this session.
const openFolderOf = (page: Page, sid: string) =>
  page.locator(`.s[data-id="${sid}"]`).evaluate((el) => (el.closest("details")!.open = true));

function makeTranscript(sid: string, cwd: string) {
  let prev: string | null = null;
  return (type: "user" | "assistant", message: any) => {
    const uuid = randomUUID();
    const line = {
      parentUuid: prev, isSidechain: false, cwd, sessionId: sid, version: "2.1.0", gitBranch: "main",
      type, message, uuid, timestamp: new Date().toISOString(),
    };
    prev = uuid;
    return line;
  };
}

function writeTranscript(sid: string, cwd: string, lines: object[]) {
  writeFileSync(join(PROJECT_DIR, `${sid}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
}

test.describe("Go backend (API)", () => {
  test.beforeAll(() => {
    mkdirSync(PROJECT_DIR, { recursive: true });
    mkdirSync(BLOCKED_DIR, { recursive: true });
    mkdirSync(WORK_DIR, { recursive: true });
  });
  test.afterAll(() => { rmSync(PROJECT_DIR, { recursive: true, force: true }); });

  test("backends.go comes from the fixture without embedding ids", async ({ request }) => {
    const r = await request.get("/sessions");
    expect(r.status()).toBe(200);
    const d = await r.json();
    expect(d.backends.go).toBeDefined();
    expect(d.backends.go.available).toBe(true);
    expect(d.backends.go.defaultModel).toBe("deepseek-v4.1-flash");
    expect(d.backends.go.models).toContain("deepseek-v4.1-flash");
    expect(d.backends.go.models).toContain("iceman-contributor-free");
    expect(d.backends.go.models.some((id: string) => id.includes("embedding"))).toBe(false);
    expect(d.backends.go.blockedDirs).toContain(BLOCKED_DIR);
  });

  test("a Go transcript lists as backend go with its Title line; a Claude one as claude", async ({ request }) => {
    const goSid = randomUUID(), claudeSid = randomUUID();
    logTestSession(goSid); logTestSession(claudeSid);
    const addGo = makeTranscript(goSid, CACHE_ROOT);
    const addClaude = makeTranscript(claudeSid, CACHE_ROOT);
    writeTranscript(goSid, CACHE_ROOT, [
      addGo("user", { role: "user", content: "Title: Fix the login bug\nplease fix" }),
      addGo("assistant", { role: "assistant", model: "deepseek-v4.1-flash", content: [{ type: "text", text: "ok" }] }),
    ]);
    writeTranscript(claudeSid, CACHE_ROOT, [
      addClaude("user", { role: "user", content: "plain claude prompt" }),
      addClaude("assistant", { role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "ok" }] }),
    ]);

    const d = await (await request.get("/sessions")).json();
    const goRow = d.sessions.find((s: any) => s.id === goSid);
    const claudeRow = d.sessions.find((s: any) => s.id === claudeSid);
    expect(goRow?.backend).toBe("go");
    expect(goRow?.title).toBe("Fix the login bug");
    expect(claudeRow?.backend).toBe("claude");
  });

  test("a worktree cwd is grouped under its main repo", async ({ request }) => {
    const repo = join(WORK_DIR, `repo-${Date.now()}`);
    const wt = join(`${repo}-wt`, "feat");
    mkdirSync(repo, { recursive: true });
    mkdirSync(wt, { recursive: true });
    const sid = randomUUID();
    logTestSession(sid);
    const add = makeTranscript(sid, wt);
    writeTranscript(sid, wt, [
      add("user", { role: "user", content: "in a worktree" }),
      add("assistant", { role: "assistant", model: "deepseek-v4.1-flash", content: [{ type: "text", text: "ok" }] }),
    ]);
    const d = await (await request.get("/sessions")).json();
    const row = d.sessions.find((s: any) => s.id === sid);
    expect(row?.cwd).toBe(wt);
    expect(row?.groupCwd).toBe(repo);
  });

  test("POST a Go turn under a blocked dir returns 403", async ({ request }) => {
    const r = await request.post("/prompt", {
      data: { backend: "go", isNew: true, sessionId: randomUUID(), text: "hello go", cwd: BLOCKED_DIR, model: "deepseek-v4.1-flash", mode: "auto" },
    });
    expect(r.status()).toBe(403);
    const body = await r.json();
    expect(body.error).toContain("Go is off in this folder");
  });

  test("a brand-new Go session lists as go before its transcript has a reply", async ({ request }) => {
    const sid = randomUUID();
    logTestSession(sid);
    const r = await request.post("/prompt", {
      data: { backend: "go", isNew: true, sessionId: sid, text: "hello go", cwd: WORK_DIR, model: "deepseek-v4.1-flash", mode: "default" },
    });
    expect(r.status()).toBe(202);
    try {
      await expect.poll(async () => {
        const d = await (await request.get("/sessions")).json();
        return d.sessions.find((s: any) => s.id === sid)?.backend;
      }, { timeout: 15_000 }).toBe("go");
    } finally {
      await request.post("/interrupt", { data: { sid } });
    }
  });
});

test.describe("Go environment UI", () => {
  let goSid = "", claudeSid = "";

  test.beforeAll(() => {
    mkdirSync(PROJECT_DIR, { recursive: true });
    mkdirSync(BLOCKED_DIR, { recursive: true });
    mkdirSync(GO_DIR, { recursive: true });
    goSid = randomUUID(); claudeSid = randomUUID();
    logTestSession(goSid); logTestSession(claudeSid);
    const addGo = makeTranscript(goSid, CWD);
    writeTranscript(goSid, CWD, [
      addGo("user", { role: "user", content: "Title: Go fixture session\ngreeting" }),
      addGo("assistant", { role: "assistant", model: "deepseek-v4.1-flash", content: [{ type: "text", text: "Hello from Go." }] }),
    ]);
    const addClaude = makeTranscript(claudeSid, CWD);
    writeTranscript(claudeSid, CWD, [
      addClaude("user", { role: "user", content: "Claude fixture session" }),
      addClaude("assistant", { role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "Hello from Claude." }] }),
    ]);
  });
  test.afterAll(() => {
    rmSync(PROJECT_DIR, { recursive: true, force: true });
    rmSync(join(GO_DIR, `${process.pid}.json`), { force: true });
  });

  async function pickEnv(page: Page, env: "claude" | "agy" | "go") {
    const btn = page.locator(`#envSwitch .env-btn[data-env="${env}"]`);
    await btn.click();
    await expect(btn).toHaveAttribute("aria-checked", "true");
  }

  test("Go button present, Free button gone", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator('#envSwitch .env-btn[data-env="go"]')).toBeVisible();
    await expect(page.locator('#envSwitch .env-btn[data-env="go"] svg')).toBeVisible();
    await expect(page.locator('#envSwitch .env-btn[data-env="free"]')).toHaveCount(0);
  });

  test("Go tab lists only Go sessions; Claude tab lists only Claude ones", async ({ page }) => {
    await page.goto("/");
    await openFolderOf(page, claudeSid);
    await expect(page.locator(`.s[data-id="${claudeSid}"]`)).toBeVisible();
    await expect(page.locator(`.s[data-id="${goSid}"]`)).toHaveCount(0);

    await pickEnv(page, "go");
    await openFolderOf(page, goSid);
    await expect(page.locator(`.s[data-id="${goSid}"]`)).toBeVisible();
    await expect(page.locator(`.s[data-id="${goSid}"] .go-badge`)).toBeVisible();
    await expect(page.locator(`.s[data-id="${claudeSid}"]`)).toHaveCount(0);

    await pickEnv(page, "claude");
    await openFolderOf(page, claudeSid);
    await expect(page.locator(`.s[data-id="${claudeSid}"]`)).toBeVisible();
    await expect(page.locator(`.s[data-id="${goSid}"]`)).toHaveCount(0);
  });

  test("side chat works in the Go tab and sends the turn as Go", async ({ page }) => {
    await page.goto("/");
    await pickEnv(page, "go");
    await openFolderOf(page, goSid);
    await page.locator(`.s[data-id="${goSid}"]`).click();
    await expect(page.locator("#scBtn")).toBeEnabled();
    let body: any = null;
    await page.route("**/prompt", async (route) => {
      body = route.request().postDataJSON();
      await route.fulfill({ status: 202, contentType: "application/json", body: '{"ok":true}' });
    });
    await page.locator("#scBtn").click();
    await page.locator("#sPrompt").fill("side question");
    await page.locator("#sPrompt").press("Enter");
    await expect.poll(() => body?.sideOf).toBe(goSid);
    expect(body.backend).toBe("go");
    expect(body.model).toBe("deepseek-v4.1-flash");

    // main ending a turn leaves a note in its side chat tabs
    await page.evaluate((sid) => (window as any).onEvent({ data: JSON.stringify({ type: "idle", sid }) }), goSid);
    await expect(page.locator("#sidechat .sc-mainnote")).toHaveCount(1);
    await expect(page.locator("#sidechat .sc-mainnote")).toContainText("Main finished a turn at");
  });

  test("running claude-go row hides the go badge", async ({ page }) => {
    const pidFile = join(GO_DIR, `${process.pid}.json`);
    writeFileSync(pidFile, JSON.stringify({ pid: process.pid, sessionId: goSid, status: "busy", startedAt: Date.now() }));
    try {
      await page.goto("/");
      await pickEnv(page, "go");
      const row = page.locator(`.s[data-id="${goSid}"]`);
      await openFolderOf(page, goSid);
      await expect(row).toBeVisible();
      await expect(row).toHaveClass(/\bgo\b/, { timeout: 10_000 });
      await expect(row).toHaveClass(/\bext\b/);
      await expect(row.locator(".go-badge")).toBeHidden();
    } finally {
      try { rmSync(pidFile, { force: true }); } catch {}
    }
  });

  test("worktree session sits in the repo group", async ({ page }) => {
    const repo = join(WORK_DIR, `repo-ui-${Date.now()}`);
    const wt = join(`${repo}-wt`, "feat");
    mkdirSync(repo, { recursive: true });
    mkdirSync(wt, { recursive: true });
    const sid = randomUUID();
    logTestSession(sid);
    const add = makeTranscript(sid, wt);
    writeTranscript(sid, wt, [
      add("user", { role: "user", content: "worktree session" }),
      add("assistant", { role: "assistant", model: "deepseek-v4.1-flash", content: [{ type: "text", text: "ok" }] }),
    ]);
    await page.goto("/");
    await pickEnv(page, "go");
    const grp = page.locator(`.proj[data-cwd="${repo}"]`);
    await expect(grp).toBeVisible();
    await expect(grp.locator(".plus")).toHaveAttribute("data-new", repo);
    await grp.locator("summary .pname").click();
    await expect(grp.locator(`.s[data-id="${sid}"]`)).toBeVisible();
    await expect(grp.locator(`.s[data-id="${sid}"]`)).toHaveAttribute("data-cwd", wt);
  });

  test("model menu shows fixture models grouped; default first; choice and effort remembered", async ({ page }) => {
    await page.goto("/");
    await pickEnv(page, "go");
    await expect(page.locator("#effort")).toHaveValue("low");
    await page.locator("#modelBtn").click();
    const pop = page.locator("#modelPop");
    await expect(pop).toBeVisible();
    await expect(pop.locator(".mpop-sub", { hasText: "deepseek" })).toBeVisible();
    await expect(pop.locator(".mpop-sub", { hasText: "glm" })).toBeVisible();
    await expect(pop.locator(".mpop-sub", { hasText: "kimi" })).toBeVisible();
    await expect(pop.locator(".mi").first()).toContainText("deepseek-v4.1-flash");
    await expect(pop).not.toContainText("embedding");
    await pop.locator('.mi[data-k="acp:go:glm-5.4"]').click();
    await expect(page.locator("#modelBtn")).toContainText("glm-5.4");
    await page.locator("#modelBtn").click();
    await page.locator('#modelPop [data-k="effort"]').click();
    await page.locator('#modelPop [data-k="e:high"]').click();
    await expect(page.locator("#effort")).toHaveValue("high");
    await pickEnv(page, "claude");
    await expect(page.locator("#effort")).toHaveValue("medium");
    await pickEnv(page, "go");
    await expect(page.locator("#effort")).toHaveValue("high");
    await expect(page.locator("#modelBtn")).toContainText("glm-5.4");
  });

  test("blocked dir shows the amber note and disables send", async ({ page }) => {
    await page.goto("/");
    await page.waitForFunction("!!(state.backends && state.backends.go && state.backends.go.models && state.backends.go.models.length)");
    await page.evaluate((dir) => (window as any).newSession(dir), BLOCKED_DIR);
    await pickEnv(page, "go");
    await expect(page.locator("#goNote")).toBeVisible();
    await expect(page.locator("#goNote")).toContainText("Go is off in this folder (GO_BLOCKED_DIRS). Use Claude here.");
    await expect(page.locator("#send")).toBeDisabled();
    await pickEnv(page, "claude");
    await expect(page.locator("#goNote")).toBeHidden();
  });
});
