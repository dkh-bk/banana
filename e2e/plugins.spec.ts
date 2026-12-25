import { test, expect } from "@playwright/test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PLUGINS_FILE = join(tmpdir(), "csw-plugins-e2e.json");

test.describe("Plugins framework", () => {
  test.beforeAll(() => {
    rmSync(PLUGINS_FILE, { force: true });
  });

  test.afterAll(() => {
    rmSync(PLUGINS_FILE, { force: true });
  });

  test("GET /api/plugins lists hello disabled by default", async ({ request }) => {
    const res = await request.get("/api/plugins");
    expect(res.status()).toBe(200);
    const list = await res.json();
    const hello = list.find((p: any) => p.id === "hello");
    expect(hello).toMatchObject({
      id: "hello",
      name: "Hello",
      description: "Test plugin for e2e",
      version: "1.0.0",
      enabled: false,
      scripts: ["hello.js"],
      styles: ["hello.css"],
    });
  });

  test("serves listed plugin files and returns 404 for unlisted or traversal paths", async ({ request }) => {
    const js = await request.get("/plugins/hello/hello.js");
    expect(js.status()).toBe(200);
    expect(js.headers()["content-type"]).toContain("text/javascript");
    expect(await js.text()).toContain("Hello from plugin");

    const css = await request.get("/plugins/hello/hello.css");
    expect(css.status()).toBe(200);
    expect(css.headers()["content-type"]).toContain("text/css");

    const manifest = await request.get("/plugins/hello/plugin.json");
    expect(manifest.status()).toBe(404);

    const trav = await request.get("/plugins/hello/../../server.ts");
    expect(trav.status()).toBe(404);

    const encTrav = await request.get("/plugins/hello/..%2F..%2Fserver.ts");
    expect(encTrav.status()).toBe(404);
  });

  test("toggle plugin live in Settings, open/close view, persist across reload, and disable", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#wrap .empty")).toBeVisible();

    const headerBtn = page.locator('#pluginBtns button[title="Hello plugin"]');
    await expect(headerBtn).toHaveCount(0);

    // Open Settings and enable Hello
    await page.locator("#gearBtn").click();
    await expect(page.locator("#setDlg")).toBeVisible();
    const row = page.locator('#pluginList .plugin-row[data-plugin-id="hello"]');
    await expect(row).toContainText("Hello");
    const toggle = page.getByLabel("Enable Hello");
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await expect(toggle).toBeChecked();

    // Header button appears live without reload
    await expect(headerBtn).toHaveCount(1);
    await page.locator("#setClose").click();
    await expect(page.locator("#setDlg")).toBeHidden();

    // Click header button -> view opens covering chat column
    await headerBtn.click();
    await expect(page.locator("#pluginView")).toBeVisible();
    await expect(page.locator("#pluginView")).toContainText("Hello from plugin");
    await expect(page.locator("#log")).toBeHidden();

    // Verify event subscription updates #helloCount
    const before = Number(await page.locator("#helloCount").textContent());
    await page.evaluate(() => (window as any).Plugins.emit("event", { type: "test" }));
    await expect(page.locator("#helloCount")).toHaveText(String(before + 1));

    // Close view -> chat visible again
    await page.getByRole("button", { name: "Close view" }).click();
    await expect(page.locator("#pluginView")).toBeHidden();
    await expect(page.locator("#log")).toBeVisible();

    // Reload -> still enabled
    await page.reload();
    await expect(headerBtn).toBeVisible();

    // Disable in Settings -> header button removed live
    await page.locator("#gearBtn").click();
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await expect(toggle).not.toBeChecked();
    await expect(headerBtn).toHaveCount(0);
    await page.locator("#setClose").click();
  });

  test("PUT unknown plugin id returns 404 and invalid body returns 400", async ({ request }) => {
    const unknown = await request.put("/api/plugins/does-not-exist", { data: { enabled: true } });
    expect(unknown.status()).toBe(404);

    const badBody = await request.put("/api/plugins/hello", { data: { enabled: "yes" } });
    expect(badBody.status()).toBe(400);
  });
});
