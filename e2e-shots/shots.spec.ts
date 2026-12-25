import { test } from "@playwright/test";

const VIEWS = [{ name: "desktop", width: 1440, height: 900 }, { name: "mobile", width: 390, height: 844 }];
for (const scheme of ["dark", "light"] as const) for (const v of VIEWS) {
  test(`${v.name}-${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.setViewportSize({ width: v.width, height: v.height });
    await page.goto("/");
    await page.waitForTimeout(1200);
    await page.screenshot({ path: `test-results/shots/${v.name}-${scheme}-empty.png` });
    if (v.name === "mobile") { await page.locator("#menuBtn").click(); await page.waitForTimeout(400);
      await page.screenshot({ path: `test-results/shots/${v.name}-${scheme}-sidebar.png` }); }
    const proj = page.locator('details.proj[data-cwd$="/claude-sdk-app"]'); // open this repo's group so a real chat can be picked
    if (await proj.count() && !(await proj.first().evaluate((el) => (el as HTMLDetailsElement).open))) await proj.first().locator("summary .pname").click();
    const s = proj.locator(".s").first(); // first saved session: real chat content
    if (await s.count()) { await s.locator(".t").click(); await page.locator("#log .user, main .user").first().waitFor({ timeout: 8000 }).catch(() => {}); await page.waitForTimeout(800);
      await page.screenshot({ path: `test-results/shots/${v.name}-${scheme}-chat.png` }); }
  });
}

test("forced light + violet on a dark OS, settings open", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => { localStorage.setItem("theme", "light"); localStorage.setItem("accent", "violet"); });
  await page.goto("/");
  await page.waitForTimeout(1000);
  await page.keyboard.press("Control+,");
  await page.waitForTimeout(400);
  await page.screenshot({ path: "test-results/shots/forced-light-violet.png" });
});
