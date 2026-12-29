import { test, expect } from "@playwright/test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FILE = join(tmpdir(), "csw-quick-actions-e2e.json");
const DEFAULTS = ["OK", "Review tiếp", "Duyệt"];

test.describe.configure({ mode: "serial" });
test.beforeEach(() => rmSync(FILE, { force: true }));
test.afterAll(() => rmSync(FILE, { force: true }));

test("POST /quick-actions saves a trimmed list, keeps an empty one, and rejects a bad body", async ({ request }) => {
  const saved = async () => (await (await request.get("/sessions")).json()).quickActions;
  expect(await saved()).toEqual(DEFAULTS);

  const r = await request.post("/quick-actions", { data: { actions: [" Merge đi ", "", "OK"] } });
  expect(r.status()).toBe(200);
  expect(await r.json()).toEqual({ quickActions: ["Merge đi", "OK"] });
  expect(await saved()).toEqual(["Merge đi", "OK"]);

  for (const data of [{ actions: "OK" }, { actions: [1] }, {}]) {
    expect((await request.post("/quick-actions", { data })).status()).toBe(400);
  }
  expect(await saved()).toEqual(["Merge đi", "OK"]);

  await request.post("/quick-actions", { data: { actions: [] } });
  expect(await saved()).toEqual([]);
});

test("a quick action fills the composer below the typed text and never sends", async ({ page }) => {
  let prompts = 0;
  await page.route("**/prompt", (route) => { prompts++; return route.fulfill({ status: 200, json: { ok: true } }); });
  await page.goto("/");
  const chip = (name: string) => page.locator("#qaRow").getByRole("button", { name, exact: true });
  await chip("OK").click();
  await expect(page.locator("#prompt")).toHaveValue("OK");
  await expect(page.locator("#prompt")).toBeFocused();
  await chip("Duyệt").click();
  await expect(page.locator("#prompt")).toHaveValue("OK\nDuyệt");
  expect(prompts).toBe(0);
});

test("the editor adds, edits and deletes actions, and they survive a reload", async ({ page }) => {
  await page.goto("/");
  const chips = page.locator("#qaRow [data-qa]");
  await expect(chips).toHaveText(DEFAULTS);
  const dlg = page.locator("#qaDlg");

  await page.locator("#qaEdit").click();
  await dlg.locator("input").first().fill("dropped");
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await expect(chips).toHaveText(DEFAULTS);

  await page.locator("#qaEdit").click();
  await dlg.locator("input").nth(1).fill("Review <b>lại</b>");
  await dlg.getByRole("button", { name: "Delete" }).first().click();
  await dlg.getByRole("button", { name: "Add" }).click();
  await page.keyboard.type("Merge đi");
  await page.keyboard.press("Enter"); // Enter saves
  await expect(dlg).toBeHidden();
  const want = ["Review <b>lại</b>", "Duyệt", "Merge đi"];
  await expect(chips).toHaveText(want);
  await page.reload();
  await expect(chips).toHaveText(want);
});

test("a failed save keeps the editor open with the error", async ({ page }) => {
  await page.route("**/quick-actions", (route) => route.fulfill({ status: 500, json: { error: "Disk full." } }));
  await page.goto("/");
  await page.locator("#qaEdit").click();
  await page.locator("#qaDlg input").first().fill("kept");
  await page.locator("#qaDlg").getByRole("button", { name: "Save" }).click();
  await expect(page.locator("#qaDlg")).toContainText("Disk full.");
  await expect(page.locator("#qaDlg input").first()).toHaveValue("kept");
});
