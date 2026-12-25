// Real agy / opencode smoke test: skipped unless ACP_REAL=1 (makes real calls on the cheapest models).
// Runs in a child process so lib/acp.ts is loaded without ACP_FAKE (other spec files set it).
import { test, expect } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const CWD = join(homedir(), ".cache", "claude-sdk-app", "e2e-acp-real");

test.skip(!process.env.ACP_REAL, "set ACP_REAL=1 to run real agy / opencode calls");

for (const provider of ["agy"] as const) {
  test(`real ${provider}: one turn streams text and ends with success`, async () => {
    test.setTimeout(180_000);
    mkdirSync(CWD, { recursive: true });
    const env = { ...process.env };
    delete env.ACP_FAKE;
    const { stdout } = await run("npx", ["tsx", "e2e/fixtures/acp-real-smoke.ts", provider, CWD], { env, timeout: 170_000 });
    const out = JSON.parse(stdout.trim().split("\n").pop()!);
    expect(out.models).toBeGreaterThan(0);
    expect(out.events).toContain("busy");
    expect(out.events).toContain("result:success");
    expect(out.text.toLowerCase()).toContain("pong");
  });
}
