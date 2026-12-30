import { test, expect, type Page } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { homedir } from "node:os";

// The repo folder: "claude-sdk-app" in the main checkout, the branch name in a worktree.
const REPO = basename(process.cwd());
const REPO_HOME = "~/" + relative(homedir(), process.cwd()); // as the header shows it
import { crc32, deflateSync } from "node:zlib";
import { expandedSteps } from "./expanded-steps.js";

test.use(expandedSteps);

// Solid-color RGB PNG built with stdlib only.
function solidPng(size: number, [r, g, b]: number[]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const td = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0); td.copy(out, 4); out.writeUInt32BE(crc32(td), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array(size).fill([r, g, b]).flat())]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(Array(size).fill(row)))), chunk("IEND", Buffer.alloc(0)),
  ]);
}
const RED_PNG = solidPng(64, [220, 20, 20]);

// Agent tests run inside this folder (must live under $HOME, see safeDir in server.ts).
const SANDBOX = join(import.meta.dirname, "..", "e2e-sandbox");

test.beforeAll(() => {
  rmSync(SANDBOX, { recursive: true, force: true });
  mkdirSync(SANDBOX);
});

async function openSandbox(page: Page) {
  await page.goto("/");
  await expect(page.locator("#projBtn")).toContainText(REPO);
  await page.locator("#projBtn").click();
  await page.getByText("Open folder…").click();
  await page.locator('#dirs [data-go$="/e2e-sandbox"]').click(); // row text is "📁 e2e-sandbox"
  await expect(page.locator("#dirInfo")).toContainText("e2e-sandbox");
  await page.getByRole("button", { name: "Open here" }).click();
  await expect(page.locator("#projBtn")).toContainText("e2e-sandbox");
  await pickModel(page, "Haiku 5.5"); // cheap + fast for tests
  await page.locator("#mode").selectOption("default"); // Manual: the agent tests need permission prompts
}

async function pickModel(page: Page, label: string) {
  await page.locator("#modelBtn").click();
  await page.locator("#modelPop .mi", { hasText: label }).click();
  await expect(page.locator("#modelBtn")).toContainText(label);
}

async function pickEffort(page: Page, label: string) {
  await page.locator("#modelBtn").click();
  await page.locator('#modelPop [data-k="effort"]').click();
  await page.locator("#modelPop .mi", { hasText: label }).click();
  await expect(page.locator("#modelBtn")).toContainText(label);
}

async function send(page: Page, text: string) {
  await page.locator("#prompt").fill(text);
  await page.locator("#prompt").press("Enter");
}

