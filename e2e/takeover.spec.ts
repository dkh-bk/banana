import { test, expect, type APIRequestContext } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const PIDS_DIR = join(homedir(), ".claude", "sessions");
const SANDBOX = join(import.meta.dirname, "..", "e2e-sandbox");
const PROJECTS_DIR = join(homedir(), ".claude", "projects");
const EXTERNAL_409 = "This session is open elsewhere (CLI / another app). Take it over or close it there first.";

type FakeOpts = { sessionId?: string; entrypoint?: string; status?: "idle" | "busy" | "waiting"; ignoreTerm?: boolean };
type Fake = { child: ChildProcess; pid: number; sessionId: string; file: string; group: boolean };
type Seeded = { sessionId: string; file: string };

const spawned: Fake[] = [];
const seeded: Seeded[] = [];
const exited = (c: ChildProcess) => c.exitCode !== null || c.signalCode !== null;

function procStartOf(pid: number): number | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const v = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    return v ? Number(v) : undefined;
  } catch {
    return undefined;
  }
}

async function waitFor(fn: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("condition was not met in time");
}

async function fakeCli(opts: FakeOpts = {}): Promise<Fake> {
  const child = opts.ignoreTerm
    ? spawn("sh", ["-c", 'trap "" TERM; sleep 120'], { stdio: "ignore", detached: true })
    : spawn("sleep", ["120"], { stdio: "ignore" });
  const pid = child.pid!;
  await waitFor(() => procStartOf(pid) !== undefined);
  if (opts.ignoreTerm) {
    // Wait until sh has installed the SIGTERM ignore before a test can signal it.
    await waitFor(() => {
      try {
        const m = /^SigIgn:\s*([0-9a-f]+)/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"));
        return !!m && (BigInt("0x" + m[1]) & (1n << 14n)) !== 0n;
      } catch {
        return false;
      }
    });
  }
  const procStart = procStartOf(pid);
  const sessionId = opts.sessionId ?? randomUUID();
  const file = join(PIDS_DIR, `${pid}.json`);
  writeFileSync(file, JSON.stringify({
    pid,
    sessionId,
    entrypoint: opts.entrypoint ?? "cli",
    status: opts.status ?? "idle",
    kind: "interactive",
    procStart,
  }));
  const fake = { child, pid, sessionId, file, group: !!opts.ignoreTerm };
  spawned.push(fake);
  return fake;
}

