import { test, expect, type APIRequestContext } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { itemsFromClaude, itemsFromAcp, handoffMarkdown, handoffPrompt } from "../lib/handoff.js";

const CACHE_ROOT = join(homedir(), ".cache", "claude-sdk-app");
const WORK_DIR = join(CACHE_ROOT, "e2e-handoff-work");

test.describe("handoff unit", () => {
  test("itemsFromClaude keeps text, one line per tool, marks errors", () => {
    const msgs = [
      { type: "user", uuid: "u1", message: { content: "Fix the checkout test" } },
      {
        type: "assistant",
        uuid: "a1",
        message: {
          content: [
            { type: "thinking", thinking: "private thought" },
            { type: "text", text: "Found it." },
            { type: "tool_use", id: "t1", name: "Bash", input: { command: "npm test" } },
          ],
        },
      },
      {
        type: "user",
        uuid: "u2",
        message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: "failed" }] },
      },
      { type: "user", uuid: "u3", message: { content: "<system-reminder>never export this</system-reminder>" } },
    ];
    const items = itemsFromClaude(msgs);
    expect(items).toEqual([
      { role: "user", text: "Fix the checkout test" },
      { role: "assistant", text: "Found it." },
      { tool: "Bash", arg: "npm test", error: true },
    ]);
    expect(JSON.stringify(items)).not.toContain("never export this");
    expect(JSON.stringify(items)).not.toContain("private thought");

    expect(itemsFromClaude([{ type: "user", message: { content: "<system-reminder>note</system-reminder>Do the thing" } }]))
      .toEqual([{ role: "user", text: "Do the thing" }]);
  });

  test("itemsFromClaude keeps the compact summary apart and skips meta messages", () => {
    const items = itemsFromClaude([
      { type: "user", message: { content: "Earlier conversation summary" }, isCompactSummary: true },
      { type: "user", message: { content: "meta message" }, isMeta: true },
      { type: "user", message: { content: "Real prompt" } },
    ]);
    // the transcript only holds what came after the compaction, so the summary is all that is left of the rest
    expect(items).toEqual([{ summary: "Earlier conversation summary" }, { role: "user", text: "Real prompt" }]);
    const md = handoffMarkdown({ title: "t", env: "claude", id: "x", cwd: "/p", at: new Date() }, items);
    expect(md).toContain("## Summary of the earlier conversation\nEarlier conversation summary\n\n## User\nReal prompt");
    expect(md).toContain("· 1 messages");
  });

  test("itemsFromAcp maps user/text/tool/tool_result and drops thinking", () => {
    const events = [
      { type: "user", text: "hello" },
      { type: "thinking", text: "secret thinking" },
      { type: "text", text: "Hi there" },
      { type: "tool", id: "tc-1", name: "write_file hello.txt", input: { path: "hello.txt" } },
      { type: "tool_result", id: "tc-1", content: "ok", isError: false },
      { type: "tool", id: "tc-2", name: "run_command", input: { command: "npm test" } },
      { type: "tool_result", id: "tc-2", content: "fail", isError: true },
    ];
    const items = itemsFromAcp(events);
    expect(items).toEqual([
      { role: "user", text: "hello" },
      { role: "assistant", text: "Hi there" },
      { tool: "write_file hello.txt", arg: "hello.txt", error: false },
      { tool: "run_command", arg: "npm test", error: true },
    ]);
    expect(JSON.stringify(items)).not.toContain("secret thinking");
  });

  test("handoffMarkdown renders header and sections", () => {
    const events = [
      { type: "user", text: "The shipping method resets" },
      { type: "thinking", text: "hidden thinking" },
      { type: "text", text: "Found it." },
      { type: "tool", id: "t1", name: "Bash", input: { command: "npm test" } },
      { type: "tool_result", id: "t1", content: "failed", isError: true },
    ];
    const md = handoffMarkdown(
      { title: "Fix checkout", env: "agy", id: "agy:12345678-abcd", cwd: "/home/user/proj", at: new Date(2026, 11, 21, 14, 5) },
      itemsFromAcp(events),
    );
    expect(md).toContain("# Handoff: Fix checkout");
    expect(md).toContain("Source: Antigravity (agy) session agy:12345678-abcd · folder /home/user/proj");
    expect(md).toContain("Exported: 2026-12-21 14:05 · 2 messages");
    expect(md).toContain("## User\nThe shipping method resets");
    expect(md).toContain("## Assistant\nFound it.");
    expect(md).toContain("- Tool: Bash npm test → error");
    expect(md).not.toContain("hidden thinking");
  });

  test("handoffPrompt equals the exact prompt string", () => {
    expect(handoffPrompt(".agent-tmp/handoff-3f2a7f9c.md", "claude")).toBe(
      "Read `.agent-tmp/handoff-3f2a7f9c.md`: it is the transcript of a previous session in this folder (Claude). Continue the work from where it stopped. Start with a short summary of the state and the next step.",
    );
  });
});

