// Git tools: file history in the Files panel and switching the local branch from the header.
import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const DIR = join(import.meta.dirname, "..", "e2e-sandbox", "git-tools");
const DIR2 = join(import.meta.dirname, "..", "e2e-sandbox", "git-tools-2");
const WT = join(import.meta.dirname, "..", "e2e-sandbox", "git-tools-wt");
const REL = (name: string) => `e2e-sandbox/git-tools/${name}`;
const ORIGIN = { origin: "http://localhost:3199" };
const q = (path: string, cwd = DIR, extra: Record<string, string | number> = {}) => "?" + new URLSearchParams({ cwd, path, ...extra });
const gitIn = (dir: string, args: string[], date?: string) => execFileSync("git", args, {
  cwd: dir, encoding: "utf8",
  env: date ? { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : process.env,
});
const git = (args: string[], date?: string) => gitIn(DIR, args, date);
const initRepo = (dir: string) => {
  mkdirSync(dir, { recursive: true });
  gitIn(dir, ["init", "-q", "-b", "main"]);
  for (const [k, v] of [["user.name", "Sam"], ["user.email", "sam@example.com"], ["commit.gpgsign", "false"], ["core.hooksPath", "/dev/null"]]) {
    gitIn(dir, ["config", k, v]);
  }
};
const init = () => {
  for (const dir of [DIR, DIR2, WT]) rmSync(dir, { recursive: true, force: true });
  initRepo(DIR);
};
const writeIn = (dir: string, name: string, text: string) => writeFileSync(join(dir, name), text);
const write = (name: string, text: string) => writeIn(DIR, name, text);
const commitIn = (dir: string, msg: string, date: string) => {
  gitIn(dir, ["add", "-A"]);
  gitIn(dir, ["commit", "-q", "-m", msg], date);
};
const commit = (msg: string, date: string) => commitIn(DIR, msg, date);
const open = async (page: Page, name: string) => {
  await page.goto("/");
  await expect(page.locator("#projBtn")).toContainText(basename(process.cwd()));
  await page.evaluate((p) => (window as any).openFile(p), REL(name));
};
const editor = (page: Page) => page.locator("#fCode textarea");
const booted = async (page: Page) => {
  await expect(page.locator("#projBtn")).toContainText(basename(process.cwd()));
  await page.waitForFunction(() => (0, eval)("urlReady") === true);
};

test.beforeEach(() => init());
test.afterAll(() => { for (const dir of [DIR, DIR2, WT]) rmSync(dir, { recursive: true, force: true }); });

test("history API: commits newest first with exact counts, across a rename", async ({ request }) => {
  write("café.txt", "one\ntwo\n");
  commit("c1 add cafe", "2026-01-01T00:00:00Z");
  write("café.txt", "one\ntwo\nthree\n");
  commit("c2 add a line", "2026-01-02T00:00:00Z");
  git(["mv", "café.txt", "notes.txt"]);
  commit("c3 rename", "2026-01-03T00:00:00Z");
  const res = await request.get("/git/log" + q("notes.txt"));
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(body).toEqual({
    more: false,
    commits: [
      { sha: expect.stringMatching(/^[0-9a-f]{40,64}$/), author: "Sam", at: 1767398400, subject: "c3 rename", add: 0, del: 0, path: "notes.txt" },
      { sha: expect.stringMatching(/^[0-9a-f]{40,64}$/), author: "Sam", at: 1767312000, subject: "c2 add a line", add: 1, del: 0, path: "café.txt" },
      { sha: expect.stringMatching(/^[0-9a-f]{40,64}$/), author: "Sam", at: 1767225600, subject: "c1 add cafe", add: 2, del: 0, path: "café.txt" },
    ],
  });
  const oldest = body.commits[2];
  const d = await request.get("/git/diff" + q("notes.txt", DIR, { sha: oldest.sha, at: oldest.path }));
  expect(d.status()).toBe(200);
  expect(await d.json()).toEqual({ patch: "@@ -0,0 +1,2 @@\n+one\n+two\n", truncated: false });
});

test("history API: pages of 50", async ({ request }) => {
  for (let i = 1; i <= 53; i++) {
    write("f.txt", `line ${i}\n`);
    commit(`c${i}`, new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString());
  }
  const first = await (await request.get("/git/log" + q("f.txt"))).json();
  expect(first.commits.length).toBe(50);
  expect(first.more).toBe(true);
  expect(first.commits[0].subject).toBe("c53");
  expect(first.commits[49].subject).toBe("c4");
  const second = await (await request.get("/git/log" + q("f.txt", DIR, { skip: 50 }))).json();
  expect(second.commits.map((c: any) => c.subject)).toEqual(["c3", "c2", "c1"]);
  expect(second.more).toBe(false);
});

test("history API: bad input and files outside git", async ({ request }) => {
  write("f.txt", "one\n");
  commit("c1", "2026-01-01T00:00:00Z");
  const diff = await request.get("/git/diff" + q("f.txt", DIR, { sha: "--output=x", at: "f.txt" }));
  expect(diff.status()).toBe(400);
  expect(existsSync(join(DIR, "x"))).toBe(false);
  expect((await request.get("/git/log" + q("f.txt", DIR, { skip: -1 }))).status()).toBe(400);
  const outside = await request.get("/git/log" + q("/etc/hostname"));
  expect(outside.status()).toBe(500);
  expect((await outside.json()).error).toContain("home directory");
  write("new.txt", "not committed\n");
  const res = await request.get("/git/log" + q("new.txt"));
  expect(await res.json()).toEqual({ commits: [], more: false });
});

test("History button: list, diff, back, unsaved text kept", async ({ page }) => {
  write("a.js", "const a = 1;\n");
  commit("first version", "2026-01-01T00:00:00Z");
  write("a.js", "const a = 1;\nconst b = 2;\n");
  commit("second version", "2026-01-02T00:00:00Z");
  await open(page, "a.js");
  await expect(editor(page)).toHaveValue("const a = 1;\nconst b = 2;\n");
  await editor(page).fill("typed text\n");
  await page.locator("#fHist").click();
  await expect(page.locator("#fCode .fhist .hs")).toHaveText(["second version", "first version"]);
  await expect(page.locator("#fHist")).toHaveAttribute("aria-pressed", "true");
  await page.locator("#fCode .hrow").first().click();
  await expect(page.locator("#fCode .hdiff .a")).toHaveText(["+const b = 2;"]);
  await page.locator("#fHist").click();
  await expect(editor(page)).toHaveValue("typed text\n");
  await expect(page.locator("#fSave")).toBeVisible();
  await expect(page.locator("#fHist")).toHaveAttribute("aria-pressed", "false");
});

test("history shows markup in a commit message as text", async ({ page }) => {
  write("m.txt", "hi\n");
  commit("<img src=x onerror=window.__x=1>", "2026-01-01T00:00:00Z");
  await open(page, "m.txt");
  await page.locator("#fHist").click();
  await expect(page.locator("#fCode .hs")).toHaveText(["<img src=x onerror=window.__x=1>"]);
  await expect(page.locator("#fCode img")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__x)).toBeUndefined();
});