function seedSession(): Seeded {
  mkdirSync(SANDBOX, { recursive: true });
  const sessionId = randomUUID();
  const userUuid = randomUUID(), assistantUuid = randomUUID();
  const now = new Date().toISOString();
  const dir = join(PROJECTS_DIR, SANDBOX.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${sessionId}.jsonl`);
  const base = { isSidechain: false, userType: "external", cwd: SANDBOX, sessionId, version: "2.1.348", gitBranch: "takeover" };
  const lines = [
    JSON.stringify({
      ...base,
      parentUuid: null,
      type: "user",
      message: { role: "user", content: "Seed prompt from a closed terminal" },
      uuid: userUuid,
      timestamp: now,
    }),
    JSON.stringify({
      ...base,
      parentUuid: userUuid,
      type: "assistant",
      message: {
        id: "msg_e2e_takeover",
        type: "message",
        role: "assistant",
        model: "claude-haiku-5-5",
        content: [{ type: "text", text: "Seed reply" }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
      uuid: assistantUuid,
      timestamp: now,
    }),
  ];
  writeFileSync(file, lines.join("\n") + "\n");
  if (process.env.E2E_SESSION_LOG) appendFileSync(process.env.E2E_SESSION_LOG, sessionId + "\n");
  const s = { sessionId, file };
  seeded.push(s);
  return s;
}

const sendBody = (sid: string) => ({ sessionId: sid, isNew: false, text: "hi", cwd: process.cwd(), mode: "default" });

async function waitExternal(request: APIRequestContext, sid: string): Promise<void> {
  await expect.poll(async () => {
    const r = await request.post("/prompt", { data: sendBody(sid) });
    return r.status() === 409 ? (await r.json()).error : r.status();
  }, { timeout: 10_000 }).toBe(EXTERNAL_409);
}

test.afterEach(async () => {
  for (const f of spawned.splice(0)) {
    rmSync(f.file, { force: true });
    if (!exited(f.child)) {
      if (f.group) {
        try { process.kill(-f.pid, "SIGKILL"); } catch {}
      }
      if (!exited(f.child)) f.child.kill("SIGKILL");
      await waitFor(() => exited(f.child), 1000);
    }
  }
  for (const s of seeded.splice(0)) rmSync(s.file, { force: true });
});

test("takeover closes an idle terminal CLI", async ({ request }) => {
  const cli = await fakeCli();
  await waitExternal(request, cli.sessionId);

  const res = await request.post("/takeover", { data: { sid: cli.sessionId } });
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
  await expect.poll(() => exited(cli.child)).toBe(true);
});

test("takeover refuses a busy or waiting CLI", async ({ request }) => {
  const cli = await fakeCli({ status: "waiting" });
  await waitExternal(request, cli.sessionId);

  const res = await request.post("/takeover", { data: { sid: cli.sessionId } });
  expect(res.status()).toBe(409);
  expect(await res.json()).toEqual({ error: "This session is working elsewhere. Wait for it to finish." });
  expect(exited(cli.child)).toBe(false);
});

test("takeover refuses another app", async ({ request }) => {
  const app = await fakeCli({ entrypoint: "claude-desktop" });
  await waitExternal(request, app.sessionId);

  const res = await request.post("/takeover", { data: { sid: app.sessionId } });
  expect(res.status()).toBe(409);
  expect(await res.json()).toEqual({ error: "Only a terminal CLI can be taken over." });
  expect(exited(app.child)).toBe(false);
});

test("takeover gives up after 5 s without SIGKILL", async ({ request }) => {
  const cli = await fakeCli({ ignoreTerm: true });
  await waitExternal(request, cli.sessionId);

  const started = Date.now();
  const res = await request.post("/takeover", { data: { sid: cli.sessionId } });
  const elapsed = Date.now() - started;
  expect(res.status()).toBe(409);
  expect(await res.json()).toEqual({ error: "The CLI did not close within 5 s. Nothing was changed; close it in its terminal." });
  expect(elapsed).toBeGreaterThanOrEqual(4500);
  expect(exited(cli.child)).toBe(false);
});

test("takeover refuses a desktop app alongside a terminal CLI", async ({ request }) => {
  const sid = randomUUID();
  const cli = await fakeCli({ sessionId: sid, entrypoint: "cli" });
  const desktop = await fakeCli({ sessionId: sid, entrypoint: "claude-desktop" });
  await new Promise((r) => setTimeout(r, 800));
  await waitExternal(request, sid);

  const res = await request.post("/takeover", { data: { sid } });
  expect(res.status()).toBe(409);
  expect(await res.json()).toEqual({ error: "Only a terminal CLI can be taken over." });
  expect(exited(cli.child)).toBe(false);
  expect(exited(desktop.child)).toBe(false);
});

test("takeover ignores a pid reused by another process", async ({ request }) => {
  const cli = await fakeCli();
  const fileData = JSON.parse(readFileSync(cli.file, "utf8"));
  writeFileSync(cli.file, JSON.stringify({ ...fileData, procStart: Number(fileData.procStart) + 1 }));
  await new Promise((r) => setTimeout(r, 800));

  const res = await request.post("/takeover", { data: { sid: cli.sessionId } });
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
  await new Promise((r) => setTimeout(r, 100));
  expect(exited(cli.child)).toBe(false);
});

test("banner offers take over for an idle terminal CLI", async ({ page }) => {
  const s = seedSession();
  const cli = await fakeCli({ sessionId: s.sessionId });
  await page.goto("/?session=" + s.sessionId);
  await expect.poll(() => page.evaluate<string>("state.sessionId")).toBe(s.sessionId);
  await page.waitForFunction("connects > 0 && !syncing");
  const note = page.locator("#extNote");
  await expect(note).toBeVisible();
  await expect(note).toContainText("Open in a terminal on this computer");
  await expect(note).toContainText("Sending here would split the history. Take over to close it there and continue here.");
  await expect(page.locator("#send")).toBeDisabled();
  await page.getByRole("button", { name: "Take over", exact: true }).click();
  const dlg = page.locator("#takeoverDlg");
  await expect(dlg).toBeVisible();
  await expect(dlg).toContainText(`process ${cli.pid}`);
  await dlg.getByRole("button", { name: "Close CLI and continue" }).click();
  await expect(page.locator(".toast")).toContainText("CLI closed. Continuing here.");
  await expect(note).toBeHidden();
  await expect(page.locator("#send")).toBeEnabled();
  await expect(page.locator(".sysline")).toContainText("claude --resume");
  expect(await page.evaluate(() => (window as any).resumeCmd("x", "/a/b c'd"))).toBe("cd '/a/b c'\\''d' && claude --resume x");
});

test("banner for a busy CLI has a disabled take over", async ({ page }) => {
  const s = seedSession();
  await fakeCli({ sessionId: s.sessionId, status: "busy" });
  await page.goto("/?session=" + s.sessionId);
  await expect.poll(() => page.evaluate<string>("state.sessionId")).toBe(s.sessionId);
  await page.waitForFunction("connects > 0 && !syncing");
  const note = page.locator("#extNote");
  await expect(note).toBeVisible();
  await expect(note).toContainText("Working in a terminal on this computer");
  await expect(note).toContainText("Take over is possible once it finishes its reply or you answer its permission prompt there.");
  const takeOver = note.getByRole("button", { name: "Take over", exact: true });
  await expect(takeOver).toBeVisible();
  await expect(takeOver).toBeDisabled();
});

test("banner for the desktop app has no take over", async ({ page }) => {
  const s = seedSession();
  await fakeCli({ sessionId: s.sessionId, entrypoint: "claude-desktop" });
  await page.goto("/?session=" + s.sessionId);
  await expect.poll(() => page.evaluate<string>("state.sessionId")).toBe(s.sessionId);
  await page.waitForFunction("connects > 0 && !syncing");
  const note = page.locator("#extNote");
  await expect(note).toBeVisible();
  await expect(note).toContainText("Open in the Claude desktop app");
  await expect(note).toContainText("Close or archive it there first; Monkey does not close another app's session.");
  await expect(note.getByRole("button", { name: "Take over", exact: true })).toHaveCount(0);
  await expect(note.getByRole("button", { name: "Copy resume command", exact: true })).toBeVisible();
});
