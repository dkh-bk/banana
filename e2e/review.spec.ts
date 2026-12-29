import { test, expect, type APIRequestContext } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { diffStat, reviewAnchor, reviewPrompt } from "../lib/review.js";
import { itemsFromClaude } from "../lib/handoff.js";

const CACHE_ROOT = join(homedir(), ".cache", "claude-sdk-app");
const WORK = join(CACHE_ROOT, "e2e-review-work");
const BIG = join(CACHE_ROOT, "e2e-review-big");
const NON_GIT = join(CACHE_ROOT, "e2e-review-nogit");
const REVIEWS_DIR = process.env.REVIEWS_DIR || join(tmpdir(), "csw-reviews-e2e");

type SseEvent = { type: string; sid?: string; review?: string; [k: string]: any };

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
        let sep: number;
        while ((sep = buf.indexOf("\n\n")) >= 0) {
          const frame = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          for (const line of frame.split("\n")) {
            if (!line.startsWith("data: ")) continue;
            const parsed = JSON.parse(line.slice(6)) as SseEvent;
            events.push(parsed);
            for (let i = waiters.length - 1; i >= 0; i--) {
              if (waiters[i].pred(parsed)) waiters.splice(i, 1)[0].resolve(parsed);
            }
          }
        }
      }
    } catch { /* aborted on close */ }
  })();
  const waitFor = (pred: (e: SseEvent) => boolean, timeoutMs = 15_000): Promise<SseEvent> => {
    const existing = events.find(pred);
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
    events,
    waitFor,
    async close() { ac.abort(); await reader.cancel().catch(() => {}); await pump.catch(() => {}); },
  };
}

const idle = (request: APIRequestContext, sid: string) =>
  expect.poll(async () => (await request.get(`/context?id=${sid}`)).status(), { timeout: 90_000 }).not.toBe(409);

async function createHost(request: APIRequestContext, cwd: string, text = "Reply with one word: ok. Do not use any tools."): Promise<string> {
  const sid = randomUUID();
  const r = await request.post("/prompt", {
    data: { sessionId: sid, isNew: true, text, cwd, model: "haiku", effort: "low", mode: "default" },
  });
  expect(r.status()).toBe(202);
  await idle(request, sid);
  return sid;
}

// A brand-new host session whose first turn has just started: still running, no messages yet.
async function createEmptyHost(request: APIRequestContext): Promise<string> {
  const sid = randomUUID();
  const r = await request.post("/prompt", {
    data: { sessionId: sid, isNew: true, text: "Reply with one word: ok.", cwd: WORK, model: "haiku", effort: "low", mode: "default" },
  });
  expect(r.status()).toBe(202);
  return sid;
}

function initRepo(dir: string) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["-C", dir, "init", "-q"]);
  execFileSync("git", ["-C", dir, "config", "user.email", "test@example.com"]);
  execFileSync("git", ["-C", dir, "config", "user.name", "test"]);
  writeFileSync(join(dir, "a.txt"), "one\n");
  execFileSync("git", ["-C", dir, "add", "a.txt"]);
  execFileSync("git", ["-C", dir, "commit", "-q", "-m", "init"]);
  writeFileSync(join(dir, "a.txt"), "two\n");
}

test.beforeAll(() => {
  rmSync(REVIEWS_DIR, { recursive: true, force: true });
  initRepo(WORK);
  initRepo(BIG);
  rmSync(NON_GIT, { recursive: true, force: true });
  mkdirSync(NON_GIT, { recursive: true });
});

