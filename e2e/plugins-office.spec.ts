import { test, expect } from "@playwright/test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PLUGINS_FILE = join(tmpdir(), "csw-plugins-e2e.json");

test.describe("Session Office plugin", () => {
  test.beforeAll(() => {
    rmSync(PLUGINS_FILE, { force: true });
  });

  test.afterAll(() => {
    rmSync(PLUGINS_FILE, { force: true });
  });

  test("when disabled by default, office.js is served by API but not loaded by the page", async ({ page, request }) => {
    const res = await request.get("/plugins/session-office/office.js");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("text/javascript");

    await page.goto("/");
    await expect(page.locator("#wrap .empty")).toBeVisible();

    await expect(page.locator('script[src="/plugins/session-office/office.js"]')).toHaveCount(0);
    await expect(page.locator('#pluginBtns button[title="Session Office"]')).toHaveCount(0);
  });

  test("enable, open Room/Floor, drive synthetic SSE events, and close view", async ({ page, request }) => {
    const enableRes = await request.put("/api/plugins/session-office", { data: { enabled: true } });
    expect(enableRes.status()).toBe(200);

    try {
      await page.goto("/");
      const headerBtn = page.locator('#pluginBtns button[title="Session Office"]');
      await expect(headerBtn).toBeVisible();

      await headerBtn.click();
      const view = page.locator("#pluginView");
      await expect(view).toBeVisible();
      await expect(page.locator("#log")).toBeHidden();

      const roomTab = view.getByRole("tab", { name: "Room" });
      const floorTab = view.getByRole("tab", { name: /^Floor/ });
      await expect(roomTab).toBeVisible();
      await expect(floorTab).toBeVisible();

      const actor = view.locator('#soRoomStage [data-el="actor"]');
      await expect(view.locator('#soRoomStage [data-el="actorSvg"]')).toBeVisible();
      await expect(view.locator("#soEmptyHint")).toBeVisible();
      await expect(view.locator("#soEmptyHint")).toContainText("Start or open a session");

      // Crispness invariants: no bitmap scale() on .so-iso-scale, and name plate is in 2D .so-labels overlay
      const isoTransform = await view.locator("#soRoomStage .so-iso-scale").evaluate((el) => getComputedStyle(el).transform);
      expect(isoTransform === "none" || /^matrix\(1,\s*0,\s*0,\s*1,/.test(isoTransform)).toBe(true);
      await expect(view.locator('#soRoomStage .so-labels [data-el="plate"]')).toBeVisible();
      await expect(view.locator('#soRoomStage .so-iso-world [data-el="plate"]')).toHaveCount(0);

      const sid = "fake-office-sid-1";
      await page.evaluate((id) => {
        (window as any).Plugins.emit("session", { sid: id, cwd: "/tmp/demo-app" });
      }, sid);

      await expect(view.locator("#soEmptyHint")).toBeHidden();

      // 1. busy
      await page.evaluate((id) => {
        (window as any).Plugins.emit("event", { sid: id, type: "busy" });
      }, sid);
      await expect(actor).toHaveAttribute("data-status", "working");

      // 2. tool Read -> cabinet
      await page.evaluate((id) => {
        (window as any).Plugins.emit("event", {
          sid: id,
          type: "tool",
          id: "t-read",
          name: "Read",
          input: { file_path: "CLAUDE.md" },
        });
      }, sid);
      await expect(actor).toHaveAttribute("data-station", "cabinet");
      await expect(view.locator('#soRoomStage [data-el="cab"]')).toHaveClass(/so-active/);

      // 3. tool Bash -> terminal
      await page.evaluate((id) => {
        (window as any).Plugins.emit("event", {
          sid: id,
          type: "tool",
          id: "t-bash",
          name: "Bash",
          input: { command: "npm test" },
        });
      }, sid);
      await expect(actor).toHaveAttribute("data-station", "terminal");
      await expect(view.locator('#soRoomStage [data-el="term"]')).toHaveClass(/so-active/);
      await expect(view.locator('#soRoomStage [data-el="termLines"]')).toContainText("$ npm test");

      // 4. permission -> card visible, raised hand / amber lamp
      await page.evaluate((id) => {
        (window as any).Plugins.emit("event", {
          sid: id,
          type: "permission",
          id: "perm-1",
          name: "Bash",
          input: { command: "npm test" },
        });
      }, sid);
      await expect(actor).toHaveAttribute("data-status", "permission");
      const permCard = view.locator("#soPermCard");
      await expect(permCard).toBeVisible();
      await expect(permCard).toContainText("Bash: npm test");

      // 5. permission_done -> card gone
      await page.evaluate((id) => {
        (window as any).Plugins.emit("event", {
          sid: id,
          type: "permission_done",
          id: "perm-1",
        });
      }, sid);
      await expect(permCard).toBeHidden();
      await expect(actor).toHaveAttribute("data-status", "working");

      // 6. result -> chair, done, stats & log lines
      await page.evaluate((id) => {
        (window as any).Plugins.emit("event", {
          sid: id,
          type: "result",
          subtype: "success",
          cost: 0.0123,
          turns: 2,
        });
      }, sid);
      await expect(actor).toHaveAttribute("data-station", "chair");
      await expect(actor).toHaveAttribute("data-status", "done");
      await expect(view.locator("#soStat1Val")).toHaveText("$0.0123");
      await expect(view.locator("#soStat2Val")).toHaveText("2");
      await expect(view.locator("#soLogList .so-log-row")).toHaveCount(5);

      // Floor tab shows card for the sid
      await floorTab.click();
      const floorCard = view.locator(`#soFloorGrid .so-mini-card[data-sid="${sid}"]`);
      await expect(floorCard).toBeVisible();
      await expect(floorCard.locator(".so-mini-badge")).toHaveText("Done");

      // Close view -> chat log visible again
      await page.getByRole("button", { name: "Close view" }).click();
      await expect(view).toBeHidden();
      await expect(page.locator("#log")).toBeVisible();
    } finally {
      await request.put("/api/plugins/session-office", { data: { enabled: false } });
    }
  });

  test("v2: thinking delta merge, clickable details pane, agy background simulation, and full-size room", async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1400, height: 860 });
    const enableRes = await request.put("/api/plugins/session-office", { data: { enabled: true } });
    expect(enableRes.status()).toBe(200);

    try {
      await page.goto("/");
      await page.locator('#pluginBtns button[title="Session Office"]').click();
      const view = page.locator("#pluginView");
      await expect(view).toBeVisible();

      // (d) At 1400x860 the room's bounding box height is > 60% of the stage height
      const ratio = await view.locator("#soRoomStage").evaluate((stage) => {
        const sr = stage.getBoundingClientRect();
        const parts = [...stage.querySelectorAll(".so-iso-floor, .so-iso-wall-l, .so-iso-wall-r")];
        let minY = Infinity;
        let maxY = -Infinity;
        for (const el of parts) {
          const r = el.getBoundingClientRect();
          if (r.top < minY) minY = r.top;
          if (r.bottom > maxY) maxY = r.bottom;
        }
        return (maxY - minY) / sr.height;
      });
      expect(ratio).toBeGreaterThan(0.6);

      const sid = "fake-office-v2-sid";
      await page.evaluate((id) => {
        (window as any).Plugins.emit("session", { sid: id, cwd: "/tmp/demo-v2" });
        (window as any).Plugins.emit("event", { sid: id, type: "busy" });
        // (a) Thinking deltas merge into ONE log entry
        (window as any).Plugins.emit("event", { sid: id, type: "thinking", text: "Thin" });
        (window as any).Plugins.emit("event", { sid: id, type: "thinking", text: "king about it" });
      }, sid);

      const thinkRows = view.locator("#soLogList .so-log-row", { hasText: "Thinking" });
      await expect(thinkRows).toHaveCount(1);
      await expect(thinkRows.first()).toContainText("Thinking about it");
      await expect(view.locator("#soNowBar")).toContainText("Thinking about it");

      // (b) Click a Bash log entry -> details pane shows command and after tool_result shows output; Back returns to log
      await page.evaluate((id) => {
        (window as any).Plugins.emit("event", {
          sid: id,
          type: "tool",
          id: "t-bash-v2",
          name: "Bash",
          input: { command: "echo hello-v2 && ls -la" },
        });
      }, sid);

      const bashRow = view.locator("#soLogList .so-log-row", { hasText: "echo hello-v2" });
      await expect(bashRow).toHaveCount(1);
      await bashRow.click();

      const details = view.locator("#soDetailsPane");
      await expect(details).toBeVisible();
      await expect(details).toContainText("echo hello-v2 && ls -la");
      await expect(details).toContainText("Running");

      // Emit tool_result while details pane is open -> output updates live
      await page.evaluate((id) => {
        (window as any).Plugins.emit("event", {
          sid: id,
          type: "tool_result",
          id: "t-bash-v2",
          content: "hello-v2\ntotal 42",
          isError: false,
        });
      }, sid);
      await expect(details).toContainText("hello-v2");
      await expect(details).toContainText("total 42");
      await expect(details).toContainText("Done");

      // Back button returns to log (and plugin view stays open)
      await details.getByRole("button", { name: "Back to events" }).click();
      await expect(details).toBeHidden();
      await expect(view).toBeVisible();

      // Re-open details and test Esc closes details without closing pluginView
      await bashRow.click();
      await expect(details).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(details).toBeHidden();
      await expect(view).toBeVisible();

      // (c) agy simulation (background Bash)
      await page.evaluate((id) => {
        (window as any).Plugins.emit("event", {
          sid: id,
          type: "tool",
          id: "t-agy-bg",
          name: "Bash",
          input: {
            command: "AGY_KIND=hard ~/.claude/agy/run.sh /tmp/b.md proj/x",
            run_in_background: true,
          },
        });
      }, sid);

      const agyPlate = view.locator('#soRoomStage [data-el="agyPlate0"]');
      await expect(agyPlate).toBeVisible();
      await expect(agyPlate).toContainText("agy · hard");
      await expect(view.locator('#soRoomStage [data-el="agySlot0"]')).toHaveClass(/so-visible/);
      await expect(view.locator('#soRoomStage [data-el="agyScreenLbl"]')).toBeVisible();

      // tool_result arrives for background launch -> colleague stays visible
      await page.evaluate((id) => {
        (window as any).Plugins.emit("event", {
          sid: id,
          type: "tool_result",
          id: "t-agy-bg",
          content: "Started background task",
          isError: false,
        });
      }, sid);
      await expect(agyPlate).toBeVisible();
      await expect(agyPlate).toContainText("agy · hard");

      // Claude's turn ends while agy still runs -> "Waiting for agy", not "Done"
      await page.evaluate((id) => {
        (window as any).Plugins.emit("event", { sid: id, type: "result", subtype: "success", turns: 1 });
      }, sid);
      const headState = view.locator("#soHeadState");
      await expect(headState).toContainText("Waiting for agy");

      // task_done arrives -> colleague leaves and is gone
      await page.evaluate((id) => {
        (window as any).Plugins.emit("event", {
          sid: id,
          type: "task_done",
          taskId: "bg-1",
          toolUseId: "t-agy-bg",
          status: "completed",
        });
      }, sid);
      await expect(agyPlate).toBeHidden();
      await expect(view.locator('#soRoomStage [data-el="agySlot0"]')).not.toHaveClass(/so-visible/);
      await expect(headState).toContainText("Done");
    } finally {
      await request.put("/api/plugins/session-office", { data: { enabled: false } });
    }
  });

  for (const [name, width] of [["next to a side panel", 1160], ["on a phone", 390], ["on a small phone", 360]] as const) {
    test(`header buttons stay reachable with every plugin on, ${name}`, async ({ page, request }) => {
      const ids = ["session-office", "seasonal-effects"];
      for (const id of ids) await request.put(`/api/plugins/${id}`, { data: { enabled: true } });
      try {
        await page.setViewportSize({ width, height: 700 });
        await page.goto("/");
        await expect(page.locator("#pluginBtns button")).toHaveCount(2);
        await page.waitForFunction("connects > 0 && !syncing");
        if (width > 760) await page.locator("#termBtn").click();
        // Set the title and measure in one step: a render in between would clear it.
        const cut = await page.evaluate(() => {
          document.getElementById("hTitle")!.textContent = "A long session title that needs room in the header";
          const branch = document.getElementById("hBranch")!;
          branch.hidden = false; branch.textContent = "main";
          const right = document.querySelector("main")!.getBoundingClientRect().right;
          return [...document.querySelectorAll<HTMLElement>("header button")].filter((b) => b.checkVisibility() && b.getBoundingClientRect().right > right).map((b) => b.title);
        });
        expect(cut).toEqual([]);
      } finally {
        for (const id of ids) await request.put(`/api/plugins/${id}`, { data: { enabled: false } });
      }
    });
  }
});
