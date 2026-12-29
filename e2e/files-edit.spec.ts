// Files panel: editing a file in place, and never losing what the agent or the user wrote.
import { test, expect, type Page } from "@playwright/test";
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const DIR = join(import.meta.dirname, "..", "e2e-sandbox", "files-edit");
const at = (name: string) => join(DIR, name);
const REL = (name: string) => `e2e-sandbox/files-edit/${name}`;
const q = (path: string, cwd = DIR) => "?" + new URLSearchParams({ cwd, path });

test.beforeEach(() => { rmSync(DIR, { recursive: true, force: true }); mkdirSync(DIR, { recursive: true }); });
test.afterAll(() => rmSync(DIR, { recursive: true, force: true }));

async function open(page: Page, name: string) {
  await page.goto("/");
  await expect(page.locator("#projBtn")).toContainText(basename(process.cwd()));
  await page.evaluate((p) => (window as any).openFile(p), REL(name));
}
const editor = (page: Page) => page.locator("#fCode textarea");

test("write API: saves exact text and keeps the file mode", async ({ request }) => {
  writeFileSync(at("run.sh"), "old\n"); chmodSync(at("run.sh"), 0o755);
  const { rev } = await (await request.get("/files/read" + q("run.sh"))).json();
  const text = "a\r\n" + "tiếng Việt ".repeat(30_000); // several network chunks: characters must not split
  const r = await request.put("/files/write" + q("run.sh"), { data: { text, rev }, headers: { origin: "http://localhost:3199" } });
  expect(r.status()).toBe(200);
  expect(readFileSync(at("run.sh"), "utf8")).toBe(text);
  expect(statSync(at("run.sh")).mode & 0o777).toBe(0o755);
  expect((await r.json()).rev).toBe((await (await request.get("/files/read" + q("run.sh"))).json()).rev);
});

test("write API: refuses a stale version, bad paths, other origins, bad and too big bodies", async ({ request }) => {
  writeFileSync(at("a.txt"), "one\n");
  const headers = { origin: "http://localhost:3199" };
  const { rev } = await (await request.get("/files/read" + q("a.txt"))).json();
  const put = (path: string, data: unknown, h: Record<string, string> = headers) => request.put("/files/write" + q(path), { data, headers: h });
  expect((await put("a.txt", { text: "x", rev }, {})).status()).toBe(403);
  expect((await put("a.txt", { text: "x" })).status()).toBe(400);
  expect((await put("a.txt", { text: "x".repeat((1 << 20) + 1), rev })).status()).toBe(413);
  expect((await put("/etc/hostname", { text: "x", rev })).status()).toBe(500);
  writeFileSync(at("a.txt"), "agent\n");
  const stale = await put("a.txt", { text: "mine", rev });
  expect(stale.status()).toBe(409);
  expect((await stale.json()).rev).toBeTruthy();
  expect(readFileSync(at("a.txt"), "utf8")).toBe("agent\n");
});

test("typing in the viewer edits the file, Ctrl+S saves and keeps CRLF", async ({ page }) => {
  writeFileSync(at("a.js"), "const a = 1;\r\nconst b = 2;\r\n");
  await open(page, "a.js");
  await expect(page.locator("#fSave")).toBeHidden();
  await editor(page).click({ position: { x: 300, y: 18 } }); // end of line 1
  await page.evaluate(() => { (window as any).leaked = []; addEventListener("keydown", (e) => (window as any).leaked.push(e.key)); });
  await page.keyboard.type(" // hi");
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => (window as any).leaked)).toEqual([]); // else y/n/a would answer a permission card, Esc stop the agent
  await page.keyboard.press("Enter");
  await expect(page.locator("#fCode .src")).toContainText("const a = 1; // hi");
  await expect(page.locator("#fCode .gut")).toHaveText("1\n2\n3");
  await expect(page.locator("#fCode .src .hljs-comment")).toHaveText("// hi");
  await expect(page.locator("#fTabs .ftab.on .dot")).toBeVisible();
  await page.keyboard.press("Control+s");
  await expect(page.locator("#fSave")).toBeHidden();
  await expect(page.locator("#fTabs .dot")).toHaveCount(0);
  expect(readFileSync(at("a.js"), "utf8")).toBe("const a = 1; // hi\r\n\r\nconst b = 2;\r\n");
  // Discard goes back to the file
  await editor(page).fill("junk");
  await page.locator("#fDiscard").click();
  await expect(editor(page)).toHaveValue("const a = 1; // hi\n\nconst b = 2;\n");
});

