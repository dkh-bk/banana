// What the sidebar shows right after a page load. Offline: fake session list, transcript and event stream.
import { test, expect, type Page } from "@playwright/test";

const A = "/tmp/boot/first", B = "/tmp/boot/second", BUSY = "/tmp/boot/busy";
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const s = (n: number, cwd: string, over: object = {}) => ({
  id: uid(n), backend: "claude", pinned: false, title: `session ${n}`, lastModified: Date.now() - n * 60_000, cwd, groupCwd: cwd, branch: "main", parent: null, ...over,
});
const many = (from: number, cwd: string) => Array.from({ length: 40 }, (_, i) => s(from + i, cwd));
const TARGET = 135, PARENT = 136, KID = 137, RUNNING = 200;
const sessions = [
  ...many(1, A), ...many(100, B).map((x) => (x.id === uid(KID) ? { ...x, parent: uid(PARENT) } : x)), s(RUNNING, BUSY),
];

async function open(page: Page, url: string) {
  await page.route(/\/sessions(\?with=.*)?$/, async (r) => r.fulfill({ json: { ...(await r.fetch().then((x) => x.json())), sessions } }));
  await page.route(/\/sessions\/[0-9a-f-]{36}\?/, (r) => r.fulfill({ json: { items: [], total: 0, start: 0, hasMore: false } }));
  const events = [{ type: "hello" }, { type: "busy", sid: uid(RUNNING) }, { type: "synced" }];
  await page.route("**/events", (r) => r.fulfill({ contentType: "text/event-stream", body: "retry: 600000\n\n" + events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") }));
  await page.goto(url);
  await expect(page.locator(`.s[data-id="${uid(RUNNING)}"]`)).toHaveClass(/running/); // live state arrived
  await page.waitForFunction("!syncing && !sessLoad");
}
const openFolders = (page: Page) => page.locator(".proj[open]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.cwd));

test("without a session id: the home view, every folder closed", async ({ page }) => {
  await open(page, "/");
  await expect(page.locator("#wrap .empty")).toBeVisible();
  expect(await openFolders(page)).toEqual([]);
});

test("with a session id: only its folder is open, scrolled to its row", async ({ page }) => {
  await open(page, `/?session=${uid(TARGET)}`);
  const row = page.locator(`.s[data-id="${uid(TARGET)}"]`);
  await expect(row).toHaveClass(/active/);
  await expect(row).toBeInViewport({ ratio: 1 });
  expect(await openFolders(page)).toEqual([B]);
});

test("a session inside a folded parent is unfolded", async ({ page }) => {
  await page.addInitScript((id) => localStorage.setItem("nestFolded", JSON.stringify([id])), uid(PARENT));
  await open(page, `/?session=${uid(KID)}`);
  await expect(page.locator(`.s[data-id="${uid(KID)}"]`)).toBeInViewport({ ratio: 1 });
});

test("the first session started from the home view opens its folder", async ({ page }) => {
  await open(page, "/");
  await page.evaluate((x) => (window as any).eval(`state.sessions.unshift({ ...${JSON.stringify(x)}, cwd: state.cwd, groupCwd: state.cwd }); state.sessionId = "${x.id}"; redrawSessions();`), s(300, "") as any);
  await expect(page.locator(`.s[data-id="${uid(300)}"]`)).toBeVisible();
  expect(await openFolders(page)).toHaveLength(1);
});

test("running sessions come first, then New ones, and a closed folder with a New one says so", async ({ page }) => {
  await page.addInitScript((id) => localStorage.setItem("unread", JSON.stringify([id])), uid(38));
  await open(page, `/?session=${uid(1)}`);
  await page.evaluate(([run, go]) => (window as any).eval(`runs.set("${run}", { events: [] }); goRuns.set("${go}", 1); redrawSessions();`), [uid(39), uid(40)]);
  const folder = (cwd: string) => page.locator(`.proj[data-cwd="${cwd}"]`);
  const ids = () => folder(A).locator(".s").evaluateAll((els) => els.slice(0, 4).map((e) => (e as HTMLElement).dataset.id));
  expect(await ids()).toEqual([uid(39), uid(40), uid(38), uid(1)]);
  // an old New session on top does not push its folder below less recent ones
  await page.evaluate(() => (window as any).eval("runs.clear(); goRuns.clear(); redrawSessions();"));
  expect(await ids()).toEqual([uid(38), uid(1), uid(2), uid(3)]);
  const at = (cwd: string) => page.locator(".proj").evaluateAll((els, c) => els.findIndex((e) => (e as HTMLElement).dataset.cwd === c), cwd);
  await page.evaluate((id) => (window as any).eval(`state.sessions.find((s) => s.id === "${id}").lastModified = 1; redrawSessions();`), uid(38));
  expect(await at(A)).toBeLessThan(await at(B));

  const mark = (cwd: string) => folder(cwd).locator("summary .marks .mk-new");
  await expect(mark(A)).toBeHidden(); // open: the row itself shows New
  await folder(A).locator(".pname").click();
  await expect(mark(A)).toBeVisible();
  await expect(mark(B)).toBeHidden();
  await page.evaluate(() => (window as any).eval("unread.clear(); render();"));
  await expect(mark(A)).toBeHidden();
});

test("a closed folder shows a spinner for running and claude-go sessions, and Input for a waiting one", async ({ page }) => {
  await open(page, "/");
  const mark = (cwd: string, kind: string) => page.locator(`.proj[data-cwd="${cwd}"] summary .marks .mk-${kind}`);
  const live = (js: string) => page.evaluate((x) => (window as any).eval(`${x}; render();`), js);
  await expect(mark(BUSY, "run")).toBeVisible();
  await expect(mark(BUSY, "input")).toBeHidden();
  await expect(mark(A, "run")).toBeHidden();
  await live(`perms.set("p1", "${uid(RUNNING)}")`);
  await expect(mark(BUSY, "input")).toBeVisible();
  await expect(mark(BUSY, "run")).toBeHidden();
  await live(`goRuns.set("${uid(1)}", 1); unread.add("${uid(2)}")`);
  await expect(mark(A, "run")).toBeVisible();
  await expect(mark(A, "new")).toBeVisible(); // both at once: neither hides the other
  expect((await mark(A, "new").boundingBox())!.height).toBeLessThan(24); // a pill, no style of the New button leaks in
  // all three at once, with the hover buttons out: the folder name stays readable
  await live(`perms.set("p2", "${uid(3)}")`);
  const name = page.locator(`.proj[data-cwd="${A}"] .pname`);
  await page.locator(`.proj[data-cwd="${A}"] summary`).hover();
  await expect(mark(A, "input")).toBeVisible();
  await expect(mark(A, "new")).toBeVisible();
  expect(await name.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  await name.click();
  await expect(mark(A, "run")).toBeHidden(); // open: the rows show it
  await expect(mark(A, "new")).toBeHidden();
});

test("a link to an archived session opens it, with its row marked, until another one is opened", async ({ page, request }) => {
  const list = async (q = "") => (await (await request.get("/sessions" + q)).json()).sessions as any[];
  const src = (await list()).find((x) => x.backend === "claude" && !x.parent);
  test.skip(!src, "needs at least one existing session");
  const { sessionId: id } = await (await request.post(`/sessions/${src.id}/fork`, { data: {} })).json();
  try {
    await request.post(`/sessions/${id}/archive`, { data: {} });
    expect((await list()).some((x) => x.id === id)).toBe(false);
    expect((await list("?with=not-an-id")).some((x) => x.id === id)).toBe(false);
    await page.goto(`/?session=${id}`);
    await page.waitForFunction("connects > 0 && !syncing && !sessLoad");
    const row = page.locator(`.s[data-id="${id}"]`);
    await expect(row).toHaveClass(/active/);
    await expect(row).toContainText("Archived");
    await expect(row).toBeInViewport({ ratio: 1 });
    await expect(page.locator(".proj[open]")).toHaveCount(1);
    await expect(page).toHaveURL(new RegExp(`session=${id}`));
    // the newest session on this machine: its last page may hold no user message
    await expect(page.locator("#wrap").locator(".user, .text, .steps").first()).toBeAttached();
    await page.evaluate(() => (window as any).eval("newSession().then(() => loadSessions())"));
    await expect(row).toHaveCount(0);
  } finally {
    await request.post(`/sessions/${id}/delete`, { data: {} });
  }
});
