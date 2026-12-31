import { test, expect, type Page } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { nestUnder, readParents, shownParent, type ParentEntry, type Parents } from "../lib/session-parents.js";

const FILE = process.env.SESSION_PARENTS_FILE!; // a temp file, set in playwright.config.ts
const LOCK = `${FILE}.lock`;
const under = (parent: string | null, by: ParentEntry["by"] = "stn"): ParentEntry => ({ parent, by, at: 1 });
const put = (parents: Parents) => writeFileSync(FILE, JSON.stringify({ schema: 1, parents }));

test.beforeEach(() => {
  rmSync(dirname(FILE), { recursive: true, force: true });
  mkdirSync(dirname(FILE), { recursive: true });
});
test.afterAll(() => rmSync(dirname(FILE), { recursive: true, force: true }));

test.describe("parents file", () => {
  test("shownParent is the topmost listed ancestor, and a loop hides nobody", () => {
    const chain = { a: under("b"), b: under("c") };
    expect(shownParent("a", { a: under("b") }, new Set(["a", "b"]))).toBe("b");
    expect(shownParent("a", chain, new Set(["a", "b", "c"]))).toBe("c");
    expect(shownParent("a", chain, new Set(["a", "b"]))).toBe("b");
    expect(shownParent("a", chain, new Set(["a"]))).toBeNull();
    expect(shownParent("a", { a: under(null, "owner") }, new Set(["a"]))).toBeNull();
    const loop = { a: under("b"), b: under("a"), x: under("a") }, all = new Set(["a", "b", "x"]);
    expect(shownParent("a", loop, all)).toBeNull();
    expect(shownParent("b", loop, all)).toBeNull();
    expect(shownParent("x", loop, all)).not.toBeNull();
  });

  test("nestUnder writes one owner entry and creates the folder", () => {
    rmSync(dirname(FILE), { recursive: true });
    nestUnder("a", "b", 5);
    expect(JSON.parse(readFileSync(FILE, "utf8"))).toEqual({ schema: 1, parents: { a: { parent: "b", by: "owner", at: 5 } } });
    expect(existsSync(LOCK)).toBe(false);
  });

  test("nestUnder takes the session's own nested ones along", () => {
    put({ x: under("a"), y: under("a", "owner") });
    nestUnder("a", "b", 5);
    expect(readParents()).toEqual({
      a: { parent: "b", by: "owner", at: 5 },
      x: { parent: "b", by: "stn", at: 5 }, y: { parent: "b", by: "owner", at: 5 },
    });
  });

  test("nestUnder keeps the picked session, so a parent of its own that is gone hides nothing", () => {
    put({ k: under("gone") });
    nestUnder("x", "k", 5);
    expect(shownParent("x", readParents()!, new Set(["x", "k"]))).toBe("k");
    expect(shownParent("x", readParents()!, new Set(["x", "k", "gone"]))).toBe("gone"); // one level again once it is back
  });

  test("nestUnder detaches with an owner entry, and refuses a session's own child", () => {
    put({ b: under("a") });
    expect(() => nestUnder("a", "b", 5)).toThrow("already nested under this one");
    nestUnder("b", null, 6);
    expect(readParents()).toEqual({ b: { parent: null, by: "owner", at: 6 } });
  });

  test("a broken file or an unknown schema is never overwritten", () => {
    for (const text of ["{", '{"schema":2,"parents":{}}', '{"schema":1,"parents":[]}']) {
      writeFileSync(FILE, text);
      expect(() => nestUnder("a", "b", 5)).toThrow("left unchanged");
      expect(readParents()).toBeNull();
      expect(readFileSync(FILE, "utf8")).toBe(text);
      expect(existsSync(LOCK)).toBe(false);
    }
  });

  test("a lock in use stops the write; one left by a dead program is taken over", () => {
    writeFileSync(LOCK, "");
    expect(() => nestUnder("a", "b", 5)).toThrow("locked");
    expect(existsSync(FILE)).toBe(false);
    const old = Date.now() / 1000 - 11;
    utimesSync(LOCK, old, old);
    nestUnder("a", "b", 5);
    expect(readParents()).toEqual({ a: { parent: "b", by: "owner", at: 5 } });
    expect(existsSync(LOCK)).toBe(false);
  });
});

