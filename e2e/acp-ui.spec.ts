import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { expandedSteps } from "./expanded-steps.js";

test.use(expandedSteps);

const CACHE_ROOT = join(homedir(), ".cache", "claude-sdk-app");
const CONTINUE_WORK_DIR = join(CACHE_ROOT, "e2e-continue-work");

test.beforeAll(() => {
  mkdirSync(CONTINUE_WORK_DIR, { recursive: true });
});

// Folders start closed on the home view; open the one holding this session.
const openFolderOf = (page: Page, sid: string) =>
  page.locator(`.s[data-id="${sid}"]`).evaluate((el) => (el.closest("details")!.open = true));

async function waitForAcpBackends(page: Page) {
  await expect.poll(async () => {
    const d = await page.evaluate(async () => {
      const r = await fetch("/sessions");
      return r.json();
    });
    return (d.backends?.agy?.models?.length ?? 0) > 0;
  }, { timeout: 20_000 }).toBe(true);
  await page.evaluate(() => (window as any).loadSessions());
}

async function pickEnv(page: Page, env: "claude" | "agy") {
  const btn = page.locator(`#envSwitch .env-btn[data-env="${env}"]`);
  await btn.click();
  await expect(btn).toHaveAttribute("aria-checked", "true");
}

async function pickModel(page: Page, label: string) {
  await page.locator("#modelBtn").click();
  await page.locator("#modelPop .mi", { hasText: label }).click();
  await expect(page.locator("#modelBtn")).toContainText(label);
}

async function sendPrompt(page: Page, text: string) {
  await page.locator("#prompt").fill(text);
  await page.locator("#prompt").press("Enter");
}

async function createAgySessionViaApi(request: Page["request"], cwd: string, text: string): Promise<{ sid: string }> {
  const r = await request.post("/prompt", {
    data: { backend: "agy", isNew: true, sessionId: crypto.randomUUID(), text, cwd },
  });
  expect(r.status()).toBe(202);
  const { sessionId } = await r.json();
  for (let i = 0; i < 40; i++) {
    const gr = await request.get(`/sessions/${encodeURIComponent(sessionId)}?cwd=${encodeURIComponent(cwd)}`);
    if (gr.status() === 200) break;
    await new Promise((res) => setTimeout(res, 100));
  }
  return { sid: sessionId };
}

