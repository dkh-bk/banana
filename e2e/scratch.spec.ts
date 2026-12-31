// New session in a new empty scratch folder: folder creation, grouping, failed send and the folder menu.
import { test, expect, type Page } from "@playwright/test";
import type { ServerResponse } from "node:http";
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

const SCRATCH_ROOT = join(homedir(), ".cache", "claude-sdk-app", "e2e-scratch");
const SCRATCH_OLD = join(homedir(), ".cache", "claude-sdk-app", "e2e-scratch-old");
const SCRATCH_NAME = /^scratch-\d{4}-\d\d-\d\d-[0-9a-f]{6}$/;
const CACHE_DIR = realpathSync(join(homedir(), ".cache"));

function scratchFolders(root: string): string[] {
  return existsSync(root) ? readdirSync(root).filter((n) => SCRATCH_NAME.test(n)) : [];
}

test.beforeEach(() => {
  rmSync(SCRATCH_ROOT, { recursive: true, force: true });
  rmSync(SCRATCH_OLD, { recursive: true, force: true });
});

test.afterAll(() => {
  rmSync(SCRATCH_ROOT, { recursive: true, force: true });
  rmSync(SCRATCH_OLD, { recursive: true, force: true });
});

async function waitForAcpBackends(page: Page) {
  await expect.poll(async () => {
    const d = await page.evaluate(async () => (await fetch("/sessions")).json());
    return (d.backends?.agy?.models?.length ?? 0) > 0;
  }, { timeout: 20_000 }).toBe(true);
  await page.evaluate(() => (window as any).loadSessions());
}

async function pickAgy(page: Page) {
  await page.locator('#envSwitch .env-btn[data-env="agy"]').click();
  await expect(page.locator('#envSwitch .env-btn[data-env="agy"]')).toHaveAttribute("aria-checked", "true");
}

async function sendPrompt(page: Page, text: string) {
  await page.locator("#prompt").fill(text);
  await page.locator("#prompt").press("Enter");
}

async function createAgySession(request: Page["request"], cwd: string, text: string): Promise<string> {
  const r = await request.post("/prompt", {
    data: { backend: "agy", isNew: true, sessionId: crypto.randomUUID(), text, cwd },
  });
  expect(r.status()).toBe(202);
  return (await r.json()).sessionId;
}

function fakeRes() {
  let status = 0;
  let body = "";
  const res = {
    writeHead(s: number) { status = s; return res; },
    end(chunk?: string) { body += chunk ? String(chunk) : ""; return res; },
  } as unknown as ServerResponse;
  return { res, result: () => ({ status, body: body ? JSON.parse(body) : null }) };
}