test("a file the agent changed is not overwritten until the user chooses", async ({ page }) => {
  writeFileSync(at("a.txt"), "one\n");
  await open(page, "a.txt");
  await editor(page).fill("mine\n");
  writeFileSync(at("a.txt"), "agent\n");
  await page.evaluate(() => (window as any).refreshFiles()); // what the end of a turn does
  await expect(editor(page)).toHaveValue("mine\n");
  await page.locator("#fSave").click();
  await expect(page.locator("#fWarn")).toContainText("changed on disk");
  expect(readFileSync(at("a.txt"), "utf8")).toBe("agent\n");
  await page.getByRole("button", { name: "Overwrite with mine" }).click();
  await expect(page.locator("#fWarn")).toBeHidden();
  expect(readFileSync(at("a.txt"), "utf8")).toBe("mine\n");

  await editor(page).fill("mine again\n");
  writeFileSync(at("a.txt"), "agent 2\n");
  await page.locator("#fSave").click();
  await page.getByRole("button", { name: "Load the disk version" }).click();
  await expect(editor(page)).toHaveValue("agent 2\n");
  // without unsaved text the refresh shows the new version
  writeFileSync(at("a.txt"), "agent 3\n");
  await page.evaluate(() => (window as any).refreshFiles());
  await expect(editor(page)).toHaveValue("agent 3\n");
});

test("unsaved text survives closing a tab by mistake, a project switch and a reload", async ({ page }) => {
  writeFileSync(at("a.txt"), "one\n");
  await open(page, "a.txt");
  await editor(page).fill("mine\n");
  await page.locator("#fTabs .ftab.on [data-x]").click();
  await expect(page.locator("#fWarn")).toContainText("Close without saving");
  await page.getByRole("button", { name: "Keep editing" }).click();
  await expect(editor(page)).toHaveValue("mine\n");

  const go = (cwd: string) => page.evaluate((c) => { (0, eval)("state").cwd = c; (0, eval)("render")(); }, cwd);
  await go(DIR);
  await expect(page.locator("#fTabs .ftab")).toHaveCount(0);
  await go(process.cwd());
  await expect(editor(page)).toHaveValue("mine\n");

  let asked = "";
  page.once("dialog", (d) => { asked = d.type(); d.accept(); });
  await page.reload();
  expect(asked).toBe("beforeunload");
  expect(readFileSync(at("a.txt"), "utf8")).toBe("one\n");

  await open(page, "a.txt");
  await editor(page).fill("mine\n");
  await page.locator("#fTabs .ftab.on [data-x]").click();
  await page.locator("#fWarn").getByRole("button", { name: "Close without saving" }).click();
  await expect(page.locator("#fTabs .ftab")).toHaveCount(0);
});

test("markdown is edited in Source and previewed unsaved; text we cannot write back exactly is read-only", async ({ page }) => {
  writeFileSync(at("n.md"), "# Old\n");
  writeFileSync(at("latin.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
  writeFileSync(at("mixed.txt"), "a\r\nb\n");
  await open(page, "n.md");
  await expect(page.locator("#fCode h1")).toHaveText("Old");
  await expect(editor(page)).toHaveCount(0);
  await page.locator('#fMode [data-v="source"]').click();
  await editor(page).fill("# New\n");
  await page.locator('#fMode [data-v="preview"]').click();
  await expect(page.locator("#fCode h1")).toHaveText("New");
  for (const name of ["latin.txt", "mixed.txt"]) {
    await page.evaluate((p) => (window as any).openFile(p), REL(name));
    await expect(page.locator("#fCrumb")).toContainText("Read only");
    await expect(editor(page)).toHaveCount(0);
  }
});

test("the side panel keeps its own width, whatever the file, and a saved width leaves the font alone", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  writeFileSync(at("wide.txt"), "x".repeat(3000));
  await open(page, "wide.txt");
  await expect(page.locator("#fCode textarea")).toBeVisible();
  const width = () => page.locator("#side").evaluate((e) => Math.round(e.getBoundingClientRect().width));
  await expect.poll(width).toBe(620);
  const font = () => page.evaluate(() => getComputedStyle(document.body).font);
  const before = await font();
  await page.evaluate(() => localStorage.setItem("filesW", "500"));
  await page.reload();
  await expect.poll(width).toBe(500);
  expect(await font()).toBe(before);
});
