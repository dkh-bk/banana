// Records the README demo: the real UI on a throwaway server, with scripted agent replies.
// Run: npx tsx scripts/demo/record.ts [out.mp4]   (needs ffmpeg)
// SCENES=office,chats records only those scenes; DEMO_PORT lets several takes run at once.
import { chromium, type Frame, type Locator } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { DISCOUNT_FILE, NEW, OLD, PORT, REPO, SHOP, applyFix, buildSandbox, markGoRun, startServer, writeSession } from "./sandbox.js";

const out = resolve(process.argv[2] ?? join(REPO, ".agent-tmp", "demo.mp4"));
const frames = mkdtempSync(join(tmpdir(), "banana-demo-frames-"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

buildSandbox();
const server = await startServer();
process.on("exit", () => server.kill());
const browser = await chromium.launch({ channel: "chrome", args: ["--force-device-scale-factor=1.5", "--hide-scrollbars"] });
try {
  // A time zone where it is about 10 in the morning, so the greeting and times look the same in every take.
  const ahead = ((10 - new Date().getUTCHours() + 36) % 24) - 12;
  const timezoneId = `Etc/GMT${ahead > 0 ? "-" : "+"}${Math.abs(ahead)}`;
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5, colorScheme: "dark", timezoneId, serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => console.error("page error:", e.message));

  await page.route("**/demo-stage", (r) => r.fulfill({ contentType: "text/html", body: readFileSync(join(import.meta.dirname, "stage.html"), "utf8") }));
  // The fake ACP agent names its models "Fake …".
  await page.route((u) => u.pathname === "/sessions", async (r) => {
    const res = await r.fetch();
    await r.fulfill({ response: res, body: (await res.text()).replaceAll("Fake Neon", "Neon Medium").replaceAll("Fake Hydrogen", "Neon High") });
  });
  let sid = "", answer = "", answered = () => {};
  const ASK = "Discount codes are applied twice at checkout. Find out why and fix it.";
  const ok = { status: 202, contentType: "application/json", body: "{}" };
  let aux = ""; // the last Quick Chat or side chat, whose events never belong to the main session
  await page.route("**/prompt", async (r) => {
    const b = r.request().postDataJSON();
    if (b.sideOf || b.cwd !== SHOP) aux = b.sessionId; else sid = b.sessionId;
    await r.fulfill(ok);
  });
  await page.route("**/permission", async (r) => { answer = r.request().postDataJSON().answer; await r.fulfill(ok); answered(); });
  const review = { id: "demo-review", reviewer: "agy", model: "fake-neon", ask: "", host: "", startedAt: 0 };
  await page.route((u) => u.pathname === "/review", async (r) => {
    Object.assign(review, { ask: r.request().postDataJSON().text, host: r.request().postDataJSON().host, startedAt: Date.now() });
    await r.fulfill({ ...ok, body: JSON.stringify({ id: review.id }) });
  });
  await page.route((u) => u.pathname === "/reviews", (r) => r.fulfill({ ...ok, status: 200, body: JSON.stringify({ reviews: review.host && new URL(r.request().url()).searchParams.get("host") === review.host ? [review] : [] }) }));

  await page.goto(`http://localhost:${PORT}/demo-stage`);
  const frameOf = async (id: string) => (await (await page.$(`#${id}`))!.contentFrame())!;
  let app: Frame = await frameOf("app");
  await app.waitForFunction("typeof connects !== 'undefined' && connects > 0 && !syncing");
  await app.evaluate(`newSession(${JSON.stringify(SHOP)}).then(() => { $("mode").value = "default"; render(); })`);

  const emit = (e: object) => app.evaluate((ev) => (window as any).onEvent({ data: JSON.stringify(ev) }), { sid, ...e });
  const stream = async (text: string, extra: object = {}) => {
    for (const w of text.match(/\S+\s*/g) ?? []) { await emit({ type: "text", text: w, ...extra }); await sleep(40); }
  };
  const caption = async (text: string) => {
    await page.evaluate(() => document.getElementById("cap")!.classList.add("off"));
    await sleep(250);
    await page.evaluate((t) => { const c = document.getElementById("cap")!; c.textContent = t; c.classList.remove("off"); }, text);
  };
  // Zoom keeps the point (x, y), as fractions of the window, in place.
  const zoom = (k: number, x = 0, y = 0) => page.evaluate(([k, x, y]) => {
    const a = document.getElementById("app")!;
    a.style.transform = `translate(${a.clientWidth * x * (1 - k)}px, ${a.clientHeight * y * (1 - k)}px) scale(${k})`;
  }, [k, x, y]);
  // Page position of an element in the app. boundingBox() ignores the CSS scale of the iframe.
  const spot = async (l: Locator) => {
    await l.waitFor();
    const b = await l.evaluate((el) => { const q = el.getBoundingClientRect(); return { x: q.x, y: q.y, w: q.width, h: q.height }; });
    const f = await (await app.frameElement()).evaluate((n) => { const a = n as HTMLElement, q = a.getBoundingClientRect(); return { x: q.x, y: q.y, k: q.width / a.clientWidth }; });
    return { x: f.x + f.k * (b.x + Math.min(b.w / 2, 120)), y: f.y + f.k * (b.y + b.h / 2) };
  };
  const hover = async (l: Locator) => {
    const p = await spot(l);
    await page.evaluate(({ x, y }) => { document.getElementById("cur")!.style.transform = `translate(${x - 4}px, ${y - 2}px)`; }, p);
    await sleep(700);
    await page.mouse.move(p.x, p.y);
  };
  const click = async (l: Locator) => {
    let p = { x: -99, y: -99 };
    for (let i = 0; i < 4; i++) { // the layout can shift while the cursor travels: aim again until it holds still
      const q = await spot(l);
      if (Math.hypot(q.x - p.x, q.y - p.y) < 3) break;
      p = q;
      await page.evaluate(({ x, y }) => { document.getElementById("cur")!.style.transform = `translate(${x - 4}px, ${y - 2}px)`; }, p);
      await sleep(560);
    }
    await page.evaluate(({ x, y }) => {
      const r = document.getElementById("ring")!;
      r.style.left = `${x}px`; r.style.top = `${y}px`;
      r.classList.remove("on"); void r.offsetWidth; r.classList.add("on");
    }, p);
    await page.mouse.click(p.x, p.y);
  };
  const type = (text: string) => app.locator("#prompt").pressSequentially(text, { delay: 32 });

  await page.evaluate(() => { document.getElementById("cur")!.style.transform = "translate(900px, 420px)"; });
  await sleep(1200);

  const wanted = (process.env.SCENES ?? "intro,chat,settings,office,season,review,chats,tour,handoff,live,panels,phone").split(",");
  if (wanted[0] !== "intro") {
    await page.evaluate(() => { for (const id of ["win", "cur"]) document.getElementById(id)!.classList.remove("hide"); document.getElementById("card")!.classList.add("hide"); });
    await sleep(600);
  }

  // ---------- capture ----------
  const cdp = await context.newCDPSession(page);
  const shots: { file: string; at: number }[] = [];
  cdp.on("Page.screencastFrame", (f) => {
    const file = join(frames, `${String(shots.length).padStart(5, "0")}.jpg`);
    writeFileSync(file, Buffer.from(f.data, "base64"));
    shots.push({ file, at: f.metadata.timestamp! });
    cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  const t0 = Date.now() / 1000;
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 95, maxWidth: 1920, maxHeight: 1080 });

  const show = (id: string, on: boolean) => page.evaluate(([id, on]) => { document.getElementById(id as string)!.classList.toggle("hide", !on); }, [id, on] as const);
  const FIXED = "**Fixed.** Each discount code now counts once, even when the cart holds it twice.";
  // A scene recorded alone still needs the session that scene 2 would have made.
  const needSession = async () => {
    if (sid) return;
    sid = randomUUID();
    applyFix();
    writeSession(sid, SHOP, [{ role: "user", text: ASK }, { role: "assistant", text: FIXED }]);
    await app.evaluate(`loadSessions().then(() => openSession(${JSON.stringify(sid)}, ${JSON.stringify(SHOP)}, "main"))`);
  };

  // The header button of a plugin; turned on here when the settings scene was not recorded.
  const plugin = async (id: string, title: string) => {
    const btn = app.locator(`#pluginBtns button[title="${title}"]`);
    if (!(await btn.count())) await app.locator(`[data-plugin-toggle="${id}"]`).evaluate((el) => (el as HTMLInputElement).click());
    await btn.waitFor({ timeout: 5000 });
    return btn;
  };

  const scenes: Record<string, () => Promise<void>> = {
    // title card, then the app
    intro: async () => {
      await sleep(2200);
      await show("card", false);
      await show("win", true);
      await sleep(500);
      await show("cur", true);
      await sleep(1700);
    },
    // chat and approve
    chat: async () => {
      await caption("Chat with Claude Code. Approve each step.");
      await click(app.locator("#prompt"));
      await zoom(1.3, 1, 1);
      await type(ASK);
      await sleep(350);
      await app.locator("#prompt").press("Enter");
      await app.waitForFunction("runs.size > 0");
      await emit({ type: "busy", before: 0, cwd: SHOP, title: ASK });
      await emit({ type: "user", uuid: "00000000-0000-4000-8000-000000000001", text: ASK, images: [] });
      writeSession(sid, SHOP, [{ role: "user", text: ASK }]);
      await sleep(900);
      await emit({ type: "tool", id: "t1", name: "Read", input: { file_path: "src/cart/discount.ts" } });
      await sleep(700);
      await emit({ type: "tool_result", id: "t1", content: readFileSync(DISCOUNT_FILE, "utf8") });
      await stream("The loop runs once per entry, so a code that was added twice is applied twice. I will keep one entry per code.");
      const edit = { file_path: "src/cart/discount.ts", old_string: OLD, new_string: NEW };
      await emit({ type: "tool", id: "t2", name: "Edit", input: edit });
      const approved = new Promise<void>((r) => { answered = r; });
      await emit({ type: "permission", id: "p1", name: "Edit", input: edit });
      await sleep(1600);
      await click(app.locator(".perm-allow"));
      await approved;
      if (answer !== "y") throw new Error(`permission answer was "${answer}"`);
      applyFix();
      await emit({ type: "permission_done", id: "p1" });
      await emit({ type: "tool_result", id: "t2", content: "The file has been updated." });
      await sleep(400);
      await stream(FIXED);
      await emit({ type: "result", subtype: "success", turns: 3, cost: 0.0412 });
      writeSession(sid, SHOP, [{ role: "user", text: ASK }, { role: "assistant", text: FIXED }]);
      await emit({ type: "idle" });
      await sleep(1100);
      await zoom(1);
      await sleep(700);
    },
    // theme, accent and plugins
    settings: async () => {
      await caption("Your theme, your accent color");
      await click(app.locator("#gearBtn"));
      await zoom(1.2, 0.5, 0);
      await sleep(950);
      await click(app.locator('#themeSeg [data-val="light"]'));
      await sleep(900);
      await click(app.locator('#accentSwatches [data-accent="violet"]'));
      await sleep(700);
      await app.locator('#accentSwatches [data-accent="orange"]').evaluate((el) => (el as HTMLElement).click());
      await click(app.locator('#themeSeg [data-val="dark"]'));
      await sleep(400);
      await caption("Turn on the plugins you like");
      await app.locator("#pluginList").evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "center" }));
      await sleep(700);
      for (const id of ["session-office", "seasonal-effects"]) {
        await click(app.locator(`[data-plugin-toggle="${id}"]`));
        await sleep(250);
      }
      await sleep(500);
      await app.evaluate(`$("setDlg").close()`);
      await zoom(1);
      await sleep(500);
    },
    // Session Office plugin, following a turn
    office: async () => {
      await caption("Watch your agent work in a 3D office");
      await click(await plugin("session-office", "Session Office"));
      await zoom(1.35, 0.4, 0.75);
      await sleep(900);
      const ask = "Now add a test for it";
      await app.evaluate(`$("prompt").value = ${JSON.stringify(ask)}; $("form").requestSubmit()`); // the office covers the composer
      await sleep(150);
      await emit({ type: "busy", before: 2, cwd: SHOP });
      await emit({ type: "user", uuid: "00000000-0000-4000-8000-000000000004", text: ask, images: [] });
      const steps: [string, object, string][] = [
        ["Read", { file_path: "tests/discount.test.ts" }, "// cart discount tests"],
        ["Edit", { file_path: "tests/discount.test.ts", old_string: "// cart discount tests", new_string: 'test("a repeated code counts once", () => {});' }, "The file has been updated."],
        ["Bash", { command: "npm test" }, "1 passed"],
      ];
      for (const [i, [name, input, result]] of steps.entries()) {
        await emit({ type: "tool", id: `o${i}`, name, input });
        await sleep(2000);
        await emit({ type: "tool_result", id: `o${i}`, content: result });
      }
      const text = "Added the test. It passes.";
      await stream(text);
      await emit({ type: "result", subtype: "success", turns: 4, cost: 0.0203 });
      writeSession(sid, SHOP, [{ role: "user", text: ASK }, { role: "assistant", text: FIXED }, { role: "user", text: ask }, { role: "assistant", text }]);
      await emit({ type: "idle" });
      await sleep(1300);
      await zoom(1);
      await sleep(950);
      await click(app.locator("#pluginViewClose"));
      await sleep(300);
    },
    // Seasonal Effects plugin
    season: async () => {
      await caption("Snow in winter, petals for T\u1ebft");
      await click(await plugin("seasonal-effects", "Seasonal effects"));
      await click(app.locator('#pluginView [data-effect="snow"]'));
      await sleep(300);
      await click(app.locator("#pluginViewClose"));
      await sleep(1300);
      await click(await plugin("seasonal-effects", "Seasonal effects"));
      await click(app.locator('#pluginView [data-effect="tet"]'));
      await sleep(1300);
      await app.locator('#pluginView [data-effect="off"]').evaluate((el) => (el as HTMLElement).click());
      await app.locator("#pluginViewClose").evaluate((el) => (el as HTMLElement).click());
    },
    // Quick Chat, then a side chat
    chats: async () => {
      const reply = async (text: string, extra: object) => {
        await sleep(250);
        await emit({ type: "busy", before: 0, ...extra });
        await sleep(500);
        await stream(text, extra);
        await emit({ type: "result", subtype: "success", turns: 1, cost: 0.0021, ...extra });
        await emit({ type: "idle", ...extra });
      };
      await caption("Quick Chat: ask, then throw it away");
      await click(app.locator("#qcFab"));
      await app.evaluate(`$("qcPop").style.height = "400px"`); // resizable by the user; the demo window is short
      await zoom(1.3, 1, 0.2);
      await sleep(700);
      await app.locator("#qcInput").focus();
      await app.locator("#qcInput").pressSequentially("Regex for a 6-digit code?", { delay: 32 });
      await app.locator("#qcInput").press("Enter");
      await app.waitForFunction("!$('qcInput').value");
      await reply("`^\\d{6}$` matches exactly six digits.", { sid: aux });
      await sleep(1500);
      await app.locator("#qcInput").press("Alt+KeyM");
      await app.locator("#qcPop").waitFor({ state: "hidden" });
      await zoom(1);
      await sleep(700);
      await caption("Side chat: ask without stopping the work");
      await click(app.locator("#scBtn"));
      await zoom(1.25, 1, 1);
      await sleep(950);
      await click(app.locator("#sPrompt"));
      const q = "Why a Map and not a Set?";
      await app.locator("#sPrompt").pressSequentially(q, { delay: 32 });
      await app.locator("#sPrompt").press("Enter");
      await app.waitForFunction("!$('sPrompt').value");
      await emit({ type: "user", sid: aux, text: q, images: [] });
      await zoom(1.25, 1, 0);
      await reply("Each entry is an object, so a Set would keep both copies. The Map compares the code itself.", { sid: aux });
      await sleep(1600);
      await zoom(1);
      await sleep(950);
      await click(app.locator("#sMin"));
      await app.locator("#sidechat").waitFor({ state: "hidden" });
      await sleep(300);
    },
    // small things, about two seconds each
    tour: async () => {
      await caption("Find any session");
      await click(app.locator("#searchBtn"));
      await app.locator("#sq").pressSequentially("pay", { delay: 90 });
      await sleep(1300);
      await app.locator("#sq").press("Escape");
      await caption("Commands and skills");
      await app.locator("#prompt").focus();
      await zoom(1.3, 1, 1);
      await type("/");
      await app.locator("#slashPop").waitFor({ timeout: 3000 });
      await sleep(1500);
      await app.locator("#prompt").press("Escape");
      await app.evaluate(`$("prompt").value = ""; render()`);
      await caption("Model and effort");
      await click(app.locator("#modelBtn"));
      await sleep(1400);
      await app.locator("#prompt").press("Escape");
      await caption("Pin, fork and nest sessions");
      await zoom(1.3, 0, 0.2);
      const row = app.locator(`.s[data-id="${sid}"]`);
      await row.evaluate((el) => { el.closest("details")!.open = true; });
      await sleep(500);
      await hover(row);
      await click(row.locator(".more"));
      await sleep(400);
      await hover(app.locator('.menu .mi[data-k="nest"]'));
      await sleep(900);
      await app.evaluate("closeMenu()");
    },
    // call a reviewer
    review: async () => {
      await caption("Call another agent in to review");
      await zoom(1.3, 1, 1);
      await sleep(700);
      await click(app.locator("#prompt"));
      await type("@");
      await sleep(900);
      await click(app.locator("#atPop .item.rv", { hasText: "@agy" }));
      await app.waitForFunction("review.target === 'agy'", null, { timeout: 5000 });
      await sleep(600);
      await type("Any edge case left?");
      await sleep(300);
      await app.locator("#prompt").press("Enter");
      await app.waitForFunction("!review.target");
      // Review cards do not follow the bottom by themselves, so scroll like a user would.
      const follow = () => app.evaluate(`log.scrollTo({ top: log.scrollHeight, behavior: "smooth" })`);
      const rv = { review: review.id, host: sid };
      await emit({ type: "busy", ...rv });
      await emit({ type: "tool", id: "r1", name: "Read", input: { path: "src/cart/discount.ts" }, ...rv });
      await follow();
      await sleep(700);
      await emit({ type: "tool", id: "r2", name: "Bash", input: { command: "git diff" }, ...rv });
      await follow();
      await sleep(700);
      const verdict = "The fix is right. One case is left: `SAVE10` and `save10` still count as two codes. Compare them in lower case.";
      await stream(verdict, rv);
      await follow();
      await emit({ type: "result", subtype: "success", ...rv });
      Object.assign(review, { status: "done", text: verdict, tools: [{ name: "Read" }, { name: "Bash" }], endedAt: Date.now(), at: 2 });
      await follow();
      await sleep(1700);
      await click(app.locator("[data-rv-send]"));
      await app.waitForFunction("$('prompt').value.startsWith('Review from')", null, { timeout: 5000 });
      await sleep(1600);
      await app.evaluate(`$("prompt").value = ""; render()`);
      await zoom(1);
      await sleep(1000);
    },
    // hand the session to another agent
    handoff: async () => {
      await caption("Hand the session to another agent");
      await app.evaluate(`$("prompt").value = ""; render()`);
      const row = app.locator(`.s[data-id="${sid}"]`);
      await row.evaluate((el) => { el.closest("details")!.open = true; });
      await zoom(1.3, 0, 0.2);
      await sleep(900);
      await hover(row);
      await click(row.locator(".more"));
      await sleep(500);
      await click(app.locator('.menu .mi[data-k="continue"]'));
      await sleep(600);
      await click(app.locator('.menu .mi[data-k="agy"]'));
      await app.locator(".handoff-chip").waitFor({ timeout: 5000 });
      await zoom(1.3, 1, 1);
      await sleep(1400);
      const hand = await app.locator("#prompt").inputValue();
      await app.locator("#prompt").press("Enter");
      await sleep(300);
      await emit({ type: "busy", before: 0, cwd: SHOP, backend: "agy", model: "fake-neon" });
      await emit({ type: "user", uuid: "00000000-0000-4000-8000-000000000002", text: hand, images: [] });
      await sleep(600);
      await emit({ type: "tool", id: "h1", name: "Read", input: { path: hand.match(/\.agent-tmp\/[\w.-]+/)![0] } });
      await sleep(500);
      await emit({ type: "tool_result", id: "h1", content: "ok" });
      await stream("I have the full context. Next: compare the codes in lower case.");
      await emit({ type: "result", subtype: "success", backend: "agy", model: "fake-neon", usage: { totalTokens: 5120 } });
      await emit({ type: "idle" });
      await sleep(1500);
      await zoom(1);
      await sleep(700);
    },
    // a claude-go run in the background, read from its own transcript file
    live: async () => {
      await caption("Watch background runs live");
      const run = randomUUID();
      const step = (id: string, name: string, input: object, result?: string): Parameters<typeof writeSession>[2] => [
        { role: "assistant", text: [{ type: "tool_use", id, name, input }] },
        ...(result ? [{ role: "user" as const, text: [{ type: "tool_result", tool_use_id: id, content: result }] }] : []),
      ];
      const turns: Parameters<typeof writeSession>[2] = [
        { role: "user", text: "Move the cart tests to the new test runner" },
        { role: "assistant", text: "I will move the tests one file at a time and run them after each step." },
        ...step("g1", "Read", { file_path: "tests/discount.test.ts" }, "// cart discount tests"),
      ];
      const write = () => writeSession(run, SHOP, turns, 0, "deepseek-v4.1-flash");
      write();
      markGoRun(run);
      await click(app.locator('#envSwitch .env-btn[data-env="go"]'));
      const row = app.locator(`.s.extbusy[data-id="${run}"]`);
      await row.waitFor({ state: "attached", timeout: 15_000 });
      await row.evaluate((el) => { el.closest("details")!.open = true; });
      await sleep(400);
      await click(row);
      await app.locator("#extNote").getByText("Running in claude-go").waitFor({ timeout: 5000 });
      await zoom(1.3, 1, 1);
      await sleep(1000);
      turns.push(...step("g2", "Edit", { file_path: "tests/discount.test.ts", old_string: "// cart discount tests", new_string: 'import { test } from "node:test";' }, "The file has been updated."));
      write();
      await sleep(2050);
      turns.push(...step("g3", "Bash", { command: "npm test -- discount" }));
      write();
      await sleep(2050);
      turns.push({ role: "user", text: [{ type: "tool_result", tool_use_id: "g3", content: "12 passed" }] }, { role: "assistant", text: "**12 tests pass** on the new runner. Moving to the next file." });
      write();
      await app.getByText("12 tests pass").waitFor({ timeout: 6000 });
      await sleep(1500);
      await zoom(1);
      await sleep(700);
    },
    // terminal and files
    panels: async () => {
      await caption("Terminal and files built in");
      await click(app.locator("#termBtn"));
      const screen = app.locator("#tBody .tpane:not([hidden]) .xterm-rows");
      await screen.getByText("$").first().waitFor({ timeout: 10_000 });
      await zoom(1.3, 1, 0);
      await sleep(500);
      await page.keyboard.type("git diff --stat", { delay: 45 });
      await page.keyboard.press("Enter");
      await screen.getByText("1 file changed").waitFor({ timeout: 5000 });
      await sleep(1300);
      await app.locator("#filesBtn").evaluate((el) => (el as HTMLElement).click()); // plugin buttons can push it under the panel
      await sleep(400);
      await click(app.locator("#fq"));
      await page.keyboard.type("discount", { delay: 45 });
      await sleep(500);
      await page.keyboard.press("Enter");
      await app.locator("#fCode .src .hljs-keyword").first().waitFor({ timeout: 5000 });
      await sleep(900);
      await click(app.locator("#fMax"));
      await sleep(1900);
      await zoom(1);
    },
    // phone, then the end card
    phone: async () => {
      await app.evaluate(`localStorage.clear()`); // the phone opens on the chat, without the panels left open here
      await page.evaluate((id) => { (document.getElementById("papp") as HTMLIFrameElement).src = `/?session=${id}`; }, shopSid);
      app = await frameOf("papp");
      sid = shopSid;
      await app.waitForFunction(`typeof connects !== "undefined" && connects > 0 && !syncing && state.sessionId === ${JSON.stringify(sid)}`);
      await show("cur", false);
      await show("win", false);
      await caption("Pick it up on your phone");
      await show("phone", true);
      await sleep(1200);
      const ask = "Treat SAVE10 and save10 as one";
      await app.locator("#prompt").pressSequentially(ask, { delay: 50 });
      await sleep(300);
      await app.locator("#send").evaluate((el) => (el as HTMLElement).click());
      await sleep(200);
      await emit({ type: "busy", before: 2, cwd: SHOP });
      await emit({ type: "user", uuid: "00000000-0000-4000-8000-000000000003", text: ask, images: [] });
      await sleep(600);
      await emit({ type: "tool", id: "m1", name: "Edit", input: { file_path: "src/cart/discount.ts", old_string: "[d.code, d]", new_string: "[d.code.toLowerCase(), d]" } });
      await sleep(700);
      await emit({ type: "tool_result", id: "m1", content: "The file has been updated." });
      await stream("Done. Codes are now compared in lower case.");
      await emit({ type: "result", subtype: "success", turns: 2, cost: 0.0127 });
      await emit({ type: "idle" });
      await sleep(1700);
      await page.evaluate(() => {
        document.getElementById("cap")!.classList.add("off");
        document.getElementById("line")!.textContent = "Open source, MIT · github.com/dkh-bk/banana";
        document.getElementById("fine")!.textContent = "Scripted demo data";
      });
      await show("phone", false);
      await show("card", true);
      await sleep(3500);
    },
  };
  let shopSid = "";
  for (const n of wanted) {
    if (n !== "intro" && n !== "chat") await needSession();
    if (sid) shopSid ||= sid; // scene 7 opens this session again on the phone
    await scenes[n]();
    console.log(`scene ${n} ends at ${(Date.now() / 1000 - t0).toFixed(1)}s`);
  }
  const end = Date.now() / 1000;
  await cdp.send("Page.stopScreencast");

  // ---------- encode ----------
  const list = shots.map((s, i) => `file '${s.file}'\nduration ${Math.max(0.001, (shots[i + 1]?.at ?? Math.max(end, s.at + 0.04)) - s.at).toFixed(4)}`).join("\n");
  writeFileSync(join(frames, "list.txt"), `${list}\nfile '${shots.at(-1)!.file}'\n`);
  mkdirSync(join(out, ".."), { recursive: true });
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", join(frames, "list.txt"),
    "-vf", "setpts=PTS/1.05,fps=30,scale=1920:1080:flags=lanczos,format=yuv420p", "-c:v", "libx264", "-preset", "medium", "-crf", "24", "-movflags", "+faststart", out], { stdio: "inherit" });
  console.log(`${out}: ${shots.length} frames`);
} catch (err) {
  const shot = join(REPO, ".agent-tmp", `demo-fail-${PORT}.png`);
  await browser.contexts()[0]?.pages()[0]?.screenshot({ path: shot }).then(() => console.error(`screenshot: ${shot}`), () => {});
  throw err;
} finally {
  await browser.close();
  server.kill();
  rmSync(frames, { recursive: true, force: true });
}
