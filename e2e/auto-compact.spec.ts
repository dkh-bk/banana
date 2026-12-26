import { test, expect, type Page } from "@playwright/test";

const SID = "22222222-3333-4444-8555-666666666666";
const CWD = process.cwd();

async function openContext(page: Page, max: number, compactAuto: boolean) {
  await page.route(`**/sessions/${SID}*`, (r) => r.fulfill({ json: { items: [], total: 0, start: 0, hasMore: false } }));
  await page.route("**/context?*", (r) => r.fulfill({ json: {
    pct: 31, used: 124_200, max, compactAuto, categories: [{ id: "messages", name: "Messages", tokens: 124_200, kind: "used" }],
  } }));
  await page.goto("/");
  await expect(page.locator("#projects .proj").first()).toBeVisible();
  await page.evaluate(([sid, cwd]) => (window as any).openSession(sid, cwd, "main"), [SID, CWD]);
  await page.locator("#ctxRing").click();
  await expect(page.locator("#compactAt")).toBeVisible();
}

test("picking an auto-compact window sends /autocompact and keeps the draft", async ({ page }) => {
  const sent: any[] = [];
  await page.route("**/prompt", (r) => { sent.push(r.request().postDataJSON()); return r.fulfill({ status: 202, json: {} }); });
  await openContext(page, 400_000, true);
  await expect(page.locator("#compactAt option:checked")).toHaveText("Auto (400K) · Recommended");
  await page.locator("#prompt").evaluate((el: HTMLTextAreaElement) => { el.value = "my draft"; });
  await page.locator("#compactAt").selectOption("300000");
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({ text: "/autocompact 300000", sessionId: SID, cwd: CWD });
  await expect(page.locator("#ctxPop")).toBeHidden();
  await expect(page.locator("#prompt")).toHaveValue("my draft");
});

test("a window set in the terminal is listed and selected", async ({ page }) => {
  await openContext(page, 350_000, false);
  await expect(page.locator("#compactAt option:checked")).toHaveText("350K");
  await expect(page.locator("#compactAt option")).toHaveText(["Auto · Recommended", "1M", "500K", "400K", "350K", "300K"]);
});