test.describe("ACP browser UI (fake agent)", () => {
  test("1. env switch scopes model popover to the active env only", async ({ page }) => {
    await page.goto("/");
    await waitForAcpBackends(page);

    await expect(page.locator('#envSwitch .env-btn[data-env="claude"]')).toHaveAttribute("aria-checked", "true");
    for (const [env, title] of [["claude", "Claude (Alt+1)"], ["agy", "Antigravity (agy) (Alt+2)"]] as const) {
      const btn = page.locator(`#envSwitch .env-btn[data-env="${env}"]`);
      await expect(btn).toHaveAttribute("title", title);
      await expect(btn.locator("svg, img")).toBeVisible();
    }

    // Alt+2 / Alt+1 shortcuts switch environments directly.
    await page.keyboard.press("Alt+Digit2");
    await expect(page.locator('#envSwitch .env-btn[data-env="agy"]')).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Alt+Digit1");
    await expect(page.locator('#envSwitch .env-btn[data-env="claude"]')).toHaveAttribute("aria-checked", "true");

    // Claude env: Claude models + Effort only, no ACP models or switch hints.
    await page.locator("#modelBtn").click();
    const pop = page.locator("#modelPop");
    await expect(pop).toBeVisible();
    await expect(pop.locator(".mi", { hasText: "Opus 5.6" })).toBeVisible();
    await expect(pop.locator('[data-k="effort"]')).toBeVisible();
    await expect(pop.locator(".mi", { hasText: "Fake Neon" })).toHaveCount(0);
    await expect(pop).not.toContainText("starts a new session");

    // agy env: agy models + no thinking level, no Claude models, defaults to auto mode.
    await pickEnv(page, "agy");
    await expect(page.locator("#mode")).toHaveValue("auto");
    await page.locator("#modelBtn").click();
    await expect(pop.locator(".mi", { hasText: "Fake Neon" })).toBeVisible();
    await expect(pop.locator(".mi", { hasText: "Fake Hydrogen" })).toBeVisible();
    await expect(pop).toContainText("No thinking level on this backend");
    await expect(pop.locator(".mi", { hasText: "Opus 5.6" })).toHaveCount(0);
    await expect(pop.locator('[data-k="effort"]')).toHaveCount(0);
  });

  test("2-4. agy session: send, permission, sidebar filter, switch env starts new session, ?session= deep link", async ({ page }) => {
    await page.goto("/");
    await waitForAcpBackends(page);

    // Switch to agy env, pick Fake Neon and send "hello".
    await pickEnv(page, "agy");
    await pickModel(page, "Fake Neon");
    await sendPrompt(page, "hello");

    await expect(page.locator(".text").last()).toContainText("Hello from fake ACP.", { timeout: 20_000 });
    await expect(page.locator(".result .okay")).toHaveCount(1);
    await expect(page.locator("#send")).toHaveText(/Send/, { timeout: 15_000 });

    const sid = await page.evaluate<string>("state.sessionId");
    expect(sid).toMatch(/^agy:/);
    await expect(page.locator("#modelBtn")).toContainText("Fake Neon");
    await expect(page.locator("#hEnv")).toHaveText("Antigravity");
    await expect.poll(() => page.locator("#hEnv img").evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);

    const row = page.locator(`.s[data-id="${sid}"]`);
    await expect(row).toBeVisible();
    await expect(row.locator(".agy-badge")).toContainText("agy");
    await expect(row.locator(".more")).toHaveCount(1);
    await row.locator(".more").click();
    await expect(page.locator('.menu .mi[data-k="delete"]')).toBeVisible();
    await expect(page.locator('.menu .mi[data-k="rename"]')).toHaveCount(0);
    await expect(page.locator('.menu .mi[data-k="fork"]')).toHaveCount(0);
    await expect(page.locator('.menu .mi[data-k="archive"]')).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.locator(".user .rw")).toHaveCount(0);

    // Same session: permission prompt.
    await sendPrompt(page, "please ask permission");
    const card = page.locator(".perm");
    await expect(card).toBeVisible({ timeout: 20_000 });
    await card.getByRole("button", { name: /Yes/ }).click();

    await expect(page.locator(".tool").last()).not.toHaveClass(/running/, { timeout: 20_000 });
    await expect(page.locator(".text").last()).toContainText("Allowed.");
    await expect(page.locator("#send")).toHaveText(/Send/, { timeout: 15_000 });

    // Switching env to Claude while agy session is open starts a new session and filters sidebar.
    await pickEnv(page, "claude");
    await expect(page.locator("#wrap .empty")).toBeVisible();
    expect(await page.evaluate<string | null>("state.sessionId")).toBeNull();
    expect(await page.evaluate<string>("state.env")).toBe("claude");
    await expect(page.locator(`.s[data-id="${sid}"]`)).toHaveCount(0);

    // Switching back to agy shows the agy session in the sidebar again.
    await pickEnv(page, "agy");
    await expect(page.locator(`.s[data-id="${sid}"]`)).toBeVisible();

    // Opening the agy session via /?session=<id> from Claude env switches env to agy and replays history.
    await page.evaluate(() => localStorage.setItem("env", "claude"));
    await page.goto(`/?session=${encodeURIComponent(sid)}`);
    await expect(page.locator('#envSwitch .env-btn[data-env="agy"]')).toHaveAttribute("aria-checked", "true", { timeout: 15_000 });
    expect(await page.evaluate<string>("state.env")).toBe("agy");
    await expect(page.locator(`.s[data-id="${sid}"]`)).toBeAttached({ timeout: 15_000 });
    await expect(page.locator(".user").first()).toContainText("hello", { timeout: 15_000 });
    await expect(page.locator("#wrap")).toContainText("Hello from fake ACP.");
    await expect(page.locator("#wrap")).toContainText("Allowed.");
    await expect(page.locator("#hEnv")).toHaveText("Antigravity");
  });

  test("5b. new agy session whose send fails behind a proxy (HTML 502) shows the error and stops thinking", async ({ page }) => {
    await page.goto("/");
    await waitForAcpBackends(page);
    await pickEnv(page, "agy");
    await page.route("**/prompt", (r) => r.fulfill({ status: 502, contentType: "text/html", body: "<html>Bad gateway</html>" }));
    await sendPrompt(page, "hello behind a proxy");
    await expect(page.locator(".err", { hasText: "HTTP 502" })).toBeVisible();
    await expect(page.locator("#prompt")).toBeEnabled();
    await expect(page.locator("#turnStatus")).toBeHidden();
  });

  test("6. quota error in agy session shows quota banner with fallback buttons", async ({ page }) => {
    await page.goto("/");
    await waitForAcpBackends(page);

    await pickEnv(page, "agy");
    await pickModel(page, "Fake Neon");
    await sendPrompt(page, "trigger quota error");

    const banner = page.locator(".quota-banner");
    await expect(banner).toBeVisible({ timeout: 20_000 });
    await expect(banner.getByRole("button", { name: "Switch to Claude Sonnet" })).toBeVisible();
    // Fake agy agent has no claude-via-agy model, so that button is hidden.
    await expect(banner.getByRole("button", { name: "Use Claude via agy" })).toHaveCount(0);

    // Clicking Switch to Claude Sonnet switches env to claude and starts a new session with the last prompt restored.
    await banner.getByRole("button", { name: "Switch to Claude Sonnet" }).click();
    await expect(page.locator('#envSwitch .env-btn[data-env="claude"]')).toHaveAttribute("aria-checked", "true");
    expect(await page.evaluate<string>("state.env")).toBe("claude");
    expect(await page.evaluate<string>("state.backend")).toBe("claude");
    expect(await page.evaluate<string | null>("state.sessionId")).toBeNull();
    await expect(page.locator("#modelBtn")).toContainText("Sonnet 5.6");
    await expect(page.locator("#prompt")).toHaveValue("trigger quota error");
  });

  test("7. long agy tool titles and paths never overflow horizontally and format cleanly", async ({ page }) => {
    await page.goto("/");
    await waitForAcpBackends(page);

    const longSsh = `ssh -o BatchMode=yes app@example.hypernode.io 'echo "=== RECENT EXCEPTION.LOG ===" && ls -lh /data/web/magento2/var/log/exception.log && php -r "$c = include \\"/data/web/magento2/app/etc/env.php\\"; var_dump($c);" | tail -n 40'`;
    const longFile = "../work/acme/shop/app/code/Acme/Catalog/Plugin/Checkout/PaymentInformationManagementPlugin.php";
    const absFile = "/home/user/work/acme/shop/app/code/Acme/Catalog/Plugin/Checkout/PaymentInformationManagementPlugin.php";
    const unbrokenName = "custom_acp_tool_" + "x".repeat(220);

    await page.evaluate(({ longSsh, longFile, absFile, unbrokenName }) => {
      const w = window as any;
      w.wrap.innerHTML = "";
      w.addTool("t1", longSsh, { CommandLine: longSsh }, "execute");
      w.setToolResult("t1", "ok", false);
      w.addTool("t2", `File ${longFile}`, { Path: absFile }, "read");
      w.setToolResult("t2", "<?php", false);
      w.addTool("t3", unbrokenName, {}, "other");
      w.setToolResult("t3", "done", false);
      w.addTool("t4", "Edit", { file_path: absFile, old_string: "a", new_string: "b" });
      w.setToolResult("t4", "edited", false);
    }, { longSsh, longFile, absFile, unbrokenName });

    // Formatted labels & args (no raw JSON duplication, clickable data-file for PascalCase Path).
    await expect(page.locator('.tool[data-id="t1"] .name')).toHaveText("Run");
    await expect(page.locator('.tool[data-id="t1"] .arg')).toContainText("ssh -o BatchMode=yes");
    await expect(page.locator('.tool[data-id="t1"] pre.in')).toContainText(longSsh);

    await expect(page.locator('.tool[data-id="t2"] .name')).toHaveText("Read");
    await expect(page.locator('.tool[data-id="t2"] .arg')).toHaveText(longFile);
    await expect(page.locator('.tool[data-id="t2"] .arg')).toHaveAttribute("data-file", absFile);

    // Claude Edit keeps its short name intact.
    await expect(page.locator('.tool[data-id="t4"] .name')).toHaveText("Edit");

    // Layout check: no horizontal overflow on #log, #wrap, or any .tool / summary.
    const metrics = await page.evaluate(() => {
      const log = document.getElementById("log")!;
      const wrap = document.getElementById("wrap")!;
      const wrapRect = wrap.getBoundingClientRect();
      const tools = [...wrap.querySelectorAll<HTMLElement>(".tool")].map((t) => {
        const s = t.querySelector<HTMLElement>("summary")!;
        const n = t.querySelector<HTMLElement>(".name")!;
        return {
          id: t.dataset.id,
          toolRight: Math.round(t.getBoundingClientRect().right),
          wrapRight: Math.round(wrapRect.right),
          summaryOverflow: s.scrollWidth - s.clientWidth,
          nameWidth: Math.round(n.getBoundingClientRect().width),
          nameScrollWidth: n.scrollWidth,
        };
      });
      return {
        logOverflow: log.scrollWidth - log.clientWidth,
        tools,
      };
    });

    expect(metrics.logOverflow).toBeLessThanOrEqual(1);
    for (const t of metrics.tools) {
      expect(t.toolRight).toBeLessThanOrEqual(t.wrapRight + 1);
      expect(t.summaryOverflow).toBeLessThanOrEqual(1);
    }
    const claudeEdit = metrics.tools.find((t) => t.id === "t4")!;
    expect(claudeEdit.nameWidth).toBeGreaterThanOrEqual(claudeEdit.nameScrollWidth - 1);
  });

  test("7. defaults to auto mode across all envs and Neon Medium on agy", async ({ page }) => {
    let supplyBackends = false;
    await page.route(/\/sessions(\?|$)/, async (route) => {
      try {
        const resp = await route.fetch();
        const body = await resp.json();
        body.backends = {
          ...body.backends,
          agy: {
            ...(body.backends?.agy || {}),
            available: true,
            models: supplyBackends
              ? [
                  { id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
                  { id: "gemini-4-neon-medium", name: "Gemini 4 Neon (Medium)" },
                  { id: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
                ]
              : [],
            modes: supplyBackends
              ? [
                  { id: "default", name: "Default" },
                  { id: "accept-edits", name: "Accept edits" },
                  { id: "auto", name: "Auto" },
                  { id: "plan", name: "Plan" },
                ]
              : [],
          },
        };
        await route.fulfill({ response: resp, json: body });
      } catch {
        // Test ended while an SSE-triggered /sessions fetch was in flight.
      }
    });

    try {
      await page.goto("/");
      await expect(page.locator("#mode")).toHaveValue("auto");

      // Switch to agy before modes/models finish loading: fallback must not clobber auto default.
      await pickEnv(page, "agy");
      supplyBackends = true;
      await page.evaluate(() => (window as any).loadSessions());

      await expect(page.locator("#mode")).toHaveValue("auto");
      await expect(page.locator("#modelBtn")).toContainText("Gemini 4 Neon (Medium)");
      expect(await page.evaluate<string>("state.acpModel")).toBe("gemini-4-neon-medium");

      // Manual model selection on agy persists across env switches.
      await pickEnv(page, "agy");
      await pickModel(page, "Gemini 4 Neon (High)");
      await pickEnv(page, "claude");
      await pickEnv(page, "agy");
      await expect(page.locator("#modelBtn")).toContainText("Gemini 4 Neon (High)");

      // Fresh reload directly into saved agy env defaults to auto + Gemini 4 Neon (Medium).
      await page.reload();
      await expect(page.locator('#envSwitch .env-btn[data-env="agy"]')).toHaveAttribute("aria-checked", "true");
      await expect(page.locator("#mode")).toHaveValue("auto");
      await expect(page.locator("#modelBtn")).toContainText("Gemini 4 Neon (Medium)");
      expect(await page.evaluate<string>("state.acpModel")).toBe("gemini-4-neon-medium");

      // Opening an existing agy session whose model isn't tracked in sessionModels (e.g. after reload) must not fall back to models[0] (High).
      const curCwd = await page.evaluate<string>("state.cwd");
      const { sid: existingSid } = await createAgySessionViaApi(page.request, curCwd, "existing agy session");
      // First: while sessionModels knows its model ("fake-neon"), opening shows it, and clicking New returns to Medium.
      await page.evaluate(() => (window as any).loadSessions());
      await openFolderOf(page, existingSid);
      await page.locator(`.s[data-id="${existingSid}"]`).click();
      await expect(page.locator("#modelBtn")).toContainText("fake-neon");
      await page.locator("#newBtn").click();
      await expect(page.locator("#modelBtn")).toContainText("Gemini 4 Neon (Medium)");
      expect(await page.evaluate<string>("state.acpModel")).toBe("gemini-4-neon-medium");

      // Second: once sessionModels forgets it (fresh tab / reload), opening must default to Medium, never models[0] (High).
      await page.reload();
      await openFolderOf(page, existingSid);
      await page.locator(`.s[data-id="${existingSid}"]`).click();
      await expect(page.locator("#modelBtn")).toContainText("Gemini 4 Neon (Medium)");
      expect(await page.evaluate<string>("state.acpModel")).toBe("gemini-4-neon-medium");
    } finally {
      await page.unrouteAll({ behavior: "ignoreErrors" });
    }
  });
});

test.describe("Continue in (fake agent)", () => {
  async function openContinueSub(page: Page, sid: string) {
    const row = page.locator(`.s[data-id="${sid}"]`);
    await expect(row).toBeVisible();
    await row.locator(".more").click();
    await page.locator('.menu .mi[data-k="continue"]').click();
    await expect(page.locator(".menu .head")).toBeVisible();
  }

  test("1. Continue in from agy session opens Claude draft with prefilled prompt", async ({ page }) => {
    await page.goto("/");
    await waitForAcpBackends(page);
    await page.evaluate((dir) => (window as any).newSession(dir), CONTINUE_WORK_DIR);
    await pickEnv(page, "agy");
    const { sid } = await createAgySessionViaApi(page.request, CONTINUE_WORK_DIR, "handoff source prompt");
    let promptPosts = 0;
    page.on("request", (req) => {
      if (req.method() === "POST" && new URL(req.url()).pathname === "/prompt") promptPosts++;
    });

    await page.evaluate(() => (window as any).loadSessions());
    const row = page.locator(`.s[data-id="${sid}"]`);
    await expect(row).toBeVisible();
    await row.locator(".t").click();
    await expect.poll(() => page.evaluate<string | null>("state.sessionId")).toBe(sid);
    await expect(page.locator('#envSwitch .env-btn[data-env="agy"]')).toHaveAttribute("aria-checked", "true");

    await openContinueSub(page, sid);
    await expect(page.locator(".menu .head")).toContainText("Continue");
    const claudeItem = page.locator('.menu .mi[data-k="claude"]');
    await expect(claudeItem).toContainText("Claude");
    await expect(claudeItem.locator("kbd")).toHaveText("1");
    await claudeItem.click();

    await expect(page.locator('#envSwitch .env-btn[data-env="claude"]')).toHaveAttribute("aria-checked", "true");
    expect(await page.evaluate<string>("state.env")).toBe("claude");
    expect(await page.evaluate<string | null>("state.sessionId")).toBeNull();
    const prompt = await page.locator("#prompt").inputValue();
    expect(prompt.startsWith("Read `.agent-tmp/handoff-")).toBe(true);
    expect(prompt).toContain("(Antigravity (agy))");
    await expect(page.locator("#handoffChip")).toBeVisible();
    await expect(page.locator(".handoff-chip")).toContainText("handoff source prompt");
    await expect(page.locator(".handoff-chip")).toContainText("Antigravity (agy)");
    await expect(page.locator(".handoff-chip")).toContainText("messages");
    expect(promptPosts).toBe(0);
  });

  test("3. Keyboard C then 1 picks first target", async ({ page }) => {
    await page.goto("/");
    await waitForAcpBackends(page);
    await page.evaluate((dir) => (window as any).newSession(dir), CONTINUE_WORK_DIR);
    await pickEnv(page, "agy");
    const { sid } = await createAgySessionViaApi(page.request, CONTINUE_WORK_DIR, "keyboard continue source");
    let promptPosts = 0;
    page.on("request", (req) => {
      if (req.method() === "POST" && new URL(req.url()).pathname === "/prompt") promptPosts++;
    });

    await page.evaluate(() => (window as any).loadSessions());
    const row = page.locator(`.s[data-id="${sid}"]`);
    await expect(row).toBeVisible();
    await row.locator(".more").click();
    await expect(page.locator('.menu .mi[data-k="continue"]')).toBeVisible();
    await page.keyboard.press("c");
    await expect(page.locator(".menu .head")).toBeVisible();
    await page.keyboard.press("1");
    await expect(page.locator('#envSwitch .env-btn[data-env="claude"]')).toHaveAttribute("aria-checked", "true");
    expect(await page.locator("#prompt").inputValue()).toMatch(/^Read `\.agent-tmp\/handoff-/);
    expect(promptPosts).toBe(0);
  });

  test("4. Chip x clears the prompt", async ({ page }) => {
    await page.goto("/");
    await waitForAcpBackends(page);
    await page.evaluate((dir) => (window as any).newSession(dir), CONTINUE_WORK_DIR);
    await pickEnv(page, "agy");
    const { sid } = await createAgySessionViaApi(page.request, CONTINUE_WORK_DIR, "chip clear source");
    await page.evaluate(() => (window as any).loadSessions());
    await openContinueSub(page, sid);
    await page.locator('.menu .mi[data-k="claude"]').click();
    await expect(page.locator("#handoffChip")).toBeVisible();
    await expect(page.locator("#prompt")).not.toHaveValue("");
    await page.locator(".handoff-chip .x").click();
    await expect(page.locator("#prompt")).toHaveValue("");
    await expect(page.locator("#handoffChip")).toBeHidden();
  });

});