test.describe("Scratch folders", () => {
  test("GET /sessions returns scratchDir and POST /scratch creates unique empty folders", async ({ request }) => {
    const init = await request.get("/sessions");
    expect(init.status()).toBe(200);
    const { scratchDir } = await init.json();
    expect(scratchDir).toBe(realpathSync(SCRATCH_ROOT));

    const r1 = await request.post("/scratch", { data: {} });
    const r2 = await request.post("/scratch", { data: {} });
    expect(r1.status()).toBe(200);
    expect(r2.status()).toBe(200);
    const { cwd: cwd1 } = await r1.json();
    const { cwd: cwd2 } = await r2.json();
    expect(cwd1).not.toBe(cwd2);
    for (const cwd of [cwd1, cwd2]) {
      expect(cwd.split("/").pop()).toMatch(SCRATCH_NAME);
      expect(dirname(cwd)).toBe(scratchDir);
      expect(statSync(cwd).isDirectory()).toBe(true);
      expect(readdirSync(cwd)).toEqual([]);
    }
  });

  test("pending scratch creates one folder on first send, groups under Scratch, and #hNew starts another", async ({ page }) => {
    await page.goto("/");
    await waitForAcpBackends(page);
    await pickAgy(page);
    const root = await page.evaluate<string>("state.scratchDir");
    expect(root).toBe(realpathSync(SCRATCH_ROOT));

    await page.evaluate((d) => (window as any).newSession(d), root);
    await expect.poll(() => page.evaluate<string>("state.cwd")).toBe(root);
    expect(scratchFolders(root)).toEqual([]);

    await sendPrompt(page, "hello scratch");
    await expect(page.locator(".text").last()).toContainText("Hello from fake ACP.", { timeout: 20_000 });
    await expect(page.locator("#send")).toHaveText(/Send/, { timeout: 15_000 });
    const sid1 = await page.evaluate<string>("state.sessionId");
    const cwd1 = await page.evaluate<string>("state.cwd");
    expect(dirname(cwd1)).toBe(root);
    expect(cwd1.split("/").pop()).toMatch(SCRATCH_NAME);
    expect(scratchFolders(root)).toEqual([cwd1.split("/").pop()]);

    await expect.poll(async () => {
      const d = await (await page.request.get("/sessions")).json();
      const row = d.sessions.find((s: any) => s.id === sid1);
      return row ? [row.cwd, row.groupCwd] : null;
    }).toEqual([cwd1, root]);

    const group = page.locator(`#projects .proj[data-cwd="${root}"]`);
    await expect(group.locator("summary .pname")).toHaveText("Scratch");
    await group.evaluate((el) => ((el as HTMLDetailsElement).open = true));
    await expect(group.locator(`.s[data-id="${sid1}"]`)).toBeVisible();
    await expect(page.locator("#projects .proj summary .pname").filter({ hasText: /^Scratch$/ })).toHaveCount(1);

    await page.locator("#hNew").evaluate((el) => (el as HTMLElement).click());
    await expect.poll(() => page.evaluate<string>("state.cwd")).toBe(root);
    await expect.poll(() => page.evaluate<string | null>("state.sessionId")).toBeNull();
    expect(scratchFolders(root)).toHaveLength(1);

    await sendPrompt(page, "hello again");
    await expect(page.locator(".text").last()).toContainText("Hello from fake ACP.", { timeout: 20_000 });
    await expect(page.locator("#send")).toHaveText(/Send/, { timeout: 15_000 });
    const sid2 = await page.evaluate<string>("state.sessionId");
    const cwd2 = await page.evaluate<string>("state.cwd");
    expect(cwd2).not.toBe(cwd1);
    expect(dirname(cwd2)).toBe(root);
    expect(scratchFolders(root)).toHaveLength(2);
    await expect.poll(async () => {
      const d = await (await page.request.get("/sessions")).json();
      return d.sessions.find((s: any) => s.id === sid2)?.groupCwd;
    }).toBe(root);
    await expect(group.locator(`.s[data-id="${sid2}"]`)).toBeVisible();
    await expect(group.locator(`.s[data-id="${sid1}"]`)).toBeVisible();
  });

  test("the app and the New buttons start from scratch, whatever folder was open", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#projBtn")).toContainText("Start from scratch");
    const root = await page.evaluate<string>("state.scratchDir");
    for (const id of ["#hNew", "#newBtn"]) {
      await page.evaluate((d) => (window as any).newSession(d), CACHE_DIR);
      await expect.poll(() => page.evaluate<string>("state.cwd")).toBe(CACHE_DIR);
      await page.locator(id).evaluate((el) => (el as HTMLElement).click());
      await expect.poll(() => page.evaluate<string>("state.cwd")).toBe(root);
    }
    expect(scratchFolders(root)).toEqual([]);

    await page.locator("#projBtn").click();
    await page.getByText("Open folder…").click();
    await expect.poll(() => page.evaluate<string>("dirPath")).toBe(realpathSync(homedir())); // not the hidden scratch root
  });

  test("a scratch folder with no listed session yet stays in the one Scratch group", async ({ page, request }) => {
    await page.goto("/");
    await waitForAcpBackends(page);
    const { cwd } = await (await request.post("/scratch", { data: {} })).json();
    await page.evaluate(async (d) => { await (window as any).newSession(d); await (window as any).loadSessions(); }, cwd);
    expect(await page.evaluate<string>("state.cwd")).toBe(cwd);
    await expect(page.locator("#projects .proj summary .pname").filter({ hasText: /^Scratch$/ })).toHaveCount(1);
    await expect(page.locator(`#projects .proj[data-cwd="${cwd}"]`)).toHaveCount(0);
  });

  test("a failed POST /scratch shows the error, sends no prompt and clears busy state", async ({ page }) => {
    await page.goto("/");
    await waitForAcpBackends(page);
    await pickAgy(page);
    const root = await page.evaluate<string>("state.scratchDir");
    await page.evaluate((d) => (window as any).newSession(d), root);
    await expect.poll(() => page.evaluate<string>("state.cwd")).toBe(root);

    let prompts = 0;
    page.on("request", (req) => {
      if (req.method() === "POST" && new URL(req.url()).pathname === "/prompt") prompts++;
    });
    await page.route("**/scratch", (r) =>
      r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Scratch folder unavailable." }) }));
    await sendPrompt(page, "hello");

    await expect(page.locator("#log .err")).toContainText("Scratch folder unavailable.");
    await expect.poll(() => page.evaluate<string | null>("state.sessionId")).toBeNull();
    await expect(page.locator("#send")).toHaveText(/Send/);
    expect(prompts).toBe(0);
    await page.unroute("**/scratch");
  });

  test("switching sessions while POST /scratch is pending keeps the new view's folder", async ({ page }) => {
    await page.goto("/");
    await waitForAcpBackends(page);
    await pickAgy(page);
    const root = await page.evaluate<string>("state.scratchDir");
    await page.evaluate((d) => (window as any).newSession(d), root);
    await expect.poll(() => page.evaluate<string>("state.cwd")).toBe(root);

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let promptCwd: string | null = null;
    page.on("request", (req) => {
      if (req.method() === "POST" && new URL(req.url()).pathname === "/prompt") {
        promptCwd = (req.postDataJSON() as any)?.cwd ?? null;
      }
    });
    await page.route("**/scratch", async (r) => {
      await gate;
      await r.continue();
    });
    const sent = page.waitForResponse((res) =>
      res.request().method() === "POST" && new URL(res.url()).pathname === "/prompt");
    await sendPrompt(page, "hello while pending");
    await expect.poll(() => page.evaluate<string | null>("state.sessionId")).not.toBeNull();

    await page.evaluate((d) => (window as any).newSession(d), join(homedir(), ".cache"));
    await expect.poll(() => page.evaluate<string>("state.cwd")).toBe(CACHE_DIR);
    release();

    await sent;
    await expect.poll(() => promptCwd).not.toBeNull();
    expect(dirname(promptCwd!)).toBe(root);
    expect(promptCwd!.split("/").pop()).toMatch(SCRATCH_NAME);
    expect(await page.evaluate<string>("state.cwd")).toBe(CACHE_DIR);
    expect(await page.evaluate<string | null>("state.sessionId")).toBeNull();
    await expect(page.locator("#wrap .empty")).toBeVisible();
    await page.unroute("**/scratch");
  });

  test("SCRATCH_DIR outside home: POST /scratch rejects and GET /sessions still answers", async () => {
    const outside = join(tmpdir(), "csw-scratch-outside-home");
    mkdirSync(outside, { recursive: true });
    const prev = process.env.SCRATCH_DIR;
    const prevFake = process.env.ACP_FAKE;
    process.env.SCRATCH_DIR = outside;
    process.env.ACP_FAKE = "1";
    try {
      const { routes } = await import("../routes/sessions.js");
      const find = (method: string, path: string) => routes.find((r) => r.method === method && r.match === path)!;
      const req = { headers: {} } as any;
      const get = fakeRes();
      await find("GET", "/sessions").handle(req, get.res, new URL("http://localhost/sessions"));
      expect(get.result().status).toBe(200);
      expect(get.result().body.scratchDir).toBe("");
      const post = fakeRes();
      await find("POST", "/scratch").handle(req, post.res, new URL("http://localhost/scratch"));
      expect(post.result().status).toBe(500);
      expect(post.result().body.error).toBe("Folder must be inside your home directory.");
    } finally {
      if (prev === undefined) delete process.env.SCRATCH_DIR; else process.env.SCRATCH_DIR = prev;
      if (prevFake === undefined) delete process.env.ACP_FAKE; else process.env.ACP_FAKE = prevFake;
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("a sibling folder sharing only the root prefix is not scratch", async ({ page, request }) => {
    await page.goto("/");
    await waitForAcpBackends(page);
    const { scratchDir } = await (await request.get("/sessions")).json();
    const sibling = scratchDir + "-old";
    mkdirSync(sibling, { recursive: true });
    const expectedSibling = realpathSync(sibling);
    const sid = await createAgySession(request, sibling, "hello sibling");

    await expect.poll(async () => {
      const d = await (await request.get("/sessions")).json();
      const row = d.sessions.find((s: any) => s.id === sid);
      return row ? [row.cwd, row.groupCwd ?? null] : null;
    }).toEqual([expectedSibling, null]);
    expect(await page.evaluate(([r, s]) => [(window as any).inScratch(r), (window as any).inScratch(s)], [scratchDir, sibling]))
      .toEqual([true, false]);
  });
});

test.describe("Folder menu", () => {
  const home = homedir();
  const cache = join(home, ".cache");
  const config = join(home, ".config");
  const local = join(home, ".local");
  const scratchSession = join(realpathSync(join(home, ".cache")), "claude-sdk-app", "e2e-scratch", "scratch-2026-01-01-abcdef");
  const row = (cwd: string, i: number) => ({
    id: `00000000-0000-4000-8000-00000000000${i}`, backend: "claude", pinned: false, title: `session ${i}`,
    lastModified: Date.now() - i, cwd, branch: null,
  });

  test("searches folders, picks Start from scratch, Enter and Escape in the box", async ({ page }) => {
    await page.goto("/");
    await expect.poll(() => page.evaluate<string>("state.scratchDir")).not.toBe("");
    const root = await page.evaluate<string>("state.scratchDir");
    const recent = Array.from({ length: 9 }, (_, i) => join(home, `recent-${i + 1}`));
    await page.route("**/sessions", async (route) => {
      const resp = await route.fetch();
      const body = await resp.json();
      body.favorites = [root, config];
      body.sessions = [row(cache, 1), row(config, 2), row(local, 3), row(scratchSession, 4), ...recent.map((p, i) => row(p, i + 5))];
      await route.fulfill({ response: resp, json: body });
    });
    await page.evaluate(() => (window as any).loadSessions());
    await expect.poll(() => page.evaluate<string>("state.home")).toBe(home);

    await page.locator("#projBtn").click();
    const pop = page.locator("#projPop");
    const box = pop.locator(".q");
    await expect(pop).toBeVisible();
    await expect(box).toBeFocused();
    await expect(pop.locator(".item").first()).toContainText("Start from scratch");
    await expect(pop.locator(".item").first()).toContainText("New empty folder for this session");
    await expect(pop.locator(`[data-path="${root}"]`)).toHaveCount(1);
    await expect(pop.locator(`[data-path="${config}"]`)).toHaveCount(1);
    await expect(pop.locator(".item")).toHaveCount(11); // scratch + 1 favorite + 8 recent + Open folder
    await expect(pop).not.toContainText("scratch-2026-01-01-abcdef");
    await expect(pop.locator("[data-browse]")).toContainText("Open folder");

    await box.fill("recent-9");
    await expect(pop).not.toContainText("Start from scratch");
    await expect(pop.locator(`[data-path="${recent[8]}"]`)).toBeVisible();
    await expect(pop.locator("[data-browse]")).toContainText("Open folder");

    await box.fill("zzzznomatch");
    await expect(pop.locator(".none")).toHaveText("No matching folder");
    await expect(pop.locator("[data-browse]")).toContainText("Open folder");

    await box.fill("");
    await pop.locator(".item").first().click();
    await expect(pop).toBeHidden();
    await expect(page.locator("#projBtn")).toContainText("Start from scratch");
    await expect.poll(() => page.evaluate<string>("state.cwd")).toBe(root);

    await page.evaluate(() => {
      (window as any).__keys = [];
      addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === "Escape") (window as any).__keys.push(e.key); });
    });
    await page.locator("#projBtn").click();
    await expect(pop.locator(`[data-path="${root}"] .tick`)).toHaveCount(1);
    await pop.locator(".q").fill("local");
    await pop.locator(".q").press("Enter");
    await expect(pop).toBeHidden();
    await expect(page.locator("#projBtn")).toContainText("local");
    await expect.poll(() => page.evaluate<string>("state.cwd")).toBe(realpathSync(local));

    await page.locator("#projBtn").click();
    await expect(pop.locator(".q")).toBeFocused();
    await pop.locator(".q").press("Escape");
    await expect(pop).toBeHidden();
    expect(await page.evaluate(() => (window as any).__keys)).toEqual([]);
  });

  test("hides Start from scratch when scratchDir is empty", async ({ page }) => {
    await page.route("**/sessions", async (route) => {
      const resp = await route.fetch();
      const body = await resp.json();
      body.scratchDir = "";
      await route.fulfill({ response: resp, json: body });
    });
    await page.goto("/");
    await expect.poll(() => page.evaluate<string>("state.home")).not.toBe("");
    await page.locator("#projBtn").click();
    const pop = page.locator("#projPop");
    await expect(pop).toBeVisible();
    await expect(pop).not.toContainText("Start from scratch");
    await expect(pop.locator("[data-browse]")).toContainText("Open folder");
  });
});