test("branches API: order, current, worktree", async ({ request }) => {
  write("base.txt", "base\n");
  commit("main commit", "2026-01-01T00:00:00Z");
  git(["checkout", "-q", "-b", "feat/old"]); write("base.txt", "old\n"); commit("old", "2026-01-02T00:00:00Z");
  git(["checkout", "-q", "main"]);
  git(["checkout", "-q", "-b", "feat/new"]); write("base.txt", "new\n"); commit("new", "2026-01-03T00:00:00Z");
  git(["checkout", "-q", "main"]);
  git(["checkout", "-q", "-b", "fix/wt"]); write("base.txt", "wt\n"); commit("wt", "2026-01-04T00:00:00Z");
  git(["checkout", "-q", "main"]);
  git(["worktree", "add", "-q", WT, "fix/wt"]);
  const res = await request.get("/git/branches?" + new URLSearchParams({ cwd: DIR }));
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({
    current: "main",
    blocked: null,
    branches: [
      { name: "fix/wt", at: 1767484800, worktree: true },
      { name: "feat/new", at: 1767398400, worktree: false },
      { name: "feat/old", at: 1767312000, worktree: false },
      { name: "main", at: 1767225600, worktree: false },
    ],
  });
});

test("switch API: switches, and refuses unknown, foreign origin, conflict and Banana's own folder", async ({ request }) => {
  write("conflict.txt", "main version\n");
  commit("main", "2026-01-01T00:00:00Z");
  git(["checkout", "-q", "-b", "other"]);
  write("conflict.txt", "other version\n");
  commit("other", "2026-01-02T00:00:00Z");
  git(["checkout", "-q", "main"]);
  const sw = (branch: string, headers: Record<string, string> = ORIGIN, cwd = DIR) => request.post("/git/switch", { data: { cwd, branch }, headers });
  expect((await sw("other", {})).status()).toBe(403);
  expect((await sw("nope")).status()).toBe(400);
  expect((await sw("--detach")).status()).toBe(400);
  const ok = await sw("other");
  expect(ok.status()).toBe(200);
  expect(await ok.json()).toEqual({ branch: "other" });
  expect(git(["branch", "--show-current"]).trim()).toBe("other");
  expect((await sw("main")).status()).toBe(200);
  write("conflict.txt", "local edit\n");
  const bad = await sw("other");
  expect(bad.status()).toBe(409);
  expect((await bad.json()).error).toContain("conflict.txt");
  expect(git(["branch", "--show-current"]).trim()).toBe("main");
  expect(readFileSync(join(DIR, "conflict.txt"), "utf8")).toBe("local edit\n");
  const own = await request.get("/git/branches?" + new URLSearchParams({ cwd: process.cwd() }));
  expect(own.status()).toBe(200);
  const ownBody = await own.json();
  expect(ownBody.blocked).toBe("self");
  const ownBranch = ownBody.current;
  const ownSwitch = await sw(ownBranch, ORIGIN, process.cwd());
  expect(ownSwitch.status()).toBe(409);
  expect((await ownSwitch.json()).error).toContain("runs from this folder");
  expect(gitIn(process.cwd(), ["branch", "--show-current"]).trim()).toBe(ownBranch);
});