test("POST nest sets the parent in GET /sessions, and bad input is refused", async ({ request }) => {
  const list = async () => (await (await request.get("/sessions")).json()).sessions as any[];
  const claude = (await list()).filter((s) => s.backend === "claude");
  const src = claude.find((s) => s.cwd.endsWith("/" + basename(process.cwd()))) ?? claude[0];
  test.skip(!src, "needs at least one existing session");
  const ids: string[] = [];
  for (let i = 0; i < 2; i++) ids.push((await (await request.post(`/sessions/${src.id}/fork`, { data: {} })).json()).sessionId);
  const [kid, top] = ids;
  const nest = (data: any, id = kid) => request.post(`/sessions/${id}/nest`, { data });
  const parentOf = async () => (await list()).find((s) => s.id === kid).parent;
  try {
    expect(await parentOf()).toBeNull();
    expect((await nest({ parent: top })).status()).toBe(200);
    expect(await parentOf()).toBe(top);
    expect((await nest({ parent: 5 })).status()).toBe(400);
    expect((await nest({})).status()).toBe(400);
    expect((await nest({ parent: kid })).status()).toBe(400);
    expect((await nest({ parent: "00000000-0000-4000-8000-000000000000" })).status()).toBe(404);
    expect((await nest({ parent: kid }, top)).status()).toBe(409);
    expect((await nest({ parent: null })).status()).toBe(200);
    expect(await parentOf()).toBeNull();
    await nest({ parent: top });
    // a parent of another environment is not on screen with them: it must not hide the one that is
    const other = (await list()).find((s) => s.backend !== "claude");
    if (other) {
      put({ ...readParents()!, [top]: under(other.id) });
      expect(await parentOf()).toBe(top);
    }
    await request.post(`/sessions/${top}/archive`, { data: {} });
    expect(await parentOf()).toBeNull();
    writeFileSync(FILE, "{");
    expect((await nest({ parent: null })).status()).toBe(409);
    expect((await request.get("/sessions")).status()).toBe(200);
  } finally {
    for (const id of ids) await request.post(`/sessions/${id}/delete`, { data: {} });
  }
});

