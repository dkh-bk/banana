import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { logTestSession } from "../lib/e2e-log.js";

const PROJECT_DIR = join(homedir(), ".claude", "projects", "-e2e-sandbox-agent-steps");
test.beforeAll(() => { mkdirSync(PROJECT_DIR, { recursive: true }); });
test.afterAll(() => { rmSync(PROJECT_DIR, { recursive: true, force: true }); });

// A transcript with one run of `n` Bash steps between the prompt and the answer; step 2 failed.
function writeSession(n: number) {
  const sid = randomUUID();
  logTestSession(sid);
  let parentUuid: string | null = null;
  const line = (type: string, content: unknown) => {
    const uuid = randomUUID();
    const l = { parentUuid, isSidechain: false, cwd: process.cwd(), sessionId: sid, version: "2.1.0", type, uuid, timestamp: new Date().toISOString(),
      message: { role: type, content, ...(type === "assistant" && { model: "claude-haiku-5-5" }) } };
    parentUuid = uuid;
    return JSON.stringify(l);
  };
  const lines = [line("user", "run the steps")];
  for (let i = 1; i <= n; i++) {
    lines.push(line("assistant", [{ type: "tool_use", id: `t${i}`, name: "Bash", input: { command: `echo ${i}` } }]));
    lines.push(line("user", [{ type: "tool_result", tool_use_id: `t${i}`, content: `out ${i}`, is_error: i === 2 }]));
  }
  lines.push(line("assistant", [{ type: "text", text: "all done" }]));
  writeFileSync(join(PROJECT_DIR, `${sid}.jsonl`), lines.join("\n") + "\n");
  return sid;
}
async function openChat(page: Page, sid: string) {
  await page.goto(`/?session=${sid}`);
  await expect(page.getByText("all done")).toBeVisible();
}
async function pickForSession(page: Page, sid: string, label: string) {
  const row = page.locator(`.s[data-id="${sid}"]`);
  await row.evaluate((el) => (el.closest("details")!.open = true));
  await row.hover();
  await row.locator(".more").click();
  await page.locator(".menu .mi", { hasText: "Agent steps" }).click();
  await page.locator(".menu .mi", { hasText: label }).click();
}
// Drives the live renderers without a model call.
const live = (page: Page, fn: string) => page.evaluate(fn);
async function blank(page: Page) {
  await page.goto("/");
  await expect(page.locator(".empty")).toBeVisible();
  await live(page, `wrap.innerHTML = ""`);
}

test("a finished run of steps is one row, and its steps are built only while it is open", async ({ page }) => {
  await openChat(page, writeSession(3));
  const row = page.locator("#wrap .steps-h");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Agent worked");
  await expect(row).toContainText("3 commands");
  await expect(row).toContainText("1 failed");
  await expect(page.locator("#wrap .tool")).toHaveCount(0);

  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#wrap .tool")).toHaveCount(3);
  await expect(page.locator("#wrap .tool.denied pre.out")).toHaveText("out 2");

  await row.click();
  await expect(page.locator("#wrap .tool")).toHaveCount(0);
});

test("a run split over history pages is still one row", async ({ page }) => {
  await openChat(page, writeSession(60));
  for (let i = 0; i < 5 && (await page.locator(".older-btn").count()); i++) {
    await page.evaluate(`loadOlderMessages()`);
  }
  await expect(page.locator(".older-start")).toBeVisible();
  await expect(page.locator("#wrap .steps")).toHaveCount(1);
  await expect(page.locator("#wrap .steps-h")).toContainText("60 commands");
  await page.locator("#wrap .steps-h").click();
  await expect(page.locator("#wrap .tool .arg").first()).toHaveText("echo 1");
  await expect(page.locator("#wrap .tool .arg").last()).toHaveText("echo 60");
});

test("a live row shows the current step and keeps results that arrive while it is closed", async ({ page }) => {
  await blank(page);
  await live(page, `addTool("a", "Read", { file_path: "/home/user/project/a.ts" })`);
  await expect(page.locator("#wrap .tool.running")).toBeVisible(); // one step alone stays a normal row
  await expect(page.locator("#wrap .steps-h")).toBeHidden();

  await live(page, `setToolResult("a", "file a"); addThinking("hmm"); foldThinking(); addTool("b", "Bash", { command: "npm test" })`);
  const row = page.locator("#wrap .steps-h");
  await expect(row.locator(".on")).toHaveText("Agent working");
  await expect(row.locator(".now")).toHaveText("Bash npm test");
  await expect(page.locator("#wrap .tool, #wrap .think")).toHaveCount(0);

  await live(page, `setToolResult("b", "12 passing"); addText("ok")`);
  await expect(row.locator(".off")).toBeVisible();
  await expect(row.locator(".sum")).toHaveText("1 file read, 1 command, 1 thought");
  await row.click();
  await expect(page.locator('#wrap .tool[data-id="b"] pre.out')).toHaveText("12 passing");
  await expect(page.locator("#wrap .think")).toHaveCount(1);
});

test("a permission card in the middle does not split the run", async ({ page }) => {
  await blank(page);
  await live(page, `addTool("a", "Bash", { command: "one" }); addPermission({ id: "p", name: "Bash", input: { command: "one" } }); addTool("b", "Bash", { command: "two" })`);
  await expect(page.locator("#wrap .steps")).toHaveCount(1);
  await expect(page.locator("#wrap > .perm")).toBeVisible();
  await expect(page.locator("#wrap > :last-child")).toHaveClass(/perm/);
});

test("plans stay visible when steps are hidden", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("steps", "hidden"));
  await blank(page);
  await live(page, `addTool("a", "Bash", { command: "one" }); addTool("p", "ExitPlanMode", { plan: "Do the thing" }); addTool("b", "Bash", { command: "two" })`);
  await expect(page.locator("#wrap .tool:visible")).toHaveCount(1);
  await expect(page.getByText("Do the thing", { exact: true })).toBeVisible();
});

test("the app default is set in Settings, and one session can override it", async ({ page }) => {
  const sid = writeSession(3), other = writeSession(3);
  await openChat(page, sid);
  await page.evaluate(() => (document.getElementById("setDlg") as HTMLDialogElement).showModal());
  await page.locator("#setSteps").selectOption("expanded");
  await page.locator("#setClose").click();
  await expect(page.locator("#wrap .tool:visible")).toHaveCount(3);
  await expect(page.locator("#wrap .steps-h")).toBeHidden();

  await pickForSession(page, sid, "Hidden");
  await expect(page.locator("#wrap .steps")).toBeHidden();
  await expect(page.locator("#wrap .tool")).toHaveCount(0);

  await openChat(page, other); // reloads the page: both choices are remembered
  await expect(page.locator("#wrap .tool:visible")).toHaveCount(3);
  await openChat(page, sid);
  await expect(page.locator("#wrap .steps")).toBeHidden();

  await pickForSession(page, sid, "App default");
  await expect(page.locator("#wrap .tool:visible")).toHaveCount(3);
});
