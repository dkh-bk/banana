import { test, expect, type Page } from "@playwright/test";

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

test("Quick Chat is hidden until it is turned on in Settings", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction("urlReady === true");
  await expect(page.locator("#qcFab")).toBeHidden();
  await page.keyboard.press("Alt+KeyM");
  await expect(page.locator("#qcPop")).toBeHidden();

  const box = page.locator("#setQuickChat");
  const flip = () => box.evaluate((el) => (el as HTMLInputElement).click());
  await expect(box).not.toBeChecked();
  await flip();
  await expect(page.locator("#qcFab")).toBeVisible();
  await page.reload();
  await expect(box).toBeChecked();
  await page.locator("#qcFab").click();
  await expect(page.locator("#qcPop")).toBeVisible();

  await flip();
  await expect(page.locator("#qcPop")).toBeHidden();
  await expect(page.locator("#qcFab")).toBeHidden();
  await flip();
  await expect(page.locator("#qcFab")).toBeVisible();
  await expect(page.locator("#qcPop")).toBeHidden(); // turned off means closed
});

test.describe("Quick Chat (Monkey Assistant)", () => {
  test.beforeEach(({ page }) => page.addInitScript(() => localStorage.setItem("quickChat", "1")));

  test("opens via launcher and Alt+M, closes without confirm when empty, defaults to main env", async ({ page }) => {
    await page.goto("/");
    await waitForAcpBackends(page);

    await expect(page.locator("#qcFab")).toBeVisible();
    await expect(page.locator("#qcPop")).toBeHidden();

    // Switch main env to agy before opening Quick Chat: Quick Chat inherits agy as default
    await page.locator('#envSwitch .env-btn[data-env="agy"]').click();

    await page.locator("#qcFab").click();
    await expect(page.locator("#qcPop")).toBeVisible();
    await expect(page.locator('#qcEnvBar [data-qc-env="agy"]')).toHaveAttribute("aria-selected", "true");

    // Empty chat closes immediately without confirmation overlay
    await page.locator("#qcClose").click();
    await expect(page.locator("#qcConfirm")).toBeHidden();
    await expect(page.locator("#qcPop")).toBeHidden();

    // Alt+M shortcut toggles Quick Chat open and closed
    await page.keyboard.press("Alt+KeyM");
    await expect(page.locator("#qcPop")).toBeVisible();
    await page.keyboard.press("Alt+KeyM");
    await expect(page.locator("#qcPop")).toBeHidden();
  });

  test("minimal chat hides thinking/tools, locks env after first message, hides from sidebar, handles permission, and deletes on close", async ({ page, request }) => {
    await page.goto("/");
    await waitForAcpBackends(page);

    await page.locator("#qcFab").click();
    await expect(page.locator("#qcPop")).toBeVisible();

    // Switch env inside Quick Chat before first message
    await page.locator('#qcEnvBar [data-qc-env="agy"]').click();
    await expect(page.locator('#qcEnvBar [data-qc-env="agy"]')).toHaveAttribute("aria-selected", "true");

    // Send first prompt (fake-acp emits thought + tool_call + tool_call_update + text)
    await page.locator("#qcInput").fill("quick ram check");
    await page.locator("#qcInput").press("Enter");

    await expect(page.locator("#qcMsgs .qc-msg.user")).toHaveText("quick ram check");
    await expect(page.locator("#qcMsgs .qc-msg.asst")).toContainText("Hello from fake ACP.", { timeout: 15_000 });
    await expect(page.locator("#qcStatus")).toBeHidden();

    // No thinking or tool cards rendered inside Quick Chat
    await expect(page.locator("#qcPop .think, #qcPop .tool")).toHaveCount(0);
    await expect(page.locator("#qcPop")).not.toContainText("Thinking about it.");
    await expect(page.locator("#qcPop")).not.toContainText("write_file hello.txt");

    // Env switcher is now locked to an agy tag + New button
    await expect(page.locator("#qcEnvBar .qc-seg")).toHaveCount(0);
    await expect(page.locator("#qcEnvBar .qc-env-tag")).toContainText("agy");
    await expect(page.locator("#qcNewBtn")).toBeVisible();

    // Quick Chat session must NOT pollute the main sidebar even when main env is agy
    await page.locator('#envSwitch .env-btn[data-env="agy"]').click();
    await page.evaluate(() => (window as any).loadSessions());
    await expect(page.locator("#projects .s", { hasText: "quick ram check" })).toHaveCount(0);

    // Inline permission approval for important actions
    await page.locator("#qcInput").fill("please ask permission");
    await page.locator("#qcInput").press("Enter");
    const permCard = page.locator("#qcPerms .qc-perm");
    await expect(permCard).toBeVisible({ timeout: 15_000 });
    await expect(permCard).toContainText("npm test");
    await permCard.locator('[data-qc-ans="y"]').click();
    await expect(page.locator("#qcMsgs .qc-msg.asst").last()).toContainText("Allowed.", { timeout: 15_000 });

    // Minimize preserves conversation
    await page.locator("#qcMin").click();
    await expect(page.locator("#qcPop")).toBeHidden();
    await page.locator("#qcFab").click();
    await expect(page.locator("#qcPop")).toBeVisible();
    await expect(page.locator("#qcMsgs .qc-msg.user")).toHaveCount(2);

    // Capture the quick chat session ID via /sessions quickChatCwd before deleting
    const qcCwd = await page.evaluate<string>("state.quickChatCwd");
    expect(qcCwd).toContain("quick-chat");

    // Closing asks for confirmation; Cancel keeps it open; Delete & close deletes session and closes
    await page.locator("#qcClose").click();
    await expect(page.locator("#qcConfirm")).toBeVisible();
    const delColor = await page.locator("#qcConfirmDel").evaluate((el) => getComputedStyle(el).color);
    expect(delColor).toBe("rgb(255, 255, 255)");
    await page.locator("#qcCancelClose").click();
    await expect(page.locator("#qcConfirm")).toBeHidden();
    await expect(page.locator("#qcPop")).toBeVisible();

    let deletedSid = "";
    page.on("request", (req) => {
      const m = req.url().match(/\/sessions\/([^/]+)\/delete$/);
      if (m) deletedSid = decodeURIComponent(m[1]);
    });

    await page.locator("#qcClose").click();
    await page.locator("#qcConfirmDel").click();
    await expect(page.locator("#qcPop")).toBeHidden();
    expect(deletedSid).toMatch(/^agy:/);

    // Confirm deleted on server (deleting again returns 404)
    const checkDel = await request.post(`/sessions/${encodeURIComponent(deletedSid)}/delete`, { data: {} });
    expect(checkDel.status()).toBe(404);

    // Re-opening starts a fresh empty session with unlocked env switcher
    await page.locator("#qcFab").click();
    await expect(page.locator("#qcPop .qc-empty")).toBeVisible();
    await expect(page.locator("#qcEnvBar .qc-seg")).toBeVisible();
  });

  for (const [width, height] of [[1160, 600], [1500, 600]]) {
    test(`popup stays inside a ${width}x${height} window`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.goto("/");
      await page.locator("#qcFab").click();
      await expect(page.locator("#qcPop")).toBeVisible();
      await expect.poll(async () => (await page.locator("#qcPop").boundingBox())!.y).toBeGreaterThanOrEqual(0);
    });
  }

  test("drag-resizes popup from top-left corner, persists size, and resets on double-click", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await page.locator("#qcFab").click();
    const pop = page.locator("#qcPop");
    await expect(pop).toBeVisible();

    const popSize = () => pop.evaluate((el: HTMLElement) => ({ width: el.offsetWidth, height: el.offsetHeight }));
    const before = await popSize();

    const handle = pop.locator(".qc-rz-tl");
    const hb = await handle.boundingBox();
    expect(hb).not.toBeNull();
    const cx = hb!.x + hb!.width / 2;
    const cy = hb!.y + hb!.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx - 120, cy - 90, { steps: 5 });
    await page.mouse.up();

    const after = await popSize();
    expect(after.width).toBeGreaterThan(before.width + 80);
    expect(after.height).toBeGreaterThan(before.height + 60);

    // Persists across reload
    await page.reload();
    await page.locator("#qcFab").click();
    const persisted = await popSize();
    expect(Math.abs(persisted.width - after.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(persisted.height - after.height)).toBeLessThanOrEqual(2);

    // Double-click resets back to default size
    await pop.locator(".qc-rz-tl").dblclick();
    const reset = await popSize();
    expect(reset.width).toBe(before.width);
    expect(reset.height).toBe(before.height);
  });

  test("comes back after a reload, idle or in the middle of a turn, and can still be deleted", async ({ page, request }) => {
    await page.goto("/");
    await waitForAcpBackends(page);
    await page.locator("#qcFab").click();
    await page.locator('#qcEnvBar [data-qc-env="agy"]').click();
    await page.locator("#qcInput").fill("first question");
    const sent = page.waitForResponse((r) => r.url().endsWith("/prompt"));
    await page.locator("#qcInput").press("Enter");
    const { sessionId: sid } = await (await sent).json();
    await expect(page.locator("#qcMsgs .qc-msg.asst")).toContainText("Hello from fake ACP.");
    await expect(page.locator("#qcStatus")).toBeHidden();

    await page.reload();
    await page.locator("#qcFab").click();
    await expect(page.locator("#qcMsgs .qc-msg.user")).toHaveText("first question");
    await expect(page.locator("#qcMsgs .qc-msg.asst")).toContainText("Hello from fake ACP.");
    await expect(page.locator("#qcEnvBar .qc-env-tag")).toContainText("agy");

    await page.locator("#qcInput").fill("slow one");
    await page.locator("#qcInput").press("Enter");
    await expect(page.locator("#qcMsgs .qc-msg.asst").last()).toContainText("tick");
    await page.reload();
    await page.locator("#qcFab").click();
    await expect(page.locator("#qcMsgs .qc-msg.user").last()).toHaveText("slow one");
    await expect(page.locator("#qcMsgs .qc-msg.asst").last()).toContainText("tick");
    await expect(page.locator("#qcStatus")).toBeHidden({ timeout: 15_000 });
    const ticks = await page.locator("#qcMsgs .qc-msg.asst").last().textContent();
    expect(ticks!.match(/tick/g)).toHaveLength(50); // nothing lost or doubled by the replay

    await page.locator("#qcClose").click();
    await page.locator("#qcConfirmDel").click();
    await expect(page.locator("#qcPop")).toBeHidden();
    await page.reload();
    await page.locator("#qcFab").click();
    await expect(page.locator("#qcMsgs .qc-msg")).toHaveCount(0);
    expect((await request.get(`/sessions/${encodeURIComponent(sid)}`)).ok()).toBe(false);
  });

  test("a saved Claude chat comes back from its transcript; a deleted one is forgotten", async ({ page }) => {
    const sid = crypto.randomUUID();
    let items: object[] = [
      { type: "user", message: { content: "how much RAM?" } },
      { type: "user", is_meta: true, message: { content: "hidden note" } },
      { type: "assistant", message: { content: [{ type: "text", text: "Let me look." }, { type: "tool_use", id: "t", name: "Bash", input: {} }] } },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: "32G" }] } },
      { type: "assistant", message: { content: [{ type: "text", text: "32 GB." }] } },
    ];
    await page.route(`**/sessions/${sid}?*`, (r) => r.fulfill({ json: { items, total: items.length, start: 0, hasMore: false } }));
    await page.goto("/");
    await page.evaluate((s) => localStorage.setItem("qcSession", JSON.stringify({ sid: s, env: "claude", model: "haiku", label: "Haiku" })), sid);
    await page.reload();
    await page.locator("#qcFab").click();
    await expect(page.locator("#qcMsgs .qc-msg.user")).toHaveText(["how much RAM?"]);
    await expect(page.locator("#qcMsgs")).toContainText("Let me look.");
    await expect(page.locator("#qcMsgs")).toContainText("32 GB.");
    items = [];
    await page.reload();
    await page.locator("#qcFab").click();
    await expect(page.locator("#qcBody .qc-empty")).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("qcSession"))).toBeNull();
  });
});
