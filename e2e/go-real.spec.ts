// One real Go turn on the OpenCode Go gateway; skipped unless GO_REAL=1.
// Runs in a child process so the test env overrides (OPENCODE_GO_KEY=test, GO_MODELS_URL fixture) are dropped.
import { test, expect } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const CWD = join(homedir(), ".cache", "claude-sdk-app", "e2e-go-real");

test.skip(!process.env.GO_REAL, "set GO_REAL=1 to run a real OpenCode Go turn");

test("real go: one turn on deepseek-v4.1-flash streams text and ends with success", async () => {
  test.setTimeout(180_000);
  mkdirSync(CWD, { recursive: true });
  const env = { ...process.env };
  delete env.OPENCODE_GO_KEY;
  delete env.GO_MODELS_URL;
  delete env.GO_BLOCKED_DIRS;
  const { stdout } = await run("npx", ["tsx", "e2e/fixtures/go-real-smoke.ts", CWD], { env, timeout: 170_000 });
  const out = JSON.parse(stdout.trim().split("\n").pop()!);
  expect(out.models).toBeGreaterThan(0);
  expect(out.events).toContain("result:success");
  expect(out.text.toLowerCase()).toContain("pong");
});
