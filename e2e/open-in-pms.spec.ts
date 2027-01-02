// "Open in PMS" in the header: the link of the task named in the session title. Offline: fake transcript and session list.
import { test, expect } from "@playwright/test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DIR = join(homedir(), ".claude", "projects", "-tmp-e2e-open-in-pms");
const TASK = "7f0c1e7a-0000-4000-8000-000000000001", PLAIN = "7f0c1e7a-0000-4000-8000-000000000002";
const LINK = "https://pms.example.com/projects/12/tasks/374";

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  const texts = ["see https://other.example.com/projects/9/tasks/374", `${LINK}1 and ${LINK}1 and ${LINK}1`, `Do ${LINK}`, `"${LINK}#comment-5"`];
  writeFileSync(join(DIR, `${TASK}.jsonl`), texts.map((t) => JSON.stringify({ type: "user", message: { role: "user", content: t } })).join("\n") + "\n");
});
test.afterAll(() => rmSync(DIR, { recursive: true, force: true }));

test("the task link is the one the session mentions most for that exact number", async ({ request }) => {
  const url = async (q: string) => (await (await request.get(`/sessions/${TASK}/task?number=${q}`)).json()).url;
  expect(await url("374")).toBe(LINK);
  expect(await url("37")).toBeNull();
  expect((await request.get(`/sessions/${TASK}/task?number=.*`)).status()).toBe(400);
});

test("the header has no title, and the button only shows for a session with a task", async ({ page }) => {
  const s = (id: string, title: string) => ({ id, title, backend: "claude", pinned: false, lastModified: Date.now(), cwd: "/tmp/acme", groupCwd: "/tmp/acme", branch: "main", parent: null });
  await page.route(/\/sessions(\?with=.*)?$/, async (r) => r.fulfill({ json: { ...(await r.fetch().then((x) => x.json())), sessions: [s(TASK, "acme-374 - Fix the cart"), s(PLAIN, "Fix the cart")] } }));
  await page.route(/\/sessions\/[0-9a-f-]{36}\?/, (r) => r.fulfill({ json: { items: [], total: 0, start: 0, hasMore: false } }));
  await page.goto(`/?session=${TASK}`);
  const btn = page.locator("#pmsBtn");
  await expect(btn).toBeVisible();
  await expect(btn).toHaveAttribute("href", LINK);
  await expect(btn).toHaveAttribute("target", "_blank");
  await expect(page.locator("main > header")).not.toContainText("Fix the cart");
  for (const width of [320, 390, 768, 1366]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(btn).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => { const h = document.querySelector("main > header")!; return h.scrollWidth - h.clientWidth; }), `${width}px`).toBeLessThanOrEqual(0);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/pms-${width}.png`, clip: { x: 0, y: 0, width, height: 120 } });
  }
  await page.locator(`.s[data-id="${PLAIN}"]`).click();
  await expect(btn).toBeHidden();
});
