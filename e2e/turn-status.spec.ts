import { test, expect, type Page } from "@playwright/test";

// Client-only check: the turn status row lives inside the composer box, not in a separate bar.
async function boot(page: Page) {
  await page.goto("/");
  await page.waitForFunction("typeof renderTurnStatus === 'function' && !!document.getElementById('turnStatus')");
  // The SSE replay clears runs on `hello`; wait for `synced` before injecting a fake run.
  await page.waitForFunction("typeof syncing === 'boolean' && !syncing && connects > 0");
}

test("composer placeholder is short and smaller than the prompt text", async ({ page }) => {
  await boot(page);
  const prompt = page.locator("#prompt");
  await expect(prompt).toHaveAttribute("placeholder", "Ask Monkey");
  const sizes = await prompt.evaluate((el) => ({
    text: getComputedStyle(el).fontSize,
    placeholder: getComputedStyle(el, "::placeholder").fontSize,
  }));
  expect(sizes.placeholder).toBe("13px");
  expect(parseFloat(sizes.placeholder)).toBeLessThan(parseFloat(sizes.text));
});

test("turn status shows inside the box while busy, then hides when idle", async ({ page }) => {
  await boot(page);

  await page.evaluate(`
    state.sessionId = "fake-turn-status-session";
    runs.set(state.sessionId, {
      startedAt: Date.now() - 12000,
      events: [{ type: "thinking", text: "thinking" }],
    });
    renderTurnStatus();
  `);

  const status = page.locator("#turnStatus");
  await expect(status).toBeVisible();
  await expect(status).toHaveAttribute("data-state", "thinking");
  await expect(status.locator(".turn-label")).toHaveText("Monkey is thinking…");
  await expect(status.locator(".turn-time")).toHaveText(/^00:1[12]$/);
  await expect(status.locator(".turn-monkey .monkey[data-state='thinking']")).toBeAttached();
  expect(await status.evaluate((el) => el.closest("#box") !== null)).toBe(true);

  await page.evaluate(`
    runs.delete(state.sessionId);
    renderTurnStatus();
  `);
  await expect(status).toBeHidden();
});