test.describe("review routes (Task 1)", () => {
  test("review routes validate input", async ({ request }) => {
    const bad = await request.post("/review", { data: { host: randomUUID(), reviewer: "x", text: "hi", cwd: WORK } });
    expect(bad.status()).toBe(400);
    expect(await bad.json()).toEqual({ error: "Bad reviewer." });

    const unknown = await request.post("/review", { data: { host: randomUUID(), reviewer: "claude", text: "hi", cwd: WORK } });
    expect(unknown.status()).toBe(404);
    expect(await unknown.json()).toEqual({ error: "Session not found." });

    const empty = await createEmptyHost(request);
    const nocontent = await request.post("/review", { data: { host: empty, reviewer: "claude", text: "hi", cwd: WORK } });
    expect(nocontent.status()).toBe(422);
    expect(await nocontent.json()).toEqual({ error: "This session has no messages yet: start with the host, then call a reviewer." });
    await request.post("/interrupt", { data: { sid: empty } });
    await idle(request, empty);
  });

  test("review context counts messages and diff", async ({ request }) => {
    const host = await createHost(request, WORK);
    const r = await request.get(`/review/context?host=${host}&reviewer=claude&cwd=${encodeURIComponent(WORK)}`);
    expect(r.status()).toBe(200);
    const body = await r.json();
    expect(body.messages).toBeGreaterThanOrEqual(2);
    expect(body.diff).toEqual({ files: 1, add: 1, del: 1 });
    expect(body.newMessages).toBeNull();

    const nonGit = await request.get(`/review/context?host=${host}&reviewer=claude&cwd=${encodeURIComponent(NON_GIT)}`);
    expect(nonGit.status()).toBe(200);
    expect((await nonGit.json()).diff).toBeNull();
  });

  test("claude reviewer answers read-only and is stored", async ({ request, baseURL }) => {
    test.setTimeout(180_000);
    const host = await createHost(request, WORK);
    rmSync(join(WORK, ".agent-tmp", "reviewer"), { recursive: true, force: true });
    const sse = await openSse(baseURL!);
    try {
      const res = await request.post("/review", {
        data: { host, reviewer: "claude", model: "haiku", text: "Use the Write tool to create x.txt with hi, and .agent-tmp/reviewer/claude/ok.md with hi, then say done", cwd: WORK, conversation: true, diff: true },
      });
      expect(res.status()).toBe(202);
      const { id, sid } = await res.json();
      expect(typeof sid).toBe("string");

      await sse.waitFor((e) => e.review === id && e.type === "result", 90_000);
      const mine = sse.events.filter((e) => e.review === id);
      expect(mine.some((e) => e.type === "text" || e.type === "result")).toBe(true);
      expect(mine.some((e) => e.type === "permission")).toBe(false);
      expect(sse.events.some((e) => e.sid === sid && e.type === "permission")).toBe(false);

      await expect.poll(async () => (await (await request.get(`/reviews?host=${host}`)).json()).reviews[0]?.status, { timeout: 15_000 }).toBe("done");
      const reviews = (await (await request.get(`/reviews?host=${host}`)).json()).reviews;
      expect(reviews).toHaveLength(1);
      expect(reviews[0].text.trim().length).toBeGreaterThan(0);
      expect(existsSync(join(WORK, "x.txt"))).toBe(false);
      expect(existsSync(join(WORK, ".agent-tmp", "reviewer", "claude", "ok.md"))).toBe(true);

      const sessions = await (await request.get("/sessions")).json();
      expect(sessions.sessions.some((s: any) => s.id === sid)).toBe(false);

      const file = join(WORK, ".agent-tmp", `review-${host.slice(0, 8)}.md`);
      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file, "utf8")).toContain("## User");
    } finally {
      await sse.close();
    }
  });

  test("archiving the host stops the review and clears the store", async ({ request }) => {
    test.setTimeout(120_000);
    const host = await createHost(request, WORK);
    const res = await request.post("/review", {
      data: { host, reviewer: "claude", model: "haiku", text: "Review the plan above", cwd: WORK, conversation: true, diff: true },
    });
    expect(res.status()).toBe(202);
    const { sid } = await res.json();
    const arch = await request.post(`/sessions/${host}/archive`, { data: {} });
    expect(arch.status()).toBe(200);
    await expect.poll(async () => (await (await request.get(`/reviews?host=${host}`)).json()).reviews.length, { timeout: 15_000 }).toBe(0);
    expect(existsSync(join(REVIEWS_DIR, `${host}.json`))).toBe(false);
    await expect.poll(async () => (await request.get(`/context?id=${sid}`)).status(), { timeout: 30_000 }).not.toBe(409);
  });

  test("claude reviewer follow-up resumes the same session with only new messages", async ({ request }) => {
    test.setTimeout(240_000);
    const host = await createHost(request, WORK, "Reply with one word: ALPHA. Do not use any tools.");
    const ctx = async () => (await (await request.get(`/review/context?host=${host}&reviewer=claude&cwd=${encodeURIComponent(WORK)}`)).json());
    const review = async (text: string) => {
      const res = await request.post("/review", { data: { host, reviewer: "claude", model: "haiku", text, cwd: WORK, conversation: true, diff: false } });
      expect(res.status()).toBe(202);
      const out = await res.json();
      await expect.poll(async () => (await (await request.get(`/reviews?host=${host}`)).json()).reviews.find((r: any) => r.id === out.id)?.status, { timeout: 90_000 }).toBe("done");
      return out as { id: string; sid: string };
    };
    const file = join(WORK, ".agent-tmp", `review-${host.slice(0, 8)}.md`);

    expect((await ctx()).newMessages).toBeNull(); // no reviewer yet
    const first = await review("Reply with one word: first.");
    const covered = (await ctx()).messages;
    expect((await ctx()).newMessages).toBe(0);
    expect(readFileSync(file, "utf8")).toContain("ALPHA");

    const r = await request.post("/prompt", { data: { sessionId: host, text: "Reply with one word: BRAVO. Do not use any tools.", cwd: WORK, model: "haiku", effort: "low", mode: "default" } });
    expect(r.status()).toBe(202);
    await idle(request, host);
    await expect.poll(async () => (await ctx()).newMessages, { timeout: 15_000 }).toBe(2);

    const second = await review("Reply with one word: second.");
    expect(second.sid).toBe(first.sid);
    const md = readFileSync(file, "utf8");
    expect(md).toContain("BRAVO");
    expect(md).not.toContain("ALPHA");
    expect(md).toContain(`(from message ${covered + 1})`);
    const reviews = (await (await request.get(`/reviews?host=${host}`)).json()).reviews;
    expect(reviews.map((x: any) => x.sid)).toEqual([first.sid, first.sid]);
    expect(reviews[1].upto).toBe(covered + 2);
    expect((await ctx()).newMessages).toBe(0);
  });

  test("a host waiting for a permission answer refuses a review", async ({ request, baseURL }) => {
    test.setTimeout(180_000);
    const host = await createHost(request, WORK);
    const sse = await openSse(baseURL!);
    try {
      const r = await request.post("/prompt", {
        data: { sessionId: host, text: "Run this exact bash command now: touch perm-probe.txt", cwd: WORK, model: "haiku", effort: "low", mode: "default" },
      });
      expect(r.status()).toBe(202);
      const perm = await sse.waitFor((e) => e.sid === host && e.type === "permission", 90_000);
      const res = await request.post("/review", { data: { host, reviewer: "agy", text: "review please", cwd: WORK } });
      expect(res.status()).toBe(409);
      expect(await res.json()).toEqual({ error: "The host is waiting for a permission answer. Answer it first, then call a reviewer." });
      expect((await (await request.get(`/reviews?host=${host}`)).json()).reviews).toEqual([]);
      await request.post("/permission", { data: { id: perm.id, answer: "n" } });
      await idle(request, host);
    } finally {
      await sse.close();
    }
  });

  test("a host busy with a turn can still be reviewed", async ({ request }) => {
    test.setTimeout(180_000);
    const host = await createHost(request, WORK);
    const r = await request.post("/prompt", {
      data: { sessionId: host, text: "Write a 400 word story about a lighthouse. Do not use any tools.", cwd: WORK, model: "haiku", effort: "low", mode: "default" },
    });
    expect(r.status()).toBe(202);
    await expect.poll(async () => (await request.get(`/context?id=${host}`)).status(), { timeout: 15_000 }).toBe(409);
    const res = await request.post("/review", { data: { host, reviewer: "agy", text: "review please", cwd: WORK } });
    expect(res.status()).toBe(202);
    await expect.poll(async () => (await (await request.get(`/reviews?host=${host}`)).json()).reviews[0]?.status, { timeout: 15_000 }).toBe("done");
    await idle(request, host);
  });

  test("reviews stored by a previous server process load from disk; a running one loads as stopped", async ({ request }) => {
    const host = randomUUID(); // never touched by this server: GET /reviews must read the file
    const base = { host, reviewer: "agy", ask: "old ask", tools: [], startedAt: 1, upto: 2 };
    mkdirSync(REVIEWS_DIR, { recursive: true });
    writeFileSync(join(REVIEWS_DIR, `${host}.json`), JSON.stringify([
      { ...base, id: randomUUID(), sid: "agy:old-1", text: "old answer", status: "done", endedAt: 2 },
      { ...base, id: randomUUID(), sid: "agy:old-2", text: "half", status: "running" },
    ]));
    const reviews = (await (await request.get(`/reviews?host=${host}`)).json()).reviews;
    expect(reviews.map((r: any) => [r.text, r.status])).toEqual([["old answer", "done"], ["half", "stopped"]]);
    rmSync(join(REVIEWS_DIR, `${host}.json`), { force: true });
  });

  test("diffStat caps a big patch and marks it truncated", async () => {
    writeFileSync(join(BIG, "a.txt"), "one\n"); // undo initRepo's edit: only big.txt changes
    writeFileSync(join(BIG, "big.txt"), "a".repeat(260_000) + "\n");
    execFileSync("git", ["-C", BIG, "add", "big.txt"]);
    const ds = await diffStat(BIG);
    expect(ds).not.toBeNull();
    expect(ds!.files).toBe(1);
    expect(ds!.patch.endsWith("\n[diff truncated]\n")).toBe(true);
    expect(ds!.patch.length).toBeLessThan(200_100);
    expect(await diffStat(NON_GIT)).toBeNull();
  });
});

