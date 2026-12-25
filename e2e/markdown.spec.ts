import { test, expect } from "@playwright/test";

test("bare URL wrapped in bold keeps the ** out of the link", async ({ page }) => {
  await page.goto("/");
  const html = await page.evaluate(() => (window as any).mdInline("see **https://x.test/a.html** now"));
  expect(html).toBe('see <strong><a href="https://x.test/a.html" target="_blank" rel="noopener noreferrer">https://x.test/a.html</a></strong> now');
});

test("markdown links to project files open the Files panel", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#wrap .empty")).toBeVisible();
  const cwd = await page.evaluate(() => (window as any).eval("state.cwd"));
  await page.evaluate((cwd) => (window as any).addText([
    "[core.js:483](public/js/core.js:483)",
    "[`app.css`](./public/app.css#L12)",
    `[server](${cwd}/server.ts:3-9)`,
    "[outside](../other/a.ts:1)",
  ].join(" and "), true), cwd);
  const links = page.locator(".text code.path");
  await expect(links).toHaveText(["core.js:483", "app.css:12", "server:3-9"]);
  expect(await links.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.path)))
    .toEqual([`${cwd}/public/js/core.js`, `${cwd}/public/app.css`, `${cwd}/server.ts`]);
  await expect(page.locator(".text code.path-ext")).toHaveText("outside:1");
  await links.first().click();
  await expect(page.locator("#fCrumb")).toContainText("core.js");
  await expect(page.locator("#fCode .fsrc")).toBeVisible();
});

test("bracket text that is not a file link stays as typed", async ({ page }) => {
  await page.goto("/");
  const src = "[a](b) [mail](mailto:a@b.test) [top](#top) [js](javascript:alert(1)) ![pic](a.png)";
  expect(await page.evaluate((s) => (window as any).mdInline(s), src)).toBe(src);
});