test.describe("UI (no model calls)", () => {
  test("stop clears a turn the server no longer runs (lost idle event)", async ({ page, request }) => {
    const sid = "00000000-0000-4000-8000-00000000e2e5";
    const r = await request.post("/interrupt", { data: { sid } });
    expect(await r.json()).toMatchObject({ ok: true, running: false });
    await page.goto("/");
    await page.waitForFunction("connects > 0 && !syncing"); // the stream's replay would reset runs
    // The page believes this session is running, as after a dropped event stream.
    await page.evaluate(`state.sessionId = "${sid}"; onEvent({ data: JSON.stringify({ type: "busy", sid: "${sid}", before: 0 }) }); render();`);
    await expect(page.locator("#send")).toHaveClass(/stop/);
    await page.locator("#send").click();
    await expect(page.locator("#send")).not.toHaveClass(/stop/);
    expect(await page.evaluate(`runs.has("${sid}")`)).toBe(false);
  });

  test("reconnects the event stream after it closes", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#send")).toBeVisible();
    await page.waitForFunction("es && es.readyState === EventSource.OPEN");
    const before = await page.evaluate<number>("connects");
    await page.evaluate("es.close(); es.onerror()"); // what the browser does after a 401 / proxy error page
    await page.waitForFunction(`connects > ${before} && es.readyState === EventSource.OPEN`, null, { timeout: 5000 });
  });

  test("copy buttons copy a code block and the whole reply", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/");
    await expect(page.locator("#wrap .empty")).toBeVisible();
    await page.evaluate(() => (window as any).addText("Run:\n\n```\nnpm run logout\n```", true));
    const read = () => page.evaluate(() => navigator.clipboard.readText());
    await page.locator(".text .code").hover();
    await page.locator(".text .code .cp").click();
    expect(await read()).toBe("npm run logout");
    await page.locator(".text").hover();
    await page.locator(".text .msgcp").click();
    expect(await read()).toBe("Run:\n\n```\nnpm run logout\n```");
  });

  test("rewind popup keeps its counts on one line and Cancel inside", async ({ page }) => {
    await page.route("**/rewind", (r) => r.fulfill({ json: { files: { canRewind: true, filesChanged: ["/tmp/a.ts"], insertions: 2, deletions: 1 } } }));
    await page.goto("/");
    await page.waitForFunction("connects > 0 && !syncing");
    await page.evaluate(`state.sessionId = "00000000-0000-4000-8000-00000000e2e7"; addUser("hello", [], "00000000-0000-4000-8000-00000000e2e8"); openRw(document.querySelector("#wrap > .user"));`);
    const pop = page.locator(".rwpop");
    const add = (await pop.locator(".add").boundingBox())!, del = (await pop.locator(".del").boundingBox())!;
    expect(Math.abs(add.y - del.y)).toBeLessThan(2);
    const box = (await pop.boundingBox())!, cancel = (await pop.getByRole("button", { name: "Cancel" }).boundingBox())!;
    expect(cancel.y).toBeGreaterThan(del.y);
    expect(cancel.x).toBeGreaterThanOrEqual(box.x);
    expect(cancel.y + cancel.height).toBeLessThanOrEqual(box.y + box.height);
  });

  test("renders draft block as copyable card", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/");
    await expect(page.locator("#wrap .empty")).toBeVisible();
    await page.evaluate(() => (window as any).addText("Here:\n\n```draft\nHi **Olive**,\nthanks\n```", true));
    await expect(page.locator(".text .draft")).toBeVisible();
    const read = () => page.evaluate(() => navigator.clipboard.readText());
    await page.locator('.text .draft button[data-copy="md"]').click();
    expect(await read()).toBe("Hi **Olive**,\nthanks");
    await page.locator('.text .draft button[data-copy="text"]').click();
    const plain = await read();
    expect(plain).toBe("Hi Olive,\nthanks");
    expect(plain).not.toContain("**");
  });

  test("renders the client-draft show_draft tool call as a draft card", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/");
    await expect(page.locator("#wrap .empty")).toBeVisible();
    await page.evaluate(() => {
      (window as any).addTool("t1", "mcp__client-draft__show_draft", { title: "Comment to Paw", markdown: "Hi **Paw**,\n\n```\ncode\n```\nthanks" });
      (window as any).setToolResult("t1", "The draft is shown to the user");
    });
    const card = page.locator(".draft");
    await expect(card).toBeVisible();
    await expect(card.locator(".draft-h")).toContainText("Comment to Paw");
    await expect(card.locator(".draft-b strong")).toHaveText("Paw");
    await card.locator('button[data-copy="md"]').click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Hi **Paw**,\n\n```\ncode\n```\nthanks");
  });

  test("autolinks bare URLs excluding trailing punctuation", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#wrap .empty")).toBeVisible();
    await page.evaluate(() => (window as any).addText("See https://example.com/a?b=1.", true));
    const link = page.locator('.text a[href="https://example.com/a?b=1"]');
    await expect(link).toBeVisible();
    await expect(link).toHaveText("https://example.com/a?b=1");
    await expect(page.locator(".text")).toContainText("See https://example.com/a?b=1.");
  });

  test("renders file path inline code with click to open", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#wrap .empty")).toBeVisible();
    await page.evaluate(() => (window as any).addText("Edit `public/app.css` and `npm run e2e`", true));
    const paths = page.locator(".text code.path");
    await expect(paths).toHaveCount(1);
    await expect(paths).toHaveAttribute("data-path", "public/app.css");
    await expect(page.locator("#files")).toBeHidden();
    await paths.click();
    await expect(page.locator("#files")).not.toBeHidden();
  });

  test("displays code language badge and copies code", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/");
    await expect(page.locator("#wrap .empty")).toBeVisible();
    await page.evaluate(() => (window as any).addText("```bash\necho hi\n```", true));
    await expect(page.locator(".code .lang")).toHaveText("bash");
    const read = () => page.evaluate(() => navigator.clipboard.readText());
    await page.locator(".text .code").hover();
    await page.locator(".text .code .cp:not(.run)").click();
    expect(await read()).toBe("echo hi");
  });

  test("wraps hr-delimited section with copy button", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/");
    await expect(page.locator("#wrap .empty")).toBeVisible();
    await page.evaluate(() => (window as any).addText("Intro\n\n---\n\nPart **one**\n\n---\n\nEnd", true));
    const sects = page.locator(".text .sect");
    await expect(sects).toHaveCount(1);
    const read = () => page.evaluate(() => navigator.clipboard.readText());
    await sects.hover();
    await sects.locator(".cp").click();
    expect(await read()).toBe("Part **one**");
  });
  test("loads with default folder and sessions grouped by project", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#hCwd")).toHaveText(REPO_HOME);
    await expect(page.locator(`.proj[data-cwd$="/${REPO}"]`)).toBeAttached();
    await expect(page.locator(".empty")).toContainText("New session");
  });

  test("Shift+Tab cycles permission mode", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#hMode")).toHaveText("Auto");
    await page.keyboard.press("Shift+Tab");
    await expect(page.locator("#hMode")).toHaveText("Manual");
    await page.keyboard.press("Shift+Tab");
    await expect(page.locator("#hMode")).toHaveText("Accept edits");
    await page.keyboard.press("Shift+Tab");
    await expect(page.locator("#hMode")).toHaveText("Plan mode");
    await page.keyboard.press("Shift+Tab");
    await expect(page.locator("#hMode")).toHaveText("Auto");
  });

  test("folder dialog navigates and opens a folder", async ({ page }) => {
    await openSandbox(page);
    await expect(page.locator("#hCwd")).toHaveText(REPO_HOME + "/e2e-sandbox");
    await expect(page.locator(".empty")).toContainText("e2e-sandbox");
  });

  test("server rejects folders outside $HOME and bad modes", async ({ request }) => {
    const dirs = await request.get("/dirs?path=/etc");
    expect(dirs.status()).toBe(500);
    expect((await dirs.json()).error).toContain("inside your home");
    const prompt = await request.post("/prompt", { data: { text: "hi", cwd: "/etc", mode: "default" } });
    expect((await prompt.json()).error).toContain("inside your home");
    const mode = await request.post("/prompt", { data: { text: "hi", cwd: SANDBOX, mode: "yolo" } });
    expect((await mode.json()).error).toBe("Bad permission mode.");
    const effort = await request.post("/prompt", { data: { text: "hi", cwd: SANDBOX, mode: "default", effort: "turbo" } });
    expect((await effort.json()).error).toBe("Bad effort.");
  });

  test("pasting an image from the clipboard adds a removable thumbnail", async ({ page }) => {
    await page.goto("/");
    await page.locator("#prompt").evaluate((el, b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], "shot.png", { type: "image/png" }));
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, RED_PNG.toString("base64"));
    await expect(page.locator("#attach .thumb")).toHaveCount(1);
    await page.locator("#attach [data-rm]").click();
    await expect(page.locator("#attach .thumb")).toHaveCount(0);
  });

  test("@ lists files and folders of the session folder; Tab inserts the path", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#projBtn")).toContainText(REPO);
    await page.locator("#prompt").pressSequentially("fix @servts");
    await expect(page.locator("#atPop .item.sel")).toContainText("server.ts");
    await page.locator("#prompt").press("Tab");
    await expect(page.locator("#prompt")).toHaveValue("fix @server.ts ");
    await expect(page.locator("#atPop")).toBeHidden();
    await page.locator("#prompt").pressSequentially("and @rout");
    await page.locator("#atPop .item", { hasText: /^routes\/$/ }).click(); // a folder: keep going inside it
    await expect(page.locator("#prompt")).toHaveValue("fix @server.ts and @routes/");
    await expect(page.locator("#atPop .item").first()).toContainText("routes");
    await page.locator("#prompt").press("Escape");
    await expect(page.locator("#atPop")).toBeHidden();
  });

  test("files dropped anywhere: overlay, image thumb, text file chip inlined in the prompt", async ({ page }) => {
    await page.goto("/");
    await page.locator("#log").evaluate((el, b64) => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], "shot.png", { type: "image/png" }));
      dt.items.add(new File(["line one\nline two\n"], "notes.log", { type: "" }));
      dt.items.add(new File([new Uint8Array([0, 1, 2, 0])], "blob.bin", { type: "application/octet-stream" }));
      el.dispatchEvent(new DragEvent("dragenter", { dataTransfer: dt, bubbles: true }));
    }, RED_PNG.toString("base64"));
    await expect(page.locator("main")).toHaveClass(/dropping/);
    page.once("dialog", (d) => d.accept()); // blob.bin is refused
    await page.locator("#log").evaluate((el, b64) => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], "shot.png", { type: "image/png" }));
      dt.items.add(new File(["line one\nline two\n"], "notes.log", { type: "" }));
      dt.items.add(new File([new Uint8Array([0, 1, 2, 0])], "blob.bin", { type: "application/octet-stream" }));
      el.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, RED_PNG.toString("base64"));
    await expect(page.locator("main")).not.toHaveClass(/dropping/);
    await expect(page.locator("#attach .thumb")).toHaveCount(1);
    await expect(page.locator("#attach .fchip")).toContainText("notes.log");
    await expect(page.locator("#attach .fchip")).toHaveCount(1);
    // As sent: the file goes inside the prompt; the bubble shows it as a chip, not its content.
    const html = await page.evaluate<string>(`userHTML(withFiles("look at @src/a.ts", images))`); // page globals (classic scripts)
    expect(html).toContain('class="fchip"');
    expect(html).toContain("notes.log");
    expect(html).not.toContain("line two");
    expect(html).toContain('data-path="src/a.ts"');
    await page.locator("#attach .fchip [data-rm]").click();
    await expect(page.locator("#attach .fchip")).toHaveCount(0);
  });

  test("server rejects non-image attachments", async ({ request }) => {
    const r = await request.post("/prompt", {
      data: { text: "hi", cwd: SANDBOX, mode: "default", images: [{ mediaType: "text/html", data: "PGgxPg==" }] },
    });
    expect((await r.json()).error).toContain("PNG, JPEG");
  });

  test("session ⋯ menu renames, pins and archives", async ({ page, request }) => {
    // Fork an existing session so the test never touches real ones; deleted at the end.
    const d = await (await request.get("/sessions")).json();
    const claude = d.sessions.filter((s: any) => s.backend === "claude"); // forkable (ACP sessions are not)
    const src = claude.find((s: any) => s.cwd.endsWith("/" + REPO)) ?? claude[0];
    test.skip(!src, "needs at least one existing session");
    const { sessionId } = await (await request.post(`/sessions/${src.id}/fork`, { data: {} })).json();
    const row = () => page.locator(`.s[data-id="${sessionId}"]`);
    try {
      await page.goto("/");
      await page.locator(`.proj[data-cwd="${src.cwd}"]`).evaluate((el) => ((el as HTMLDetailsElement).open = true));
      await row().hover();
      await row().locator(".more").click();
      await page.keyboard.press("r");
      await row().locator("input.rn").fill("e2e renamed");
      await row().locator("input.rn").press("Enter");
      await expect(row().locator(".t")).toHaveText("e2e renamed");

      await row().hover();
      await row().locator(".more").click();
      await page.locator(".menu .mi", { hasText: "Pin" }).click();
      await expect(row().locator(".pin")).toBeVisible();

      await row().hover();
      await row().locator(".more").click();
      await page.locator(".menu .mi", { hasText: "Archive" }).click();
      await expect(row()).toHaveCount(0);
    } finally {
      await request.post(`/sessions/${sessionId}/delete`, { data: {} });
    }
  });

  test("multi-select deletes several sessions of a project at once", async ({ page, request }) => {
    const d = await (await request.get("/sessions")).json();
    const claude = d.sessions.filter((s: any) => s.backend === "claude"); // forkable (ACP sessions are not)
    const src = claude.find((s: any) => s.cwd.endsWith("/" + REPO)) ?? claude[0];
    test.skip(!src, "needs at least one existing session");
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) ids.push((await (await request.post(`/sessions/${src.id}/fork`, { data: {} })).json()).sessionId);
    const row = (id: string) => page.locator(`.s[data-id="${id}"]`);
    try {
      await page.goto("/");
      const proj = page.locator(`.proj[data-cwd="${src.cwd}"]`);
      await proj.evaluate((el) => ((el as HTMLDetailsElement).open = true));
      // folders the user collapsed (also the current one) stay collapsed when select mode redraws the sidebar
      const others = page.locator(`.proj:not([data-cwd="${src.cwd}"])`);
      await others.evaluateAll((els) => els.forEach((el) => ((el as HTMLDetailsElement).open = false)));
      await row(ids[0]).hover();
      await row(ids[0]).locator(".more").click();
      await page.keyboard.press("s");
      await expect(proj).toHaveClass(/selecting/);
      await expect(row(ids[0])).toHaveClass(/picked/);
      await expect(page.locator(`.proj[open]:not([data-cwd="${src.cwd}"])`)).toHaveCount(0);
      await row(ids[1]).click();
      await expect(row(ids[1])).toHaveClass(/picked/);
      await expect(proj.locator(".selbar")).toContainText("2 selected");
      page.once("dialog", (dlg) => dlg.accept());
      await proj.locator('[data-bulk="delete"]').click();
      await expect(row(ids[0])).toHaveCount(0);
      await expect(row(ids[1])).toHaveCount(0);
      await expect(proj).not.toHaveClass(/selecting/);
    } finally {
      for (const id of ids) await request.post(`/sessions/${id}/delete`, { data: {} });
    }
  });

  test("Ctrl+K searches sessions and opens the picked one", async ({ page, request }) => {
    const d = await (await request.get("/sessions")).json();
    const claude = d.sessions.filter((s: any) => s.backend === "claude"); // forkable (ACP sessions are not)
    const src = claude.find((s: any) => s.cwd.endsWith("/" + REPO)) ?? claude[0];
    test.skip(!src, "needs at least one existing session");
    const { sessionId } = await (await request.post(`/sessions/${src.id}/fork`, { data: {} })).json();
    await request.post(`/sessions/${sessionId}/rename`, { data: { title: "Tìm kiếm e2e zqx" } });
    try {
      await page.goto("/");
      await expect(page.locator("#projects .s").first()).toBeAttached(); // sidebar loaded (its group may be collapsed)
      await page.keyboard.press("Control+k");
      await expect(page.locator("#searchDlg")).toBeVisible();
      await page.locator("#sq").fill("tim kiem zqx"); // accent-insensitive, every word must match
      await expect(page.locator("#sqList .sr")).toHaveCount(1);
      await expect(page.locator("#sqList .sr mark").first()).toHaveText("Tìm");
      await page.locator("#sq").fill("zqx-no-such-session");
      await expect(page.locator("#sqList .none")).toBeVisible();
      await page.locator("#sq").press("Escape");
      await expect(page.locator("#searchDlg")).toBeHidden();

      await page.locator("#searchBtn").click();
      await page.locator("#sq").fill("kiếm e2e");
      await page.locator("#sq").press("Enter");
      await expect(page.locator("#searchDlg")).toBeHidden();
      await expect(page.locator(`.s[data-id="${sessionId}"]`)).toHaveClass(/active/);
    } finally {
      await request.post(`/sessions/${sessionId}/delete`, { data: {} });
    }
  });

  test("sidebar New and Search show their shortcut on hover, and the New shortcuts start a session", async ({ page }) => {
    await page.goto("/");
    for (const [id, keys] of [["#newBtn", "Ctrl Shift O"], ["#searchBtn", "Ctrl K"]]) {
      const kbd = page.locator(`${id} kbd`);
      await expect(kbd).toHaveText(keys);
      await expect(kbd).toHaveCSS("opacity", "0");
      await page.locator(id).hover();
      await expect(kbd).toHaveCSS("opacity", "0.8");
    }
    await page.evaluate(() => {
      (window as any).newClicks = 0;
      document.getElementById("newBtn")!.addEventListener("click", () => (window as any).newClicks++);
    });
    const clicks = () => page.evaluate(() => (window as any).newClicks);
    await page.keyboard.press("Control+Shift+O");
    expect(await clicks()).toBe(1);
    await page.keyboard.press("Control+n");
    expect(await clicks()).toBe(2);
    await expect(page.locator("#prompt")).toBeFocused();
    await page.keyboard.press("Control+k");
    await expect(page.locator("#searchDlg")).toBeVisible();
    await page.keyboard.press("Control+Shift+O"); // a dialog is open: ignored
    expect(await clicks()).toBe(2);
  });

  test("sessions whose first message is a big image still show in the sidebar", async ({ request }) => {
    const d = await (await request.get("/sessions")).json();
    expect(d.sessions.every((s: any) => typeof s.cwd === "string" && s.cwd)).toBe(true);
    const proj = join(homedir(), ".claude", "projects"); // the 152 KB-image session that was hidden, if this machine still has it
    if (readdirSync(proj).some((p) => readdirSync(join(proj, p)).some((f) => f.startsWith("578531e4"))))
      expect(d.sessions.some((s: any) => s.id.startsWith("578531e4"))).toBe(true);
  });

  test("model + effort popover works like Claude Code", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#modelBtn")).toHaveText(/^Opus [\d.]+ · Medium$/);
    await page.locator("#modelBtn").click();
    await expect(page.locator('#modelPop [data-k="m:opus"]')).toContainText("✓");
    await page.keyboard.press("2"); // number keys pick a model
    await expect(page.locator("#modelBtn")).toHaveText(/^Sonnet [\d.]+ · Medium$/);
    await pickEffort(page, "Max");
    await expect(page.locator("#modelBtn")).toHaveText(/^Sonnet [\d.]+ · Max$/);
    await page.locator("#modelBtn").click();
    await page.locator("main").click({ position: { x: 5, y: 5 } }); // click outside closes it
    await expect(page.locator("#modelPop")).toBeHidden();
  });

  test("typing / lists commands and skills; Tab completes, /model and /effort set the chip", async ({ page }) => {
    await page.goto("/");
    const p = page.locator("#prompt");
    await p.fill("/comp");
    await expect(page.locator("#slashPop .sc").first()).toContainText("/compact", { timeout: 30_000 });
    await p.press("Tab");
    await expect(p).toHaveValue("/compact ");
    await expect(page.locator("#slashPop")).toBeHidden();
    await p.fill("/");
    await expect(page.locator("#slashPop .sc", { hasText: "/context" })).toBeVisible();
    await p.press("Escape");
    await expect(page.locator("#slashPop")).toBeHidden();
    await p.fill("/res"); // fuzzy: /resume first, then looser matches
    await expect(page.locator("#slashPop .sc").first()).toContainText("/resume");
    await p.fill("/cmpt"); // letters in order, not adjacent
    await expect(page.locator("#slashPop .sc").first()).toContainText("/compact");
    await p.fill("/model sonnet"); await p.press("Enter");
    await p.fill("/effort high"); await p.press("Enter");
    await expect(page.locator("#modelBtn")).toHaveText(/^Sonnet [\d.]+ · High$/);
    await expect(page.locator(".user")).toHaveCount(0); // handled on the page, nothing sent
  });

  test("voice: 🎤 / hold Space / /voice dictate into the composer without sending", async ({ page }) => {
    // Fake Web Speech API: start() streams an interim then a final result; stop() ends.
    await page.addInitScript(() => {
      (window as any).SpeechRecognition = class {
        lang = ""; onresult: any; onend: any; onerror: any; continuous = false; interimResults = false;
        start() {
          (window as any).lastLang = this.lang;
          const r = (t: string, isFinal: boolean) => Object.assign([{ transcript: t }], { isFinal });
          setTimeout(() => this.onresult?.({ resultIndex: 0, results: [r("xin", false)] }), 20);
          setTimeout(() => this.onresult?.({ resultIndex: 0, results: [r("xin chào", true)] }), 40);
        }
        stop() { setTimeout(() => this.onend?.(), 10); }
      };
    });
    await page.goto("/");
    const p = page.locator("#prompt"), mic = page.locator("#micBtn");
    await p.fill("hello");
    await mic.click();
    await expect(mic).toHaveClass(/rec/);
    await expect(p).toHaveValue("hello xin chào");
    await mic.click();
    await expect(mic).not.toHaveClass(/rec/);
    expect(await page.evaluate(() => (window as any).lastLang)).toBe("vi-VN");
    // A quick Space tap still types a space; holding it records until release.
    await p.fill(""); await p.press("Space");
    await expect(p).toHaveValue(" ");
    await p.fill(""); await p.focus();
    await page.keyboard.down(" ");
    await expect(mic).toHaveClass(/rec/);
    await expect(p).toHaveValue("xin chào");
    await page.keyboard.up(" ");
    await expect(mic).not.toHaveClass(/rec/);
    // /voice en switches language (saved) and starts listening.
    await p.fill("/voice en"); await p.press("Enter");
    await expect(mic).toHaveClass(/rec/);
    expect(await page.evaluate(() => [(window as any).lastLang, localStorage.voiceLang])).toEqual(["en-US", "en-US"]);
    await expect(p).toHaveValue("xin chào");
    await expect(page.locator(".user")).toHaveCount(0); // never auto-sent
  });

  test("mobile: drawer, bottom sheet, no horizontal scroll", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const page = await ctx.newPage();
    await page.goto("/");
    await expect(page.locator("#hCwd")).toHaveText(REPO_HOME);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await expect(page.locator("#hUsage")).toBeHidden();
    await expect(page.locator("#modelBtn")).toHaveAttribute("data-short", "Opus·M");

    await expect(page.locator("#newBtn")).not.toBeInViewport();
    await page.locator("#menuBtn").tap();
    await expect(page.locator("#newBtn")).toBeInViewport();
    await page.locator("#scrim").tap({ position: { x: 380, y: 400 } });
    await expect(page.locator("#newBtn")).not.toBeInViewport();

    await page.locator("#modelBtn").tap();
    const box = await page.locator("#modelPop").boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(389); // full-width sheet…
    expect(box!.y + box!.height).toBeGreaterThanOrEqual(843); // …docked to the bottom
    await page.locator("#modelPop .mi", { hasText: "Sonnet" }).tap();
    await expect(page.locator("#modelBtn")).toHaveAttribute("data-short", "Sonnet·M");
    await page.locator("#modelBtn").tap();
    await page.touchscreen.tap(195, 100); // backdrop closes it without hitting what's underneath
    await expect(page.locator("#modelPop")).toBeHidden();
    await ctx.close();
  });

  test("touch: Enter adds a line, only the Send button sends", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    let sent = 0;
    await page.route("**/prompt", (r) => { sent++; return r.abort(); }); // never start a real turn
    await page.goto("/");
    await expect(page.locator("#hCwd")).toHaveText(REPO_HOME);
    await page.locator("#prompt").fill("one");
    await page.locator("#prompt").press("End");
    await page.locator("#prompt").press("Enter");
    await page.locator("#prompt").pressSequentially("two");
    await expect(page.locator("#prompt")).toHaveValue("one\ntwo");
    expect(sent).toBe(0);
    // Side chat and quick chat leave Enter to the browser too; Ctrl+Enter (hardware keyboard) is still theirs.
    const taken = (id: string, ctrlKey: boolean) => page.evaluate(([id, ctrlKey]) =>
      !document.getElementById(id as string)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: ctrlKey as boolean, bubbles: true, cancelable: true })), [id, ctrlKey]);
    for (const id of ["sPrompt", "qcInput"]) {
      expect(await taken(id, false)).toBe(false);
      expect(await taken(id, true)).toBe(true);
    }
    const [req] = await Promise.all([page.waitForRequest("**/prompt"), page.locator("#send").tap()]);
    expect(req.postDataJSON().text).toBe("one\ntwo");
    await ctx.close();
  });

  test("Files panel: tree, fuzzy filter, highlighted viewer, remembered when reopened", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#projBtn")).toContainText(REPO);
    await page.locator("#filesBtn").click();
    const tree = page.locator("#fTree");
    await expect(tree.locator('.fr[data-p="server.ts"]')).toBeVisible();
    await expect(tree.locator('.fr.ign[data-p="node_modules"]')).toBeVisible(); // gitignored → dimmed
    await expect(page.locator("#fCode")).toContainText("Open files appear here");

    // expand a folder, open a file: tab, breadcrumb, line numbers, syntax colors
    await tree.locator('.fr[data-p="e2e"]').click();
    await tree.locator('.fr[data-p="e2e/app.spec.ts"]').click();
    await expect(page.locator("#fTabs .ftab.on")).toContainText("app.spec.ts");
    await expect(page.locator("#fCrumb")).toContainText("e2e / app.spec.ts");
    await expect(page.locator("#fCode .gut")).toContainText("1\n2\n3");
    await expect(page.locator("#fCode .src .hljs-keyword").first()).toBeVisible();

    // fuzzy filter: "srvts" finds server.ts, Enter opens it in a second tab
    await page.locator("#fq").fill("srvts");
    await expect(tree.locator(".fr.sel")).toHaveAttribute("data-p", "server.ts");
    await expect(tree.locator(".fr.sel mark").first()).toBeVisible();
    await page.locator("#fq").press("Enter");
    await expect(page.locator("#fTabs .ftab")).toHaveCount(2);
    await expect(page.locator("#fCrumb")).toContainText("server.ts");
    await page.locator("#fq").press("Escape");
    await expect(page.locator("#fq")).toHaveValue("");

    // markdown opens as a rendered preview; the crumb button toggles source and back
    // README.md mixes raw HTML with markdown: allowed tags render, relative images load from the project
    await tree.locator('.fr[data-p="README.md"]').click();
    await expect(page.locator("#fCode .fmd h1")).toContainText("Banana");
    await expect(page.locator("#fCode .fmd")).not.toContainText("<img");
    await expect(page.locator('#fCode .fmd h1 img[src^="/files/raw"]')).toBeVisible();
    const cleaned = await page.evaluate(() => (window as any).safeHtml('<img src=x onerror="alert(1)"><script>alert(1)</script><a href="javascript:alert(1)" onclick="x()">y</a>', "a.md"));
    expect(cleaned).not.toMatch(/onerror|onclick|<script|javascript:/);
    // markdown images: relative src from the project, a badge wrapped in a link, plain text in chat (no sanitizer)
    const imgs = await page.evaluate(() => (window as any).md('![logo](public/icons/icon-192.png) [![MIT](https://img.shields.io/badge/MIT-x)](https://example.com)', false, (h: string) => (window as any).safeHtml(h, "README.md")));
    expect(imgs).toMatch(/<img src="\/files\/raw\?[^"]*path=public%2Ficons%2Ficon-192\.png" alt="logo">/);
    expect(imgs).toMatch(/<a href="https:\/\/example\.com"[^>]*><img src="https:\/\/img\.shields\.io\/badge\/MIT-x" alt="MIT">/);
    expect(await page.evaluate(() => (window as any).md("![x](a.png)"))).not.toContain("<img");
    // inline HTML mid-line: allowed tags render, attributes filtered, code spans and chat stay literal
    const inline = await page.evaluate(() => (window as any).md('Press <kbd>Ctrl</kbd>, <b onclick="x()">bold</b><br>line <script>bad()</script> <a href="javascript:x()">l</a> <a href="https://example.com">ok</a> `<kbd>`', false, (h: string) => (window as any).safeHtml(h, "README.md")));
    expect(inline).toContain("<kbd>Ctrl</kbd>");
    expect(inline).toContain("<b>bold</b><br>line");
    expect(inline).toMatch(/<a href="https:\/\/example\.com"[^>]*>ok<\/a>/);
    expect(inline).toContain("<code>&lt;kbd&gt;</code>");
    expect(inline).not.toMatch(/onclick|<script|javascript:/);
    expect(await page.evaluate(() => (window as any).md("a <kbd>b</kbd>"))).toContain("&lt;kbd&gt;");
    await page.locator('#fMode [data-v="source"]').click();
    await expect(page.locator("#fCode .gut")).toBeVisible();
    await expect(page.locator('#fMode [data-v="source"]')).toHaveClass(/on/);
    await page.locator('#fMode [data-v="preview"]').click();
    await expect(page.locator("#fCode .fmd h1")).toBeVisible();
    await page.locator("#fTabs .ftab.on [data-x]").click();
    await expect(page.locator("#fCrumb")).toContainText("server.ts");

    // close the active tab → the other one shows; images open as images
    await page.locator("#fTabs .ftab.on [data-x]").click();
    await expect(page.locator("#fTabs .ftab")).toHaveCount(1);
    await expect(page.locator("#fCrumb")).toContainText("app.spec.ts");
    await tree.locator('.fr[data-p="public"]').click();
    await tree.locator('.fr[data-p="public/icons"]').click();
    await tree.locator('.fr[data-p="public/icons/icon-192.png"]').click();
    await expect(page.locator("#fCode .fimg img")).toHaveJSProperty("complete", true);
    expect(await page.locator("#fCode .fimg img").evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(192);

    // the panel stays open after a reload; the button closes it
    await page.reload();
    await expect(page.locator("#files")).toBeVisible();
    await page.locator("#fClose").click();
    await expect(page.locator("#files")).toBeHidden();
  });

  test("Files API stays inside $HOME and serves images with a CSP", async ({ request }) => {
    const cwd = encodeURIComponent(process.cwd());
    for (const path of ["/etc/passwd", "../../../../etc/hostname"]) {
      const r = await request.get(`/files/read?cwd=${cwd}&path=${encodeURIComponent(path)}`);
      expect(r.status()).toBe(500);
      expect((await r.json()).error).toContain("home directory");
    }
    expect((await request.get(`/files/tree?cwd=${encodeURIComponent("/etc")}&path=`)).ok()).toBe(false);
    const raw = await request.get(`/files/raw?cwd=${cwd}&path=public/icons/icon-192.png`);
    expect(raw.headers()["content-type"]).toBe("image/png");
    expect(raw.headers()["content-security-policy"]).toContain("sandbox");
    expect((await request.get(`/files/raw?cwd=${cwd}&path=server.ts`)).status()).toBe(400);
    expect((await request.get("/vendor/highlight.min.js")).ok()).toBe(true);
    expect((await request.get("/vendor/..%2Fserver.ts")).ok()).toBe(false);
  });

  test("Terminal panel: shell in the session folder, survives a reload, tabs, exit", async ({ page, request }) => {
    await page.goto("/");
    await expect(page.locator("#projBtn")).toContainText(REPO);
    await page.locator("#termBtn").click();
    const tabs = page.locator("#tTabs .ttab");
    await expect(tabs).toHaveCount(1);
    await expect(tabs.first()).toContainText(REPO);
    const screen = page.locator("#tBody .tpane:not([hidden]) .xterm-rows");
    await expect(screen).toContainText("$", { timeout: 10_000 }); // prompt is up
    await page.keyboard.type("echo T_$((40+2)) $PWD\n");
    await expect(screen).toContainText(`T_42 ${process.cwd()}`);

    // shell keys stay in the shell: Ctrl+K does not open the session search
    await page.keyboard.press("Control+k");
    await expect(page.locator("#searchDlg")).not.toHaveAttribute("open");

    // reload → the same shell comes back with its output replayed
    await page.reload();
    await expect(page.locator("#term")).toBeVisible();
    await expect(tabs).toHaveCount(1);
    await expect(screen).toContainText("T_42");

    // Files + Terminal share the right column
    await page.locator("#filesBtn").click();
    await expect(page.locator("#side")).toHaveClass(/both/);
    await page.locator("#fClose").click();

    // a second tab, then kill it with ✕
    await page.locator("#tNew").click();
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(1)).toHaveClass(/on/);
    await tabs.nth(1).locator("[data-x]").click();
    await expect(tabs).toHaveCount(1);
    await expect.poll(async () => (await (await request.get("/terms")).json()).terms.length).toBe(1);

    // `exit` closes the tab; the last tab closing hides the panel
    await page.locator("#tBody .tpane:not([hidden]) .xterm").click();
    await page.keyboard.type("exit\n");
    await expect(page.locator("#term")).toBeHidden();
    await expect.poll(async () => (await (await request.get("/terms")).json()).terms.length).toBe(0);
  });

  test("Run button on a shell code block types it into the terminal", async ({ page, request }) => {
    await page.goto("/");
    await expect(page.locator("#termBtn")).toBeVisible();
    await expect(page.locator("#wrap .empty")).toBeVisible();
    await page.evaluate(() => (window as any).addText("Try:\n\n```bash\necho RUN_$((20+1)) \\\n  ok\n```\n\n```js\nx()\n```", true));
    await expect(page.locator(".code .run")).toHaveCount(1); // js block has no Run
    await page.locator(".code.runnable").hover();
    await page.locator(".code .run").click();
    await expect(page.locator("#term")).toBeVisible();
    const screen = page.locator("#tBody .tpane:not([hidden]) .xterm-rows");
    await expect(screen).toContainText("RUN_21 ok", { timeout: 10_000 });
    await page.locator("#tBody .tpane:not([hidden]) .xterm").click();
    await page.keyboard.type("exit\n");
    await expect.poll(async () => (await (await request.get("/terms")).json()).terms.length).toBe(0);
  });

  test("Terminal socket checks origin and folder", async ({ request }) => {
    expect((await (await request.get("/terms")).json()).enabled).toBe(true);
    const r = await request.get("/term", { headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", origin: "http://evil.example" } });
    expect(r.status()).toBe(403);
  });

  test("blocks cross-site requests", async ({ request }) => {
    const r = await request.post("/permission", { data: {}, headers: { origin: "http://evil.example" } });
    expect(r.status()).toBe(403);
  });
});