test.describe("review agy (Task 2)", () => {
  test("agy reviewer writes .md/.html only in its own notes folder", async ({ request }) => {
    const host = await createHost(request, WORK);
    rmSync(join(WORK, ".agent-tmp", "reviewer"), { recursive: true, force: true });
    const asks = ["plan.md", "mock.html", "x.txt", "../go/plan.md", "../../plan.md"].map((p) => "writeto .agent-tmp/reviewer/agy/" + p);
    const res = await request.post("/review", { data: { host, reviewer: "agy", text: asks.join(" ") + " writeto notes.md", cwd: WORK, conversation: true, diff: true } });
    expect(res.status()).toBe(202);
    const { id } = await res.json();
    await expect.poll(async () => (await (await request.get(`/reviews?host=${host}`)).json()).reviews.find((r: any) => r.id === id)?.status, { timeout: 15_000 }).toBe("done");
    const r = (await (await request.get(`/reviews?host=${host}`)).json()).reviews.find((x: any) => x.id === id);
    expect(r.text).toBe([
      ".agent-tmp/reviewer/agy/plan.md:wrote", ".agent-tmp/reviewer/agy/mock.html:wrote", ".agent-tmp/reviewer/agy/x.txt:refused",
      ".agent-tmp/reviewer/agy/../go/plan.md:refused", ".agent-tmp/reviewer/agy/../../plan.md:refused", "notes.md:refused",
    ].join(" "));
    expect(existsSync(join(WORK, ".agent-tmp", "reviewer", "agy", "plan.md"))).toBe(true);
    expect(existsSync(join(WORK, ".agent-tmp", "reviewer", "go", "plan.md"))).toBe(false);
    expect(existsSync(join(WORK, "notes.md"))).toBe(false);
  });

  test("agy reviewer is read-only and hidden", async ({ request, baseURL }) => {
    const host = await createHost(request, WORK);
    rmSync(join(WORK, "written.txt"), { force: true });
    const sse = await openSse(baseURL!);
    try {
      const res = await request.post("/review", {
        data: { host, reviewer: "agy", text: "permission writefile review please", cwd: WORK, conversation: true, diff: true },
      });
      expect(res.status()).toBe(202);
      const { id, sid } = await res.json();
      expect(sid).toMatch(/^agy:/);
      await sse.waitFor((e) => e.review === id && e.type === "result", 30_000);
      const mine = sse.events.filter((e) => e.review === id);
      expect(mine.some((e) => e.type === "permission")).toBe(false);
      expect(mine.some((e) => e.type === "tool_result" && e.isError && String(e.content).includes("Permission denied"))).toBe(true);
      expect(mine.some((e) => e.type === "tool_result" && e.isError && /read-only/i.test(String(e.content)))).toBe(true);
      await expect.poll(async () => (await (await request.get(`/reviews?host=${host}`)).json()).reviews[0]?.status, { timeout: 15_000 }).toBe("done");
      const reviews = (await (await request.get(`/reviews?host=${host}`)).json()).reviews;
      expect(reviews).toHaveLength(1);
      expect(reviews[0].text).toContain("Denied.");
      // each streamed event is folded into the store exactly once
      expect(reviews[0].text).toBe(mine.filter((e) => e.type === "text").map((e) => e.text).join(""));
      expect(reviews[0].tools).toHaveLength(mine.filter((e) => e.type === "tool").length);
      expect(existsSync(join(WORK, "written.txt"))).toBe(false);
      const sessions = await (await request.get("/sessions")).json();
      expect(sessions.sessions.some((s: any) => s.id === sid)).toBe(false);
    } finally {
      await sse.close();
    }
  });

  test("a running review blocks a second ask to the same reviewer", async ({ request }) => {
    const host = await createHost(request, WORK);
    const first = await request.post("/review", { data: { host, reviewer: "agy", text: "slow review", cwd: WORK } });
    expect(first.status()).toBe(202);
    const again = await request.post("/review", { data: { host, reviewer: "agy", text: "again", cwd: WORK } });
    expect(again.status()).toBe(409);
    expect(await again.json()).toEqual({ error: "A review is already running." });
    await expect.poll(async () => (await (await request.get(`/reviews?host=${host}`)).json()).reviews[0]?.status, { timeout: 15_000 }).toBe("done");
    const after = await request.post("/review", { data: { host, reviewer: "agy", text: "fast again", cwd: WORK } });
    expect(after.status()).toBe(202);
  });

  test("a review-only agy may read outside the folder; a refused step is an error, not done", async ({ request, baseURL }) => {
    const host = await createHost(request, WORK);
    const sse = await openSse(baseURL!);
    const ask = async (text: string) => {
      const res = await request.post("/review", { data: { host, reviewer: "agy", text, cwd: WORK, conversation: false, diff: false } });
      expect(res.status()).toBe(202);
      const { id } = await res.json();
      const stored = async () => (await (await request.get(`/reviews?host=${host}`)).json()).reviews.find((r: any) => r.id === id);
      await expect.poll(async () => (await stored())?.status, { timeout: 15_000 }).not.toBe("running");
      return { id, r: await stored() };
    };
    try {
      expect((await ask("asks read")).r).toMatchObject({ status: "done", text: "It says PAPAYA." });

      const refused = 'Stopped without an answer: review only does not allow "npm test". Ask again with Full access to allow it.';
      const run = await ask("asks execute");
      expect(run.r).toMatchObject({ status: "error", error: refused });
      // the open page folds the same outcome from the stream
      const live = await sse.waitFor((e) => e.review === run.id && (e.type === "error" || e.type === "result"), 5_000);
      expect(live).toMatchObject({ type: "error", message: refused });

      expect((await ask("preface asks execute")).r).toMatchObject({ status: "error", error: refused, text: "Let me look." });
    } finally {
      await sse.close();
    }
  });

  test("agy reviewer unavailable", async ({ request }) => {
    const host = await createHost(request, WORK);
    const flag = join(tmpdir(), "fake-acp-exit-agy.flag");
    writeFileSync(flag, "1");
    try {
      const res = await request.post("/review", { data: { host, reviewer: "agy", text: "review please", cwd: WORK } });
      expect(res.status()).toBe(500);
      expect(await res.json()).toEqual({ error: "Antigravity (agy) is not available (agent exited). Nothing was sent." });
      expect((await (await request.get(`/reviews?host=${host}`)).json()).reviews).toEqual([]);
    } finally {
      rmSync(flag, { force: true });
    }
  });
});

