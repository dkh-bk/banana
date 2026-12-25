// Records the README demo: the real UI on a throwaway server, with scripted agent replies.
// Run: npx tsx scripts/demo/record.ts [out.mp4]   (needs ffmpeg)
// SCENES=4,5 records only those scenes; DEMO_PORT lets several takes run at once.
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
  await page.route("**/prompt", async (r) => { sid = r.request().postDataJSON().sessionId; await r.fulfill(ok); });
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
    for (const w of text.match(/\S+\s*/g) ?? []) { await emit({ type: "text", text: w, ...extra }); await sleep(48); }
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
      await sleep(700);
    }
    await page.evaluate(({ x, y }) => {
      const r = document.getElementById("ring")!;
      r.style.left = `${x}px`; r.style.top = `${y}px`;
      r.classList.remove("on"); void r.offsetWidth; r.classList.add("on");
    }, p);
    await page.mouse.click(p.x, p.y);
  };
  const type = (text: string) => app.locator("#prompt").pressSequentially(text, { delay: 38 });

  await page.evaluate(() => { document.getElementById("cur")!.style.transform = "translate(900px, 420px)"; });
  await sleep(1200);

  const wanted = (process.env.SCENES ?? "1,2,3,4,5,6,7").split(",").map(Number);
  if (wanted[0] !== 1) {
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

  const scenes: Record<number, () => Promise<void>> = {
    // title card, then the app
    1: async () => {
      await sleep(2600);
      await show("card", false);
      await show("win", true);
      await sleep(500);
      await show("cur", true);
      await sleep(1700);
    },
    // chat and approve
    2: async () => {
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
    await sleep(2200);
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
    await sleep(1500);
    },
    // call a reviewer
    3: async () => {
    await caption("Call another agent in to review");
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
    await sleep(2200);
    await click(app.locator("[data-rv-send]"));
    await app.waitForFunction("$('prompt').value.startsWith('Review from')", null, { timeout: 5000 });
    await sleep(1600);
    await zoom(1);
    await sleep(1000);
    },
    // hand the session to another agent
    4: async () => {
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
      await sleep(1900);
      const hand = await app.locator("#prompt").inputValue();
      await app.locator("#prompt").press("Enter");
      await sleep(300);
      await emit({ type: "busy", before: 0, cwd: SHOP, backend: "agy", model: "fake-neon" });
      await emit({ type: "user", uuid: "00000000-0000-4000-8000-000000000002", text: hand, images: [] });
      await sleep(600);
      await emit({ type: "tool", id: "h1", name: "Read", input: { path: hand.match(/\.agent-tmp\/[\w.-]+/)![0] } });
      await sleep(500);
      await emit({ type: "tool_result", id: "h1", content: "ok" });
      await stream("I have the full context. Next: compare the codes in lower case and add a test.");
      await emit({ type: "result", subtype: "success", backend: "agy", model: "fake-neon", usage: { totalTokens: 5120 } });
      await emit({ type: "idle" });
      await sleep(1500);
      await zoom(1);
      await sleep(700);
    },
    // a claude-go run in the background, read from its own transcript file
    5: async () => {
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
      await sleep(2300);
      turns.push(...step("g3", "Bash", { command: "npm test -- discount" }));
      write();
      await sleep(2300);
      turns.push({ role: "user", text: [{ type: "tool_result", tool_use_id: "g3", content: "12 passed" }] }, { role: "assistant", text: "**12 tests pass** on the new runner. Moving to the next file." });
      write();
      await app.getByText("12 tests pass").waitFor({ timeout: 6000 });
      await sleep(1500);
      await zoom(1);
      await sleep(700);
    },
    // terminal and files
    6: async () => {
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
      await click(app.locator("#filesBtn"));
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
    7: async () => {
      await app.evaluate(`localStorage.removeItem("term"); localStorage.removeItem("files")`); // the phone opens on the chat
      await page.evaluate((id) => { (document.getElementById("papp") as HTMLIFrameElement).src = `/?session=${id}`; }, shopSid);
      app = await frameOf("papp");
      sid = shopSid;
      await app.waitForFunction(`typeof connects !== "undefined" && connects > 0 && !syncing && state.sessionId === ${JSON.stringify(sid)}`);
      await show("cur", false);
      await show("win", false);
      await caption("Pick it up on your phone");
      await show("phone", true);
      await sleep(1200);
      const ask = "Add a test for this";
      await app.locator("#prompt").pressSequentially(ask, { delay: 50 });
      await sleep(300);
      await app.locator("#send").evaluate((el) => (el as HTMLElement).click());
      await sleep(200);
      await emit({ type: "busy", before: 2, cwd: SHOP });
      await emit({ type: "user", uuid: "00000000-0000-4000-8000-000000000003", text: ask, images: [] });
      await sleep(600);
      await emit({ type: "tool", id: "m1", name: "Edit", input: { file_path: "tests/discount.test.ts", old_string: "// cart discount tests", new_string: 'test("a repeated code counts once", () => {});' } });
      await sleep(700);
      await emit({ type: "tool_result", id: "m1", content: "The file has been updated." });
      await stream("Added a test for a cart that holds the same code twice. It passes.");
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
    if (n > 2) await needSession();
    if (n > 2) shopSid ||= sid; // scene 7 opens this session again on the phone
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
    "-vf", "fps=30,scale=1920:1080:flags=lanczos,format=yuv420p", "-c:v", "libx264", "-preset", "slow", "-crf", "20", "-movflags", "+faststart", out], { stdio: "inherit" });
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