test("switch keeps uncommitted changes that do not conflict", async ({ request }) => {
  write("clean.txt", "base\n");
  commit("main", "2026-01-01T00:00:00Z");
  git(["checkout", "-q", "-b", "next"]);
  write("other.txt", "next\n");
  commit("next", "2026-01-02T00:00:00Z");
  git(["checkout", "-q", "main"]);
  write("clean.txt", "edited\n");
  const res = await request.post("/git/switch", { data: { cwd: DIR, branch: "next" }, headers: ORIGIN });
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ branch: "next" });
  expect(git(["branch", "--show-current"]).trim()).toBe("next");
  expect(readFileSync(join(DIR, "clean.txt"), "utf8")).toBe("edited\n");
});

test("busy folder cannot switch", async ({ request }) => {
  for (const dir of [DIR, DIR2]) {
    rmSync(dir, { recursive: true, force: true });
    initRepo(dir);
    writeIn(dir, "a.txt", "base\n");
    commitIn(dir, "base", "2026-01-01T00:00:00Z");
    gitIn(dir, ["checkout", "-q", "-b", "other"]);
    writeIn(dir, "a.txt", "other\n");
    commitIn(dir, "other", "2026-01-02T00:00:00Z");
    gitIn(dir, ["checkout", "-q", "main"]);
  }
  const start = await request.post("/prompt", { data: { backend: "agy", isNew: true, text: "slow", cwd: DIR, mode: "default" } });
  expect(start.status()).toBe(202);
  const { sessionId } = await start.json();
  expect(sessionId).toMatch(/^agy:/);
  const branches = async (cwd: string) => (await request.get("/git/branches?" + new URLSearchParams({ cwd }))).json();
  expect((await branches(DIR)).blocked).toBe("busy");
  const res = await request.post("/git/switch", { data: { cwd: DIR, branch: "other" }, headers: ORIGIN });
  expect(res.status()).toBe(409);
  expect((await res.json()).error).toContain("working in this folder");
  expect(git(["branch", "--show-current"]).trim()).toBe("main");
  expect((await branches(DIR2)).blocked).toBe(null);
  const sib = await request.post("/git/switch", { data: { cwd: DIR2, branch: "other" }, headers: ORIGIN });
  expect(sib.status()).toBe(200);
  await expect.poll(async () => (await branches(DIR)).blocked, { timeout: 20_000, intervals: [200, 500, 1000] }).toBe(null);
});