test.describe("Agent (real Haiku calls)", () => {
  test("asks permission for Write, Yes creates the file, session is resumable", async ({ page }) => {
    await openSandbox(page);
    await send(page, "Use the Write tool to create hello.txt containing exactly: hi. Do nothing else.");

    const card = page.locator(".perm");
    await expect(card).toBeVisible({ timeout: 60_000 });
    await expect(card).toContainText("Write");
    await card.getByRole("button", { name: /Yes/ }).click();

    await expect(page.locator(".result .okay")).toBeVisible({ timeout: 60_000 });
    expect(existsSync(join(SANDBOX, "hello.txt"))).toBe(true);
    await expect(page.locator("#sid")).not.toHaveText("new");

    // While busy the app ignores session switches, so wait for idle before reloading.
    await expect(page.locator("#send")).toHaveText(/Send/, { timeout: 30_000 });

    // Reload and reopen the session from the sidebar: history is replayed.
    await page.reload();
    await expect(page.locator("#send")).toHaveText(/Send/);
    // The sandbox group may be collapsed or open after reload (?session= reopens the session, and a later
    // sidebar refresh opens the current folder), so open it explicitly instead of toggling it.
    const group = page.locator(`.proj[data-cwd="${SANDBOX}"]`) // exact: other checkouts have an e2e-sandbox group too;
    await group.evaluate((el) => ((el as HTMLDetailsElement).open = true));
    const row = group.locator(".s").first();
    await row.click();
    await expect(page.locator(".user").first()).toContainText("hello.txt");
    await expect(page.locator(".tool .name", { hasText: "Write" })).toBeVisible();
    await expect(page.locator("#projBtn")).toBeDisabled(); // folder is fixed once a session exists
  });

  test("a local slash command (/context) shows its output", async ({ page }) => {
    await openSandbox(page);
    await send(page, "/context");
    await expect(page.locator(".result .okay")).toBeVisible({ timeout: 60_000 });
    await expect(page.locator("#wrap")).toContainText(/context/i);
    await expect(page.locator(".text").last()).toContainText(/tokens/i);
  });

  test("an attached image reaches the model", async ({ page }) => {
    await openSandbox(page);
    await page.locator("#fileInput").setInputFiles({ name: "red.png", mimeType: "image/png", buffer: RED_PNG });
    await expect(page.locator("#attach .thumb")).toHaveCount(1);
    await send(page, "What single color fills this image? Answer with one lowercase word only, no tools.");

    await expect(page.locator(".user img")).toHaveCount(1); // shown in the sent bubble
    await expect(page.locator("#attach .thumb")).toHaveCount(0); // composer cleared
    await expect(page.locator(".result .okay")).toBeVisible({ timeout: 60_000 });
    await expect(page.locator(".text").last()).toContainText(/red/i);
  });

  test("thinking streams into a block that folds when the answer comes", async ({ page }) => {
    await openSandbox(page);
    await pickEffort(page, "High");
    await send(page, "Without tools: a bat and ball cost $1.10, the bat costs $1 more than the ball. Think it through, then give the ball price.");

    await expect(page.locator(".result .okay")).toBeVisible({ timeout: 90_000 });
    const think = page.locator(".think").first();
    await expect(think).toBeAttached();
    await expect(think).not.toHaveAttribute("open", ""); // folded after the answer
    await think.locator("summary").click();
    await expect(think.locator("div")).not.toBeEmpty();
  });

  test("AskUserQuestion shows options; the picked answer reaches the model", async ({ page }) => {
    await openSandbox(page);
    await send(page, "Use the AskUserQuestion tool to ask me which color I prefer, with exactly the options Red and Blue. Then reply with only the color I picked, in lowercase.");

    const card = page.locator(".perm.ask");
    await expect(card).toBeVisible({ timeout: 60_000 });
    await expect(card.locator(".opt", { hasText: "Red" })).toBeVisible();
    const submit = card.getByRole("button", { name: "Submit" });
    await expect(submit).toBeDisabled();
    await card.locator(".opt", { hasText: "Blue" }).click();
    await submit.click();

    await expect(page.locator(".result .okay")).toBeVisible({ timeout: 60_000 });
    await expect(page.locator(".text").last()).toContainText(/blue/i);
  });

  test("No denies a Bash command and the file is not created", async ({ page }) => {
    await openSandbox(page);
    await send(page, "Run exactly this bash command: touch denied.txt . If it is denied, reply 'denied' and stop.");

    const card = page.locator(".perm");
    await expect(card).toBeVisible({ timeout: 60_000 });
    await card.getByRole("button", { name: /No/ }).click();

    await expect(page.locator(".tool.denied")).toBeVisible({ timeout: 60_000 });
    await expect(page.locator(".result")).toBeVisible({ timeout: 60_000 });
    expect(existsSync(join(SANDBOX, "denied.txt"))).toBe(false);
  });

  test("sessions run side by side with running / Input / New marks in the sidebar", async ({ page }) => {
    await openSandbox(page);
    // A: blocks on a permission prompt.
    await send(page, "Use the Write tool to create both.txt containing exactly: ok. Do nothing else.");
    await expect(page.locator(".perm")).toBeVisible({ timeout: 60_000 });
    const aId = await page.locator(".s.active").getAttribute("data-id");
    const a = page.locator(`.s[data-id="${aId}"]`);

    // B: a new session in the same folder while A waits.
    await page.locator(`.proj[data-cwd="${SANDBOX}"] > summary`).hover(); // the + shows on hover only
    await page.locator(`.proj[data-cwd="${SANDBOX}"] [data-new]`).click();
    await expect(a).toHaveClass(/waiting/);
    await expect(page.locator("#send")).toHaveText(/Send/); // B is not busy
    await send(page, "Count slowly from 1 to 30, one number per line, no tools.");
    await expect(page.locator(".s.active.running")).toBeVisible({ timeout: 30_000 });
    const bId = await page.locator(".s.active").getAttribute("data-id");
    expect(bId).not.toBe(aId);
    const b = page.locator(`.s[data-id="${bId}"]`);

    // Back to A while B works: its prompt is replayed and can be answered.
    await a.click();
    await expect(page.locator(".user").last()).toContainText("both.txt");
    await page.locator(".perm").getByRole("button", { name: /Yes/ }).click();
    await expect(page.locator(".result .okay")).toBeVisible({ timeout: 60_000 });
    expect(existsSync(join(SANDBOX, "both.txt"))).toBe(true);

    // B finished in the background: marked New until opened.
    await expect(b).toHaveClass(/unread/, { timeout: 60_000 });
    await b.click();
    await expect(page.locator(".text").last()).toContainText("30");
    await expect(b).not.toHaveClass(/unread/);
  });

  test("Rewind restores the file and cuts the conversation; the prompt comes back to edit", async ({ page, request }) => {
    await openSandbox(page);
    await page.locator("#mode").selectOption("acceptEdits");
    await send(page, "Use the Write tool to create rw.txt containing exactly: v1. Then reply with one word: ok.");
    await expect(page.locator(".result")).toHaveCount(1, { timeout: 90_000 });
    await expect(page.locator("#send")).toHaveText(/Send/, { timeout: 30_000 });
    await send(page, "Use the Write tool to overwrite rw.txt so it contains exactly: v2. Then reply with one word: ok.");
    await expect(page.locator(".result")).toHaveCount(2, { timeout: 90_000 });
    await expect(page.locator("#send")).toHaveText(/Send/, { timeout: 30_000 });
    expect(readFileSync(join(SANDBOX, "rw.txt"), "utf8")).toMatch(/^v2/);

    const second = page.locator(".user").nth(1);
    await second.hover();
    await second.locator(".rw").click();
    await expect(page.locator(".rwpop")).toContainText("1 file", { timeout: 30_000 });
    await page.locator('.rwpop [data-k="both"]').click();
    await expect(page.locator(".toast")).toContainText("1 file restored");
    expect(readFileSync(join(SANDBOX, "rw.txt"), "utf8")).toMatch(/^v1/);
    await expect(page.locator(".user")).toHaveCount(1);
    await expect(page.locator("#prompt")).toHaveValue(/overwrite rw\.txt/);

    // The next prompt continues from before the rewound one.
    await page.locator("#prompt").fill("Reply with exactly one word: after");
    await page.locator("#prompt").press("Enter");
    await expect(page.locator(".result")).toHaveCount(2, { timeout: 90_000 });
    await expect(page.locator("#send")).toHaveText(/Send/, { timeout: 30_000 });
    const sid = await page.evaluate<string>("state.sessionId");
    const msgs = await (await request.get("/sessions/" + sid)).json();
    const prompts = msgs.filter((m: any) => m.type === "user" && typeof m.message.content === "string").map((m: any) => m.message.content);
    expect(prompts).toEqual([expect.stringContaining("create rw.txt"), "Reply with exactly one word: after"]);
  });

  test("a prompt sent mid-turn is queued, not an interrupt", async ({ page }) => {
    await openSandbox(page);
    // sleep/echo run without a permission prompt; queue while the Bash call is still running.
    await send(page, "Run exactly this bash command: sleep 10 && echo first . Then reply with one word: done.");
    await expect(page.locator(".tool.running")).toBeVisible({ timeout: 60_000 });
    await expect(page.locator("#send")).toHaveText(/Stop/);
    await page.locator("#prompt").fill("Also reply with the word BANANA.");
    await expect(page.locator("#send")).toHaveText(/Queue/);
    await page.locator("#prompt").press("Enter");
    await expect(page.locator("#queueBox .queued").or(page.locator(".user", { hasText: "BANANA" }))).toBeVisible();

    await expect(page.locator("#send")).toHaveText(/Send/, { timeout: 90_000 });
    await expect(page.locator("#wrap")).not.toContainText("Interrupted");
    await expect(page.locator(".text").last()).toContainText(/banana/i); // the reply, not the queued bubble
  });

  test("Esc puts queued prompts back in the composer", async ({ page }) => {
    await openSandbox(page);
    await send(page, "Count slowly from 1 to 40, one number per line, no tools.");
    await expect(page.locator(".user")).toHaveCount(1);

    await send(page, "queued text xyz");
    await expect(page.locator("#queueBox .queued")).toContainText("queued text xyz");

    await page.keyboard.press("Escape");
    await expect(page.locator("#prompt")).toHaveValue(/queued text xyz/);
    await expect(page.locator("#queueBox")).toBeHidden();
  });

  test("MCP server state survives between turns", async ({ page }) => {
    const fixture = join(import.meta.dirname, "fixtures", "state-mcp.mjs");
    const mcpJson = join(SANDBOX, ".mcp.json");
    const claudeDir = join(SANDBOX, ".claude");
    writeFileSync(mcpJson, JSON.stringify({ mcpServers: { state: { command: "node", args: [fixture] } } }));
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(join(claudeDir, "settings.json"), JSON.stringify({
      enableAllProjectMcpServers: true,
      permissions: { allow: ["mcp__state__put", "mcp__state__get"] },
    }));
    try {
      await openSandbox(page);
      await send(page, "Call the mcp tool put with key=a value=42. Then reply with just OK.");
      await expect(page.locator(".result .okay")).toHaveCount(1, { timeout: 60_000 });
      await expect(page.locator("#send")).toHaveText(/Send/, { timeout: 30_000 });

      await send(page, "Call the mcp tool get with key=a. Reply with only the value.");
      await expect(page.locator(".result .okay")).toHaveCount(2, { timeout: 60_000 });
      await expect(page.locator(".text").last()).toContainText("42");
    } finally {
      rmSync(mcpJson, { force: true });
      rmSync(claudeDir, { recursive: true, force: true });
    }
  });

  test("a background task ending while idle shows the turn the CLI starts by itself", async ({ page }) => {
    await openSandbox(page);
    await send(page, "Start this Bash command with run_in_background set to true: sleep 6 && echo BGDONE . Do not wait for it: reply with the single word started and end your turn.");
    await expect(page.locator(".result")).toHaveCount(1, { timeout: 60_000 });
    await expect(page.locator("#send")).toHaveText(/Send/);
    // No prompt from us: the CLI reacts to the task notification with a turn of its own.
    await expect(page.locator(".result")).toHaveCount(2, { timeout: 60_000 });
    await expect(page.locator("#send")).toHaveText(/Send/, { timeout: 30_000 });
  });

  test("Stop keeps the CLI alive", async ({ page }) => {
    const fixture = join(import.meta.dirname, "fixtures", "state-mcp.mjs");
    const mcpJson = join(SANDBOX, ".mcp.json");
    const claudeDir = join(SANDBOX, ".claude");
    writeFileSync(mcpJson, JSON.stringify({ mcpServers: { state: { command: "node", args: [fixture] } } }));
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(join(claudeDir, "settings.json"), JSON.stringify({
      enableAllProjectMcpServers: true,
      permissions: { allow: ["mcp__state__put", "mcp__state__get", "Bash"] },
    }));
    try {
      await openSandbox(page);
      await send(page, "Call the mcp tool put with key=a value=42. Then reply with just OK.");
      await expect(page.locator(".result .okay")).toHaveCount(1, { timeout: 60_000 });
      await expect(page.locator("#send")).toHaveText(/Send/, { timeout: 30_000 });

      await send(page, 'Run exactly this bash command in the foreground: python3 -c "import time; time.sleep(60)" . Then reply done.');
      await expect(page.locator(".tool.running")).toBeVisible({ timeout: 60_000 });
      await page.keyboard.press("Escape");
      const interrupted = page.locator(".result").nth(1);
      await expect(interrupted).toContainText("Interrupted", { timeout: 30_000 });
      await expect(interrupted).not.toContainText("✗");
      await expect(page.locator("#send")).toHaveText(/Send/, { timeout: 30_000 });

      await send(page, "Call the mcp tool get with key=a. Reply with only the value.");
      await expect(page.locator(".result")).toHaveCount(3, { timeout: 60_000 });
      await expect(page.locator(".text").last()).toContainText("42");
    } finally {
      rmSync(mcpJson, { force: true });
      rmSync(claudeDir, { recursive: true, force: true });
    }
  });
});