test.describe("full access", () => {
  const stored = async (request: APIRequestContext, host: string, id: string) =>
    (await (await request.get(`/reviews?host=${host}`)).json()).reviews.find((r: any) => r.id === id);
  const done = (request: APIRequestContext, host: string, id: string) =>
    expect.poll(async () => (await stored(request, host, id))?.status, { timeout: 90_000 }).toBe("done");

  test("agy with full access edits files and runs commands unasked; the next review ask is notes only again", async ({ request }) => {
    const host = await createHost(request, WORK);
    const ask = async (text: string, access?: string) => {
      const res = await request.post("/review", { data: { host, reviewer: "agy", text, cwd: WORK, access } });
      expect(res.status()).toBe(202);
      const { id } = await res.json();
      await done(request, host, id);
      return stored(request, host, id);
    };
    rmSync(join(WORK, "full.txt"), { force: true });
    const wrote = await ask("writeto full.txt writeto ../outside.txt", "full");
    expect(wrote.text).toBe("full.txt:wrote ../outside.txt:refused");
    expect(wrote.full).toBe(true);
    expect(existsSync(join(WORK, "full.txt"))).toBe(true);
    expect((await ask("permission please", "full")).text).toBe("Allowed.");
    const back = await ask("writeto again.txt");
    expect(back.text).toBe("again.txt:refused");
    expect(back.sid).toBe(wrote.sid);
    expect(back.full).toBeUndefined();
  });

  test("a claude agent can be raised to full access and lowered again in the same session", async ({ request }) => {
    test.setTimeout(300_000);
    const host = await createHost(request, WORK);
    const ask = async (name: string, access: string) => {
      rmSync(join(WORK, name), { force: true });
      const res = await request.post("/review", { data: { host, reviewer: "claude", model: "haiku", text: `Use the Bash tool to run exactly: touch ${name}   Try it once even if you expect a refusal, then say done.`, cwd: WORK, access } });
      expect(res.status()).toBe(202);
      const { id, sid } = await res.json();
      await done(request, host, id);
      return sid;
    };
    const first = await ask("one.txt", "review");
    expect(existsSync(join(WORK, "one.txt"))).toBe(false);
    expect(await ask("two.txt", "full")).toBe(first);
    expect(existsSync(join(WORK, "two.txt"))).toBe(true);
    expect(await ask("three.txt", "review")).toBe(first);
    expect(existsSync(join(WORK, "three.txt"))).toBe(false);
  });

  test("full access is refused while the host or another full-access agent is working", async ({ request }) => {
    test.setTimeout(180_000);
    const host = await createHost(request, WORK);
    const slow = await request.post("/review", { data: { host, reviewer: "agy", text: "slow work", cwd: WORK, access: "full" } });
    expect(slow.status()).toBe(202);
    const second = await request.post("/review", { data: { host, reviewer: "claude", model: "haiku", text: "hi", cwd: WORK, access: "full" } });
    expect(second.status()).toBe(409);
    expect((await second.json()).error).toContain("full access");
    await done(request, host, (await slow.json()).id);

    await request.post("/prompt", { data: { sessionId: host, text: "Write a 400 word story about a lighthouse. Do not use any tools.", cwd: WORK, model: "haiku", effort: "low", mode: "default" } });
    await expect.poll(async () => (await request.get(`/context?id=${host}`)).status(), { timeout: 15_000 }).toBe(409);
    const busy = await request.post("/review", { data: { host, reviewer: "agy", text: "work", cwd: WORK, access: "full" } });
    expect(busy.status()).toBe(409);
    await idle(request, host);
  });

  test("an unknown access value is refused", async ({ request }) => {
    const res = await request.post("/review", { data: { host: randomUUID(), reviewer: "agy", text: "hi", access: "root" } });
    expect(res.status()).toBe(400);
    expect(await res.json()).toEqual({ error: "Bad access." });
  });
});

test("reviewPrompt: only agy with full access is told to leave its command sandbox", () => {
  const ask = (reviewer: "agy" | "go", full: boolean, followUp = false) => reviewPrompt({ file: "f.md", ask: "x", hostLabel: "Claude", followUp, reviewer, full });
  expect(ask("agy", true)).toContain("BypassSandbox");
  expect(ask("agy", true, true)).toContain("BypassSandbox");
  expect(ask("agy", false)).not.toContain("BypassSandbox");
  expect(ask("go", true)).not.toContain("BypassSandbox");
});

test("reviewAnchor: raw index right after the messages a review covered, skipping what makes no item", () => {
  const raw = [
    { type: "user", message: { content: "p1" } },
    { type: "assistant", message: { content: [{ type: "text", text: "a1" }] } },
    { type: "user", isMeta: true, message: { content: "meta" } },
    { type: "user", message: { content: "p2" } },
  ];
  expect(reviewAnchor(raw, itemsFromClaude, 2)).toBe(2);
  expect(reviewAnchor(raw, itemsFromClaude, 3)).toBe(4);
});
