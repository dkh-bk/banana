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
    await expect(page.locator("#wrap .user").first()).toBeAttached();
    await page.evaluate(() => (window as any).eval("newSession().then(() => loadSessions())"));
    await expect(row).toHaveCount(0);
  } finally {
    await request.post(`/sessions/${id}/delete`, { data: {} });
  }
});