test("account menu: Settings dialog with notifications toggle, logout off on localhost", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.locator("#acctNm")).not.toHaveText("…");
  await page.locator("#acctBtn").click();
  const menu = page.locator(".menu");
  await expect(menu.locator('.mi[data-k="settings"]')).toBeVisible();
  await expect(menu.locator('.mi[data-k="logout"]')).toHaveClass(/off/);
  await menu.locator('.mi[data-k="settings"]').click();
  await expect(page.locator("#setDlg")).toBeVisible();
  await expect(page.locator("#setPush")).toBeVisible();
  await page.locator("#setClose").click();
  await expect(page.locator("#setDlg")).toBeHidden();
  await page.keyboard.press("Control+,");
  await expect(page.locator("#setDlg")).toBeVisible();
  const r = await page.request.post("/push/subscribe", { data: { sub: { endpoint: "http://x" } } });
  expect(r.status()).toBe(400);
});

test("an open tab offers a reload when the app's files change", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#modelBtn")).not.toBeEmpty();
  await page.evaluate(() => (window as any).checkVersion());
  await expect(page.locator("#updBar")).toBeHidden(); // same version
  const extra = new URL("../public/js/zz-e2e-version.js", import.meta.url);
  writeFileSync(extra, "// e2e: changes the app version\n");
  try {
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(page.locator("#updBar")).toBeVisible();
    await page.locator("#updClose").click();
    await expect(page.locator("#updBar")).toBeHidden();
  } finally { rmSync(extra, { force: true }); }
});

