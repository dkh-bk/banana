// e2e only: the Playwright test server sets E2E_SESSION_LOG; every Claude session it creates or forks is
// listed there so e2e/cleanup.ts deletes it afterwards (tests share ~/.claude/projects with the live app).
import { appendFileSync } from "node:fs";

export function logTestSession(id: string) {
  if (process.env.E2E_SESSION_LOG) appendFileSync(process.env.E2E_SESSION_LOG, id + "\n");
}
