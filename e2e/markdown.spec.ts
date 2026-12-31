import { test, expect } from "@playwright/test";
import { openInRepo } from "./open-in-repo.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

test("bare URL wrapped in bold keeps the ** out of the link", async ({ page }) => {
  await page.goto("/");
  const html = await page.evaluate(() => (window as any).mdInline("see **https://x.test/a.html** now"));
  expect(html).toBe('see <strong><a href="https://x.test/a.html" target="_blank" rel="noopener noreferrer">https://x.test/a.html</a></strong> now');
});

test("markdown links to project files open the Files panel", async ({ page }) => {
  await openInRepo(page);
  await expect(page.locator("#wrap .empty")).toBeVisible();
  const cwd = await page.evaluate(() => (window as any).eval("state.cwd"));
  await page.evaluate((cwd) => (window as any).addText([
    "[core.js:483](public/js/core.js:483)",
    "[`app.css`](./public/app.css#L12)",
    `[server](${cwd}/server.ts:3-9)`,
    "[outside](/etc/hosts)",
  ].join(" and "), true), cwd);
  const links = page.locator(".text code.path");
  await expect(links).toHaveText(["core.js:483", "app.css:12", "server:3-9"]);
  expect(await links.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.path)))
    .toEqual([`${cwd}/public/js/core.js`, `${cwd}/public/app.css`, `${cwd}/server.ts`]);
  // Outside the home folder the server refuses to read, so the link stays plain text
  await expect(page.locator(".text code.path-ext")).toHaveText("outside");
  await links.first().click();
  await expect(page.locator("#fCrumb")).toContainText("core.js");
  await expect(page.locator("#fCode .fsrc")).toBeVisible();
});

test("bracket text that is not a file link stays as typed", async ({ page }) => {
  await page.goto("/");
  const src = "[a](b) [mail](mailto:a@b.test) [top](#top) [js](javascript:alert(1)) ![pic](a.png)";
  expect(await page.evaluate((s) => (window as any).mdInline(s), src)).toBe(src);
});

test("file paths in another folder of the home directory open in the Files panel", async ({ page }) => {
  // A real file outside the session folder but inside $HOME, removed afterwards
  const dir = mkdtempSync(join(homedir(), ".banana-e2e-outside-"));
  const file = join(dir, "plan.md");
  writeFileSync(file, "# Outside plan\n");
  try {
    await page.goto("/");
    await expect(page.locator("#wrap .empty")).toBeVisible();
    const home = await page.evaluate(() => (window as any).eval("state.home"));
    const tildeFile = "~" + file.slice(home.length);
    await page.evaluate(({ file, tildeFile }) => (window as any).addText([
      `[plan](${file}:2)`,
      `\`${tildeFile}\``,
      `\`${file}\``,
      `\`/etc/hosts.conf\``,
    ].join(" and "), true), { file, tildeFile });
    const links = page.locator(".text code.path");
    await expect(links).toHaveCount(3);
    expect(await links.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.path))).toEqual([file, file, file]);
    await expect(page.locator(".text code:not(.path)", { hasText: "/etc/hosts.conf" })).toHaveCount(1);
    await links.nth(1).click();
    await expect(page.locator("#files")).toBeVisible();
    await expect(page.locator("#fCode")).toContainText("Outside plan");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
