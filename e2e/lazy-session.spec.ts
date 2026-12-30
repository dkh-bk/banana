import { test, expect } from "@playwright/test";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const REPO_DIR = realpathSync(join(import.meta.dirname, ".."));
const HOME = homedir();

test.describe("Lazy session load and file links", () => {
  test("GET /sessions/:id supports limit & before pagination on ACP sessions", async ({ request }) => {
    // Create an ACP session with multiple turns via fake-acp
    const createRes = await request.post("/prompt", {
      data: { backend: "agy", isNew: true, sessionId: crypto.randomUUID(), text: "Turn 1 hello", cwd: REPO_DIR },
    });
    expect(createRes.status()).toBe(202);
    const { sessionId } = await createRes.json();
    expect(sessionId).toMatch(/^agy:/);

    // Wait until turn finishes (no longer 409)
    let full: any;
    for (let i = 0; i < 40; i++) {
      const r = await request.get(`/sessions/${encodeURIComponent(sessionId)}?cwd=${encodeURIComponent(REPO_DIR)}`);
      if (r.status() === 200) { full = await r.json(); break; }
      await new Promise((res) => setTimeout(res, 100));
    }
    expect(full?.events?.length).toBeGreaterThanOrEqual(2);

    // Paginated call with limit=1
    const page1Res = await request.get(`/sessions/${encodeURIComponent(sessionId)}?limit=1&cwd=${encodeURIComponent(REPO_DIR)}`);
    expect(page1Res.status()).toBe(200);
    const page1 = await page1Res.json();
    expect(page1.total).toBe(full.events.length);
    expect(page1.hasMore).toBe(page1.start > 0);
    expect(page1.events.length).toBeGreaterThanOrEqual(1);

    if (page1.hasMore) {
      const page2Res = await request.get(`/sessions/${encodeURIComponent(sessionId)}?limit=10&before=${page1.start}&cwd=${encodeURIComponent(REPO_DIR)}`);
      expect(page2Res.status()).toBe(200);
      const page2 = await page2Res.json();
      expect(page2.start).toBe(0);
      expect(page2.hasMore).toBe(false);
      expect(page2.events.length + page1.events.length).toBe(full.events.length);
    }
  });

  test("UI loads latest page first, prepends older messages on click, and renders file:// links & ~/ paths", async ({ page }) => {
    const fakeSid = "11111111-2222-4333-8444-555555555555";
    const totalMsgs = 60;
    const allMsgs = Array.from({ length: totalMsgs }, (_, i) => {
      if (i % 2 === 0) {
        return {
          type: "user",
          uuid: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
          message: { role: "user", content: `User turn ${i / 2 + 1}` },
        };
      }
      const isLast = i === totalMsgs - 1;
      const text = isLast
        ? `Check [core.js](file://${REPO_DIR}/public/js/core.js#L663), outside [AGENTS.md](file://${HOME}/.agents/AGENTS.md), and \`${HOME}/claude-sdk-app/lib/acp.ts\`.`
        : `Assistant reply ${Math.floor(i / 2) + 1}`;
      return {
        type: "assistant",
        uuid: `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`,
        message: { role: "assistant", content: [{ type: "text", text }] },
      };
    });

    await page.route(`**/sessions/${fakeSid}*`, async (route) => {
      const u = new URL(route.request().url());
      const limit = Number(u.searchParams.get("limit") || 40);
      const beforeParam = u.searchParams.get("before");
      const end = beforeParam != null ? Math.min(Number(beforeParam), allMsgs.length) : allMsgs.length;
      const start = Math.max(0, end - limit);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: allMsgs.slice(start, end), total: allMsgs.length, start, hasMore: start > 0 }),
      });
    });

    await page.route("**/context*", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ pct: 12, used: 24000, max: 200000 }) });
    });

    await page.goto("/");
    await expect(page.locator("#wrap .empty")).toBeVisible();
    await expect(page.locator("#projects .proj").first()).toBeVisible();

    // Open our synthetic paginated Claude session
    await page.evaluate(({ sid, cwd }) => (window as any).openSession(sid, cwd, "main"), { sid: fakeSid, cwd: REPO_DIR });

    // Latest page (40 items = 20 user + 20 assistant) rendered, with Load older button for remaining 20
    await expect(page.locator("#wrap .older-btn")).toBeAttached();
    await expect(page.locator("#wrap .older-btn")).toContainText("20 more");
    await expect(page.locator("#wrap .user")).toHaveCount(20);

    // File links and ~/ shortening on the latest assistant message
    const lastText = page.locator("#wrap .text").last();
    const inProjLink = lastText.locator('code.path[data-path$="public/js/core.js"]');
    await expect(inProjLink).toHaveText("core.js:663");
    // A file in another folder of the home directory is a link too
    const extLink = lastText.locator(`code.path[data-path="${HOME}/.agents/AGENTS.md"]`);
    await expect(extLink).toHaveText("AGENTS.md");
    await expect(extLink).toHaveAttribute("title", "Open in Files: ~/.agents/AGENTS.md");
    await expect(lastText).toContainText("~/claude-sdk-app/lib/acp.ts");
    await expect(lastText).not.toContainText("file://");

    // Clicking the in-project file:// pill opens it in the Files panel
    await inProjLink.click();
    await expect(page.locator("#files")).toBeVisible();
    await expect(page.locator("#fCrumb")).toContainText("core.js");

    // Scroll to top -> automatically loads the remaining 20 items (10 user + 10 assistant) and preserves scroll offset
    await page.locator("#log").evaluate((el) => { el.scrollTop = 0; });
    await expect(page.locator("#wrap .user")).toHaveCount(30);
    await expect(page.locator("#wrap .older-start")).toHaveText("Beginning of conversation");
    await expect(page.locator("#wrap .user").first()).toContainText("User turn 1");
    const preservedTop = await page.locator("#log").evaluate((el) => el.scrollTop);
    expect(preservedTop).toBeGreaterThan(0);
  });

  test("deep-link reload on a running ACP session attaches to live SSE without crashing boot", async ({ page, request }) => {
    const createRes = await request.post("/prompt", {
      data: { backend: "agy", isNew: true, sessionId: crypto.randomUUID(), text: "slow stream check", cwd: REPO_DIR },
    });
    expect(createRes.status()).toBe(202);
    const { sessionId } = await createRes.json();

    try {
      await page.goto(`/?session=${encodeURIComponent(sessionId)}`);
      // Should connect SSE and show live streamed ticks instead of staying dead on empty screen
      await expect(page.locator("#wrap .text").first()).toContainText("tick", { timeout: 15_000 });
      expect(await page.evaluate("state.sessionId")).toBe(sessionId);
    } finally {
      await request.post("/interrupt", { data: { sid: sessionId } });
    }
  });
});