async function createAgySession(
  request: APIRequestContext,
  cwd: string,
  text: string,
): Promise<{ sid: string }> {
  const r = await request.post("/prompt", {
    data: { backend: "agy", isNew: true, sessionId: crypto.randomUUID(), text, cwd },
  });
  expect(r.status()).toBe(202);
  const { sessionId } = await r.json();
  for (let i = 0; i < 60; i++) {
    const gr = await request.get(`/sessions/${encodeURIComponent(sessionId)}?cwd=${encodeURIComponent(cwd)}`);
    if (gr.status() === 200) return { sid: sessionId as string };
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error(`ACP session ${sessionId} did not become readable`);
}

test.beforeAll(() => {
  mkdirSync(WORK_DIR, { recursive: true });
  rmSync(join(WORK_DIR, ".agent-tmp"), { recursive: true, force: true });
});

test.describe("POST /sessions/:id/handoff (fake agent)", () => {
  test("exports an agy session to a handoff markdown file", async ({ request }) => {
    const { sid } = await createAgySession(request, WORK_DIR, "handoff source prompt");

    const res = await request.post(`/sessions/${encodeURIComponent(sid)}/handoff`, {
      data: { to: "claude", title: "Fix checkout" },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    const native = sid.slice(sid.indexOf(":") + 1);
    expect(body.file).toBe(`.agent-tmp/handoff-${native.slice(0, 8)}.md`);
    expect(body.cwd).toBe(WORK_DIR);
    expect(body.count).toBe(2);
    expect(body.prompt.startsWith("Read `.agent-tmp/handoff-")).toBe(true);
    expect(body.prompt).toContain("(Antigravity (agy))");

    const filePath = join(WORK_DIR, body.file);
    expect(existsSync(filePath)).toBe(true);
    const md = readFileSync(filePath, "utf8");
    expect(md).toContain("# Handoff: Fix checkout");
    expect(md).toContain(`Source: Antigravity (agy) session ${sid}`);
    expect(md).toContain("handoff source prompt");
  });

  test("rejects the source env and unknown targets with 400", async ({ request }) => {
    const { sid } = await createAgySession(request, WORK_DIR, "target check source");

    const same = await request.post(`/sessions/${encodeURIComponent(sid)}/handoff`, { data: { to: "agy" } });
    expect(same.status()).toBe(400);
    expect(await same.json()).toEqual({ error: "Bad target." });

    const bad = await request.post(`/sessions/${encodeURIComponent(sid)}/handoff`, { data: { to: "nope" } });
    expect(bad.status()).toBe(400);
    expect(await bad.json()).toEqual({ error: "Bad target." });
  });

  test("unknown Claude session returns 404", async ({ request }) => {
    const res = await request.post("/sessions/00000000-0000-4000-8000-000000000000/handoff", {
      data: { to: "agy" },
    });
    expect(res.status()).toBe(404);
    expect(await res.json()).toEqual({ error: "Session not found." });
  });

  test("a cwd outside home is rejected with 400", async ({ request }) => {
    const res = await request.post("/sessions/agy:11111111-1111-4111-8111-111111111111/handoff", {
      data: { to: "claude", cwd: "/etc" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/home directory/i);
  });

  test("a running source session returns 409 and writes no file", async ({ request }) => {
    const { sid } = await createAgySession(request, WORK_DIR, "running source init");

    const runRes = await request.post("/prompt", {
      data: { sessionId: sid, text: "slow turn", cwd: WORK_DIR, mode: "default" },
    });
    expect(runRes.status()).toBe(202);
    let running = false;
    for (let i = 0; i < 60; i++) {
      const gr = await request.get(`/sessions/${encodeURIComponent(sid)}?cwd=${encodeURIComponent(WORK_DIR)}`);
      if (gr.status() === 409) { running = true; break; }
      await new Promise((res) => setTimeout(res, 100));
    }
    expect(running).toBe(true);

    const res = await request.post(`/sessions/${encodeURIComponent(sid)}/handoff`, { data: { to: "claude" } });
    expect(res.status()).toBe(409);
    expect(await res.json()).toEqual({ error: "This session is running a turn." });

    const native = sid.slice(sid.indexOf(":") + 1);
    expect(existsSync(join(WORK_DIR, ".agent-tmp", `handoff-${native.slice(0, 8)}.md`))).toBe(false);

    await request.post("/interrupt", { data: { sid } });
    for (let i = 0; i < 60; i++) {
      const gr = await request.get(`/sessions/${encodeURIComponent(sid)}?cwd=${encodeURIComponent(WORK_DIR)}`);
      if (gr.status() === 200) break;
      await new Promise((res) => setTimeout(res, 100));
    }
  });
});