test("branch menu: filter, switch, pill and open file follow", async ({ page }) => {
  write("app.txt", "main text\n");
  commit("main", "2026-01-01T00:00:00Z");
  git(["checkout", "-q", "-b", "feat/change"]); write("app.txt", "feature text\n"); commit("feat", "2026-01-02T00:00:00Z");
  git(["checkout", "-q", "-b", "fix/conflict"]); write("app.txt", "conflict text\n"); commit("fix", "2026-01-03T00:00:00Z");
  git(["checkout", "-q", "main"]);
  await page.goto("/");
  await booted(page);
  await page.evaluate((c) => { (0, eval)("state").cwd = c; (0, eval)("render")(); }, DIR);
  await expect(page.locator("#hBranch")).toHaveText("⎇ main");
  await page.evaluate(() => (window as any).openFile("app.txt"));
  await expect(editor(page)).toHaveValue("main text\n");
  await page.locator("#hBranch").click();
  const menu = page.locator(".bmenu");
  await expect(menu).toBeVisible();
  await expect(menu.locator(".brow .nm")).toHaveText(["fix/conflict", "feat/change", "main"]);
  await menu.locator("input").fill("change");
  await expect(menu.locator(".brow .nm")).toHaveText(["feat/change"]);
  await menu.locator(".brow").click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator("#hBranch")).toHaveText("⎇ feat/change");
  await expect(editor(page)).toHaveValue("feature text\n");
  expect(git(["branch", "--show-current"]).trim()).toBe("feat/change");
  // unsaved text stays across a switch
  await editor(page).fill("my draft\n");
  await page.locator("#hBranch").click();
  await expect(menu).toBeVisible();
  await menu.locator("input").fill("main");
  await menu.locator(".brow").click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator("#hBranch")).toHaveText("⎇ main");
  await expect(editor(page)).toHaveValue("my draft\n");
  await expect(page.locator("#fSave")).toBeVisible();
  expect(git(["branch", "--show-current"]).trim()).toBe("main");
  // conflict: a local change on disk that the switch would overwrite
  await page.locator("#fDiscard").click();
  await expect(editor(page)).toHaveValue("main text\n");
  write("app.txt", "local edit\n");
  await page.locator("#hBranch").click();
  await expect(menu).toBeVisible();
  await menu.locator("input").fill("change");
  await menu.locator(".brow").click();
  await expect(menu).toBeVisible();
  await expect(menu.locator(".bnote.err")).toContainText("app.txt");
  await expect(page.locator("#hBranch")).toHaveText("⎇ main");
  expect(git(["branch", "--show-current"]).trim()).toBe("main");
});

test("the pill shows the real branch, also after the branch changed outside the app", async ({ page }) => {
  write("app.txt", "main\n");
  commit("main", "2026-01-01T00:00:00Z");
  git(["checkout", "-q", "-b", "other"]);
  write("app.txt", "other\n");
  commit("other", "2026-01-02T00:00:00Z");
  git(["checkout", "-q", "main"]);
  await page.goto("/");
  await booted(page);
  const setCwd = (c: string) => page.evaluate((p) => { (0, eval)("state").cwd = p; (0, eval)("render")(); }, c);
  await setCwd(DIR);
  await expect(page.locator("#hBranch")).toHaveText("⎇ main");
  git(["checkout", "-q", "other"]); // outside the app
  await setCwd(process.cwd());
  await setCwd(DIR);
  await expect(page.locator("#hBranch")).toHaveText("⎇ other");
});

test("branch menu by keyboard, and a long branch name does not push the header out", async ({ page }) => {
  const long = "feat/" + "a-very-long-branch-name-".repeat(8) + "end";
  write("app.txt", "x\n");
  commit("main", "2026-01-01T00:00:00Z");
  git(["branch", long]);
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.goto("/");
  await booted(page);
  await page.evaluate((c) => { (0, eval)("state").cwd = c; (0, eval)("render")(); }, DIR);
  const pill = page.locator("#hBranch"), menu = page.locator(".bmenu");
  await expect(pill).toHaveText("⎇ main");
  expect(await pill.evaluate((b) => b.scrollWidth - b.clientWidth)).toBe(0); // a short name is not cut
  await pill.click();
  await expect(menu.locator(".brow")).toHaveCount(2);
  await pill.click();
  await expect(menu).toHaveCount(0);
  await pill.click();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(pill).toBeFocused();
  await pill.click();
  await expect(menu.locator(".brow")).toHaveCount(2);
  await page.keyboard.type("very-long");
  await page.keyboard.press("Enter");
  await expect(pill).toHaveText("⎇ " + long);
  expect(await page.locator("header").evaluate((h) => h.scrollWidth - h.clientWidth)).toBe(0);
  await expect(page.locator("#scBtn")).toBeInViewport({ ratio: 1 });
});

test("history view: Load more adds the older commits, and a diff has no empty last line", async ({ page }) => {
  for (let i = 1; i <= 52; i++) { write("f.txt", `line ${i}\n`); commit(`c${i}`, new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString()); }
  await open(page, "f.txt");
  await page.locator("#fHist").click();
  const rows = page.locator("#fCode .hs");
  await expect(rows).toHaveCount(50);
  await page.locator("#fCode .hmore button").click();
  await expect(rows).toHaveCount(52);
  await expect(rows.last()).toHaveText("c1");
  await expect(page.locator("#fCode .hmore")).toHaveCount(0);
  await page.locator("#fCode .hrow").first().click();
  await expect(page.locator("#fCode .hdiff > div")).toHaveText([/^@@ -1 \+1 @@/, "-line 51", "+line 52"]);
});
