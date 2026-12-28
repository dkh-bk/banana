// Git tools: file history in the Files panel and switching the local branch from the header.
import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const DIR = join(import.meta.dirname, "..", "e2e-sandbox", "git-tools");
const REL = (name: string) => `e2e-sandbox/git-tools/${name}`;
const q = (path: string, cwd = DIR, extra: Record<string, string | number> = {}) => "?" + new URLSearchParams({ cwd, path, ...extra });
const git = (args: string[], date?: string) => execFileSync("git", args, {
  cwd: DIR, encoding: "utf8",
  env: date ? { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : process.env,
});
const init = () => {
  rmSync(DIR, { recursive: true, force: true });
  mkdirSync(DIR, { recursive: true });
  git(["init", "-q", "-b", "main"]);
  for (const [k, v] of [["user.name", "Sam"], ["user.email", "sam@example.com"], ["commit.gpgsign", "false"], ["core.hooksPath", "/dev/null"]]) {
    git(["config", k, v]);
  }
};
const write = (name: string, text: string) => writeFileSync(join(DIR, name), text);
const commit = (msg: string, date: string) => {
  git(["add", "-A"]);
  git(["commit", "-q", "-m", msg], date);
};
const open = async (page: Page, name: string) => {
  await page.goto("/");
  await expect(page.locator("#projBtn")).toContainText(basename(process.cwd()));
  await page.evaluate((p) => (window as any).openFile(p), REL(name));
};
const editor = (page: Page) => page.locator("#fCode textarea");

test.beforeEach(() => init());
test.afterAll(() => rmSync(DIR, { recursive: true, force: true }));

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
