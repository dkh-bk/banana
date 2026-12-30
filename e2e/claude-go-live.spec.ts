import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { logTestSession } from "../lib/e2e-log.js";
import { expandedSteps } from "./expanded-steps.js";

test.use(expandedSteps);

const GO_DIR = process.env.GO_SESSIONS_DIR ?? join(tmpdir(), "csw-go-sessions-e2e");
const PROJECT_DIR = join(homedir(), ".claude", "projects", "-e2e-sandbox-go-live");
const CWD = process.cwd();

type SseEvent = { type: string; [k: string]: any };

async function openSse(baseURL: string) {
  const ac = new AbortController();
  const res = await fetch(`${baseURL}/events`, { signal: ac.signal });
  if (!res.ok || !res.body) throw new Error(`SSE connect failed: ${res.status}`);
  const events: SseEvent[] = [];
  const waiters: { pred: (e: SseEvent) => boolean; resolve: (e: SseEvent) => void }[] = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const pump = (async () => {
    let buf = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const frame = buf.slice(0, i);
          buf = buf.slice(i + 2);
          for (const line of frame.split("\n")) {
            if (!line.startsWith("data: ")) continue;
            const parsed = JSON.parse(line.slice(6)) as SseEvent;
            events.push(parsed);
            for (let j = waiters.length - 1; j >= 0; j--) {
              if (waiters[j].pred(parsed)) waiters.splice(j, 1)[0].resolve(parsed);
            }
          }
        }
      }
    } catch { /* aborted on close */ }
  })();
  const mark = () => events.length;
  const waitFor = (pred: (e: SseEvent) => boolean, from = 0, timeoutMs = 15_000): Promise<SseEvent> => {
    const existing = events.slice(from).find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.findIndex((w) => w.resolve === onMatch);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for SSE event. Captured: ${JSON.stringify(events.slice(-10))}`));
      }, timeoutMs);
      const onMatch = (e: SseEvent) => { clearTimeout(timer); resolve(e); };
      waiters.push({ pred, resolve: onMatch });
    });
  };
  await waitFor((e) => e.type === "synced");
  return {
    mark,
    waitFor,
    async close() { ac.abort(); await reader.cancel().catch(() => {}); await pump.catch(() => {}); },
  };
}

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

// Folders start closed on the home view; open the one holding this session.
const openFolderOf = (page: Page, sid: string) =>
  page.locator(`.s[data-id="${sid}"]`).evaluate((el) => (el.closest("details")!.open = true));

test.describe("claude-go live", () => {
  test.beforeAll(() => {
    mkdirSync(GO_DIR, { recursive: true });
    mkdirSync(PROJECT_DIR, { recursive: true });
  });
  test.afterAll(() => { rmSync(PROJECT_DIR, { recursive: true, force: true }); });

  test("claude-go pid file shows in external with go tag", async ({ baseURL }) => {
    const sse = await openSse(baseURL!);
    const sid = randomUUID();
    const file = join(GO_DIR, `${process.pid}.json`);
    try {
      const from = sse.mark();
      writeFileSync(file, JSON.stringify({ pid: process.pid, sessionId: sid, status: "busy", startedAt: 1797579670204 }));
      const ev = await sse.waitFor((e) => e.type === "external" && e.sessions?.[sid]?.status === "busy" && e.go?.[sid] === 1797579670204, from);
      expect(ev.sessions[sid]).toMatchObject({ status: "busy", app: "other" });
      expect(ev.go[sid]).toBe(1797579670204);
      const gone = sse.mark();
      unlinkSync(file);
      await sse.waitFor((e) => e.type === "external" && !(sid in (e.sessions ?? {})) && !(sid in (e.go ?? {})), gone);
    } finally {
      try { unlinkSync(file); } catch {}
      await sse.close();
    }
  });

  test("session route returns lines after n", async ({ request }) => {
    const sid = randomUUID();
    logTestSession(sid);
    const add = makeTranscript(sid, CWD);
    const file = join(PROJECT_DIR, `${sid}.jsonl`);
    const lines = [
      add("user", { role: "user", content: "hello" }),
      add("assistant", { role: "assistant", model: "deepseek-v4.1-flash", content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } }] }),
      add("user", { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "out", is_error: false }] }),
    ];
    writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    try {
      let r = await request.get(`/sessions/${sid}?after=1`);
      expect(r.status()).toBe(200);
      let j = await r.json();
      expect(j.items).toHaveLength(2);
      expect(j.total).toBe(3);
      expect(j.start).toBe(1);
      r = await request.get(`/sessions/${sid}?after=99`);
      j = await r.json();
      expect(j.items).toHaveLength(0);
      expect(j.start).toBe(3);
      const line4 = add("assistant", { role: "assistant", model: "deepseek-v4.1-flash", content: [{ type: "text", text: "line 4" }] });
      appendFileSync(file, JSON.stringify(line4) + "\n");
      r = await request.get(`/sessions/${sid}?after=3`);
      j = await r.json();
      expect(j.items).toHaveLength(1);
      expect(j.total).toBe(4);
      expect(j.start).toBe(3);
    } finally {
      rmSync(file, { force: true });
    }
  });

  test("go row shows the claude-go pill and the open view follows the file", async ({ page }) => {
    const sid = randomUUID();
    logTestSession(sid);
    const add = makeTranscript(sid, CWD);
    const file = join(PROJECT_DIR, `${sid}.jsonl`);
    const pidFile = join(GO_DIR, `${process.pid}.json`);
    const lines = [
      add("user", { role: "user", content: "hello" }),
      add("assistant", { role: "assistant", model: "deepseek-v4.1-flash", content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } }] }),
      add("user", { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "out", is_error: false }] }),
    ];
    writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    writeFileSync(pidFile, JSON.stringify({ pid: process.pid, sessionId: sid, status: "busy", startedAt: Date.now() }));
    try {
      await page.goto("/");
      await page.locator('#envSwitch .env-btn[data-env="go"]').click();
      await expect(page.locator('#envSwitch .env-btn[data-env="go"]')).toHaveAttribute("aria-checked", "true");
      const row = page.locator(`.s[data-id="${sid}"]`);
      await expect(row).toHaveClass(/\bgo\b/);
      await expect(row).toHaveClass(/\bextbusy\b/);
      await openFolderOf(page, sid);
      await row.click();
      const note = page.locator("#extNote");
      await expect(note).toContainText("Running in claude-go");
      await expect(page.locator("#send")).toBeDisabled();
      appendFileSync(file, JSON.stringify(add("assistant", { role: "assistant", model: "deepseek-v4.1-flash", content: [{ type: "text", text: "live line 4" }] })) + "\n");
      await expect(page.getByText("live line 4")).toBeVisible({ timeout: 5000 });
      appendFileSync(file, JSON.stringify(add("assistant", { role: "assistant", model: "deepseek-v4.1-flash", content: [{ type: "tool_use", id: "toolu_live", name: "Bash", input: { command: "echo live" } }] })) + "\n");
      await expect(page.locator("#wrap .tool.running")).toHaveCount(1);
      appendFileSync(file, JSON.stringify(add("user", { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_live", content: "live output", is_error: false }] })) + "\n");
      await expect(page.locator("#wrap .tool.running")).toHaveCount(0);
      unlinkSync(pidFile);
      await expect(note).toContainText("claude-go finished", { timeout: 35000 });
      await expect(page.locator("#send")).toBeEnabled();
    } finally {
      try { unlinkSync(pidFile); } catch {}
      rmSync(file, { force: true });
    }
  });

  test("a tick in flight does not append into the newly opened session", async ({ page }) => {
    const a = randomUUID(), b = randomUUID();
    logTestSession(a);
    logTestSession(b);
    const addA = makeTranscript(a, CWD), addB = makeTranscript(b, CWD);
    const fileA = join(PROJECT_DIR, `${a}.jsonl`), fileB = join(PROJECT_DIR, `${b}.jsonl`);
    const pidFile = join(GO_DIR, `${process.pid}.json`);
    writeFileSync(fileA, JSON.stringify(addA("user", { role: "user", content: "session A" })) + "\n");
    writeFileSync(fileB, JSON.stringify(addB("user", { role: "user", content: "session B" })) + "\n");
    writeFileSync(pidFile, JSON.stringify({ pid: process.pid, sessionId: a, status: "busy", startedAt: Date.now() }));
    await page.route((url) => url.pathname === `/sessions/${a}` && url.searchParams.has("after"), async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    try {
      await page.goto("/");
      const rowA = page.locator(`.s[data-id="${a}"]`);
      await expect(rowA).toHaveClass(/\bgo\b/);
      const reqP = page.waitForRequest((r) => r.url().includes(`/sessions/${a}?after=`));
      await openFolderOf(page, a);
      await rowA.click();
      await expect(page.locator("#extNote")).toContainText("Running in claude-go");
      appendFileSync(fileA, JSON.stringify(addA("assistant", { role: "assistant", model: "deepseek-v4.1-flash", content: [{ type: "text", text: "live line 4" }] })) + "\n");
      await reqP;
      const respP = page.waitForResponse((r) => r.url().includes(`/sessions/${a}?after=`));
      await page.locator(`.s[data-id="${b}"]`).click();
      await respP;
      await page.waitForTimeout(500);
      await expect(page.locator("#wrap")).toContainText("session B");
      await expect(page.locator("#wrap")).not.toContainText("live line 4");
      await expect(page.locator("#extNote")).toBeHidden();
    } finally {
      try { unlinkSync(pidFile); } catch {}
      rmSync(fileA, { force: true });
      rmSync(fileB, { force: true });
    }
  });
});
