// Playwright globalSetup + globalTeardown: delete the Claude sessions the e2e tests leave in ~/.claude/projects
// (shared with the live app, so they would clutter its sidebar). Runs before the suite too, to catch the
// leftovers of a run that was killed. Deletes only:
// - ids the test server logged (E2E_SESSION_LOG: sessions it created or forked, see lib/e2e-log.ts),
// - sessions whose folder is an e2e-sandbox (test-only folder, gitignored),
// - sessions carrying a title only the tests use.
import { readFileSync, writeFileSync } from "node:fs";
import { sep } from "node:path";
import { listSessions, deleteSession } from "@anthropic-ai/claude-agent-sdk";

export const SESSION_LOG = process.env.E2E_SESSION_LOG!; // set by playwright.config.ts
const TEST_TITLES = new Set(["Tìm kiếm e2e zqx", "e2e renamed"]);

export default async function cleanup() {
  let logged: string[] = [];
  try { logged = readFileSync(SESSION_LOG, "utf8").split("\n").filter(Boolean); } catch {}
  const ids = new Set(logged);
  for (const s of await listSessions()) {
    const sandbox = !!s.cwd && (s.cwd.endsWith(sep + "e2e-sandbox") || s.cwd.includes(sep + "e2e-sandbox" + sep));
    if (sandbox || TEST_TITLES.has(s.customTitle ?? "")) ids.add(s.sessionId);
  }
  let n = 0;
  for (const id of ids) await deleteSession(id).then(() => n++, () => {}); // already gone: fine
  writeFileSync(SESSION_LOG, "");
  if (n) console.log(`e2e cleanup: deleted ${n} test session(s)`);
}