test.describe("sidebar", () => {
  const A = "/tmp/nest/etl", B = "/tmp/nest/shop";
  const uid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  const s = (n: number, title: string, cwd: string, over: object = {}) => ({
    id: uid(n), backend: "claude", pinned: false, title, lastModified: Date.now() - n * 60_000, cwd, groupCwd: cwd, branch: "main", parent: null, ...over,
  });
  // 1 top in A; 2 (B) and 3 (A) under it; 4 and 5 top in B; 6 has a parent that is not listed; 7 agy
  const fake = () => [
    s(1, "main one", A), s(4, "other shop", B), s(2, "btw shop", B, { parent: uid(1) }), s(3, "review", A, { parent: uid(1) }),
    s(5, "last shop", B), s(6, "orphan", B, { parent: uid(9) }), s(7, "agy one", B, { id: "agy:abcdef123", backend: "agy" }),
  ];
  const row = (page: Page, n: number) => page.locator(`#projects .s[data-id="${uid(n)}"]`);
  const proj = (page: Page, cwd: string) => page.locator(`.proj[data-cwd="${cwd}"]`);
  const ids = (page: Page, cwd: string) => proj(page, cwd).locator(".s").evaluateAll((els) => els.map((e) => Number((e as HTMLElement).dataset.id!.slice(-1))));

  // Queried inside the page: a locator finds the folders first and acts later, and a redraw in between replaces them.
  const unfold = (page: Page) => page.evaluate(() => document.querySelectorAll<HTMLDetailsElement>(".proj").forEach((e) => (e.open = true)));

  async function open(page: Page, sessions = fake()) {
    const posts: { url: string; body: any }[] = [];
    await page.route(/\/sessions(\?|$)/, async (r) => {
      const real = await r.fetch().then((x) => x.json()).catch(() => null); // null: the test ended meanwhile
      if (real) await r.fulfill({ json: { ...real, sessions } }).catch(() => {});
    });
    await page.route(/\/sessions\/[^/]+\/[a-z]+$/, (r) => { posts.push({ url: new URL(r.request().url()).pathname, body: r.request().postDataJSON() }); return r.fulfill({ json: { ok: true } }); });
    await page.goto("/");
    await expect(row(page, 1)).toBeAttached();
    await unfold(page);
    return posts;
  }
  const menu = async (page: Page, n: number) => { await row(page, n).hover(); await row(page, n).locator(".more").click(); };

  test("a nested session sits under its parent, in the parent's folder, with its own folder named", async ({ page }) => {
    await open(page);
    expect(await ids(page, A)).toEqual([1, 2, 3]);
    await expect(proj(page, A).locator(".kids .s")).toHaveCount(2);
    await expect(proj(page, A).locator(".count")).toHaveText("3");
    await expect(row(page, 2).locator(".sub")).toContainText("shop");
    await expect(row(page, 3).locator(".sub")).not.toContainText("etl");
    await expect(row(page, 1).locator(".nest")).toContainText("2 nested");
    // 6: its parent is not listed
    expect(await ids(page, B)).toEqual([4, 5, 6]);
  });

  test("a family sorts by its best-placed member", async ({ page }) => {
    await open(page, [s(4, "first", B), s(5, "nested", B, { parent: uid(6) }), s(3, "middle", B), s(6, "old parent", B), s(1, "x", A)]);
    expect(await ids(page, B)).toEqual([4, 6, 5, 3]);
  });

  test("a new session in a nested one's worktree keeps the repo folder current", async ({ page }) => {
    const wt = "/tmp/nest/etl-wt";
    await open(page, [s(1, "main one", A), s(2, "in worktree", wt, { groupCwd: A, parent: uid(1) }), s(4, "other", B)]);
    await page.evaluate((cwd) => { (window as any).eval(`state.cwd = ${JSON.stringify(cwd)}; redrawSessions();`); }, wt);
    await expect(proj(page, wt)).toHaveCount(0);
  });

  test("a picked session that moves to another folder is no longer picked", async ({ page }) => {
    await open(page);
    await menu(page, 2);
    await page.keyboard.press("s");
    await expect(proj(page, A).locator(".selbar")).toContainText("1 selected");
    const later = fake().slice(1).map((x) => (x.parent === uid(1) ? { ...x, parent: null } : x)); // 1 was archived elsewhere
    await page.evaluate((list) => { (window as any).eval("(l) => { state.sessions = l; redrawSessions(); }")(list); }, later);
    await expect(proj(page, A).locator(".selbar")).toContainText("0 selected");
  });

  test("on a phone, a tap on the parent's title opens it and does not fold", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await open(page);
    await page.locator("#menuBtn").click();
    await expect.poll(() => page.locator("aside").evaluate((e) => e.getBoundingClientRect().left)).toBe(0); // drawer slid in
    const over = await row(page, 1).evaluate((el) => {
      const t = el.querySelector(".t")!.getBoundingClientRect(), n = el.querySelector(".nest")!.getBoundingClientRect();
      const x = n.left + n.width / 2, hit = (y: number) => !!document.elementFromPoint(x, y)?.closest(".nest");
      return { title: hit(t.top + t.height / 2), low: hit(t.bottom - 5), button: hit(n.top + n.height / 2) };
    });
    expect(over).toEqual({ title: false, low: false, button: true });
  });

  test("folding hides the nested rows, is remembered, and shows a dot for a new reply", async ({ page }) => {
    await open(page);
    await row(page, 1).locator(".nest").click();
    await expect(row(page, 2)).toBeHidden();
    await expect(row(page, 1).locator(".nest")).toHaveAttribute("aria-expanded", "false");
    await expect(row(page, 1).locator(".nest .dot")).toBeHidden();
    await page.evaluate((id) => { (window as any).eval(`unread.add(${JSON.stringify(id)}); redrawSessions();`); }, uid(2));
    await expect(row(page, 1).locator(".nest .dot")).toBeVisible();
    await page.reload();
    await expect(row(page, 1)).toBeAttached();
    await unfold(page);
    await expect(row(page, 2)).toBeHidden();
    await row(page, 1).locator(".nest").click();
    await expect(row(page, 2)).toBeVisible();
  });

  test("Nest under: search and Enter; only possible parents are offered; typing runs no menu shortcut", async ({ page }) => {
    const posts = await open(page);
    let dialogs = 0;
    page.on("dialog", (d) => { dialogs++; void d.dismiss(); });
    await menu(page, 4);
    await expect(page.locator('.menu .mi[data-k="top"]')).toHaveCount(0);
    await page.keyboard.press("n");
    const pick = page.locator(".menu.npick");
    await expect(pick.locator(".mi")).toHaveCount(3); // same folder first
    await expect(pick.locator(".mi").first()).toHaveCSS("display", "grid"); // title above folder, so long titles fit
    await expect(pick.locator(".mi > span")).toHaveText(["last shop", "orphan", "main one"]);
    await page.keyboard.type("dpra zz");
    await expect(pick.locator(".none")).toBeVisible();
    await page.waitForTimeout(200);
    expect(dialogs).toBe(0);
    expect(posts).toEqual([]);
    await pick.locator("input").fill("ETL");
    await expect(pick.locator(".mi")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect.poll(() => posts).toEqual([{ url: `/sessions/${uid(4)}/nest`, body: { parent: uid(1) } }]);
    await expect(page.locator(".menu")).toHaveCount(0);
  });

  test("Move to top level detaches; agy sessions cannot be nested", async ({ page }) => {
    const posts = await open(page);
    await menu(page, 2);
    await page.locator('.menu .mi[data-k="top"]').click();
    await expect.poll(() => posts).toEqual([{ url: `/sessions/${uid(2)}/nest`, body: { parent: null } }]);
    await page.locator('.env-btn[data-env="agy"]').click();
    const agy = page.locator('#projects .s[data-id="agy:abcdef123"]');
    await expect(agy).toBeAttached();
    await unfold(page);
    await agy.hover();
    await agy.locator(".more").click();
    await expect(page.locator('.menu .mi[data-k="delete"]')).toBeVisible();
    await expect(page.locator('.menu .mi[data-k="nest"]')).toHaveCount(0);
  });

  test("Select works in the parent's folder and All covers every row on screen", async ({ page }) => {
    await open(page);
    await row(page, 1).locator(".nest").click(); // folded rows come back while selecting
    await menu(page, 1);
    await page.keyboard.press("s");
    await expect(row(page, 2)).toBeVisible();
    await page.keyboard.press("Escape");
    await row(page, 1).locator(".nest").click();
    await menu(page, 2);
    await page.keyboard.press("s");
    await expect(proj(page, A)).toHaveClass(/selecting/);
    await expect(row(page, 2)).toHaveClass(/picked/);
    await proj(page, A).locator('[data-bulk="all"]').click();
    await expect(proj(page, A).locator(".selbar")).toContainText("3 selected");
    await proj(page, A).locator('[data-bulk="all"]').click();
    await expect(proj(page, A).locator(".selbar")).toContainText("0 selected");
  });

  test("a nested session from another folder does not make its parent's folder the current one", async ({ page }) => {
    await open(page);
    await page.evaluate((cwd) => { (window as any).eval(`state.cwd = ${JSON.stringify(cwd)}; document.querySelectorAll(".proj").forEach((p) => (p.open = false)); redrawSessions();`); }, B);
    await expect(proj(page, B)).toHaveAttribute("open", "");
    await expect(proj(page, A)).not.toHaveAttribute("open", "");
  });
});
