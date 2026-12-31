// Real reviewers through POST /review: agy (ACP_REAL=1) and Go (GO_REAL=1), cheapest models, one Haiku host turn each.
// Runs in a child process so lib/acp.ts loads without ACP_FAKE and lib/go.ts reads the real key.
import { test, expect } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const CWD = join(homedir(), ".cache", "claude-sdk-app", "e2e-review-real");

const cases = [
  { reviewer: "agy", flag: "ACP_REAL" },
  { reviewer: "go", flag: "GO_REAL" },
] as const;

async function smoke(reviewer: string) {
  mkdirSync(CWD, { recursive: true });
  const env = { ...process.env };
  delete env.ACP_FAKE;
  delete env.OPENCODE_GO_KEY;
  delete env.GO_MODELS_URL;
  delete env.GO_BLOCKED_DIRS;
  const { stdout } = await run("npx", ["tsx", "e2e/fixtures/review-real-smoke.ts", reviewer, CWD], { env, timeout: 390_000 });
  return JSON.parse(stdout.trim().split("\n").pop()!);
}

for (const { reviewer, flag } of cases) {
  test(`real ${reviewer} runs a command and edits files in and outside the folder unasked`, async () => {
    test.skip(!process.env[flag], `set ${flag}=1 to run a real ${reviewer} reviewer`);
    test.setTimeout(400_000);
    const out = await smoke(reviewer);
    expect(out).toMatchObject({ status: "done", permissionEvents: 0, probeExists: true, noteExists: true });
  });
}