test("page loads its split scripts without console errors", async ({ page }) => {
  await page.route("**/instances.json", (r) => r.fulfill({ json: {} })); // optional local file, 404 without it
  const errs: string[] = [];
  page.on("pageerror", (e) => errs.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
  await page.goto("/");
  await expect(page.locator("#acctNm")).not.toHaveText("…");
  expect(errs).toEqual([]);
});

test.describe("next-step slot", () => {
  test("suggestion chip + ghost text, Tab accepts without sending, typing hides chip", async ({ page }) => {
    const sid = "00000000-0000-4000-8000-00000000a101";
    let promptCalls = 0;
    await page.route("**/prompt", (route) => {
      promptCalls++;
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
    });
    await page.goto("/");
    await page.waitForFunction("connects > 0 && !syncing");
    await page.evaluate(`
      localStorage.removeItem("monkey.next.${sid}");
      state.sessionId = "${sid}";
      onEvent({ data: JSON.stringify({ type: "busy", sid: "${sid}", before: 0 }) });
      onEvent({ data: JSON.stringify({ type: "result", sid: "${sid}", subtype: "success", turns: 1, cost: 0.01 }) });
      onEvent({ data: JSON.stringify({ type: "idle", sid: "${sid}" }) });
      onEvent({ data: JSON.stringify({ type: "suggestion", sid: "${sid}", text: "OK, triển khai đi" }) });
    `);

    await expect(page.locator("#nextRow .nchip")).toBeVisible();
    await expect(page.locator("#nextRow .nchip")).toContainText("OK, triển khai đi");
    await expect(page.locator("#ghost")).toBeVisible();
    await expect(page.locator("#ghost")).toContainText("OK, triển khai đi");

    // Typing hides chip and ghost; clearing shows them again
    await page.locator("#prompt").fill("x");
    await expect(page.locator("#nextRow")).toBeHidden();
    await expect(page.locator("#ghost")).toBeHidden();
    await page.locator("#prompt").fill("");
    await expect(page.locator("#nextRow .nchip")).toBeVisible();
    await expect(page.locator("#ghost")).toBeVisible();

    // Pressing Tab fills textarea without sending
    await page.locator("#prompt").focus();
    await page.locator("#prompt").press("Tab");
    await expect(page.locator("#prompt")).toHaveValue("OK, triển khai đi");
    await expect(page.locator("#nextRow")).toBeHidden();
    await expect(page.locator("#ghost")).toBeHidden();
    expect(promptCalls).toBe(0);
  });

  test("interrupted result shows Continue button and sends tiếp tục", async ({ page }) => {
    const sid = "00000000-0000-4000-8000-00000000a102";
    let posted: any = null;
    await page.route("**/prompt", async (route) => {
      posted = route.request().postDataJSON();
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
    });
    await page.goto("/");
    await page.waitForFunction("connects > 0 && !syncing");
    await page.evaluate(`
      localStorage.removeItem("monkey.next.${sid}");
      state.sessionId = "${sid}";
      onEvent({ data: JSON.stringify({ type: "busy", sid: "${sid}", before: 0 }) });
      onEvent({ data: JSON.stringify({ type: "result", sid: "${sid}", subtype: "success", interrupted: true, turns: 1, cost: 0.01 }) });
      onEvent({ data: JSON.stringify({ type: "idle", sid: "${sid}" }) });
    `);

    await expect(page.locator("#nextRow .nchip.cont")).toBeVisible();
    await expect(page.locator("#nextRow .nchip.cont")).toContainText("Continue");
    await expect(page.locator(".result .cont-lnk")).toBeVisible();
    await expect(page.locator("#ghost")).toBeHidden();

    await page.locator("#nextRow .nchip.cont").click();
    await expect.poll(() => posted?.text).toBe("tiếp tục");
    await expect(page.locator("#nextRow")).toBeHidden();
  });

  test("error shows Continue and busy hides the row", async ({ page }) => {
    const sid = "00000000-0000-4000-8000-00000000a103";
    await page.goto("/");
    await page.waitForFunction("connects > 0 && !syncing");
    await page.evaluate(`
      localStorage.removeItem("monkey.next.${sid}");
      state.sessionId = "${sid}";
      onEvent({ data: JSON.stringify({ type: "busy", sid: "${sid}", before: 0 }) });
      onEvent({ data: JSON.stringify({ type: "error", sid: "${sid}", message: "API error: overloaded" }) });
      onEvent({ data: JSON.stringify({ type: "idle", sid: "${sid}" }) });
    `);

    await expect(page.locator("#nextRow .nchip.cont")).toBeVisible();

    await page.evaluate(`onEvent({ data: JSON.stringify({ type: "busy", sid: "${sid}", before: 0 }) });`);
    await expect(page.locator("#nextRow")).toBeHidden();
  });

  test("Shift+Tab still cycles #mode while a suggestion is visible", async ({ page }) => {
    const sid = "00000000-0000-4000-8000-00000000a104";
    await page.goto("/");
    await page.waitForFunction("connects > 0 && !syncing");
    await page.evaluate(`
      localStorage.removeItem("monkey.next.${sid}");
      state.sessionId = "${sid}";
      onEvent({ data: JSON.stringify({ type: "suggestion", sid: "${sid}", text: "Run tests" }) });
    `);

    await expect(page.locator("#nextRow .nchip")).toBeVisible();
    const before = await page.locator("#mode").inputValue();
    await page.locator("#prompt").focus();
    await page.keyboard.press("Shift+Tab");
    const after = await page.locator("#mode").inputValue();
    expect(after).not.toBe(before);
    await expect(page.locator("#prompt")).toHaveValue("");
  });
});
