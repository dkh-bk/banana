// HTML files open as a live preview from any device: assets inlined by the server, the page isolated from this app.
import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Its own repo outside the session folder, like a mockup an agent made in another project.
const ROOT = join(homedir(), ".cache", "claude-sdk-app", "e2e-html"), DIR = join(ROOT, "site");
const PAGE = join(DIR, "docs", "mock.html");
const put = (rel: string, text: string) => { mkdirSync(join(DIR, rel, ".."), { recursive: true }); writeFileSync(join(DIR, rel), text); };
const url = (path: string) => "/files/html?" + new URLSearchParams({ cwd: process.cwd(), path });
const b64 = (s: string) => Buffer.from(s).toString("base64");

test.beforeEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(DIR, { recursive: true });
  execFileSync("git", ["init", "-q", DIR]);
  put("public/app.css", '@font-face { font-family: X; src: url("/font.woff2") } body { background: rgb(1, 2, 3) }');
  put("public/font.woff2", "font-bytes");
  put("docs/logo.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="7" height="7"/>');
  put("docs/app.js", 'document.querySelector("#out").textContent = "script ran " + location.search.includes("theme=dark")');
  writeFileSync(join(ROOT, "secret.js"), "TOP-SECRET");
  put("docs/mock.html", `<!doctype html><link rel="stylesheet" href="../public/app.css?v=2"><p id="out"></p><img src="logo.svg">
    <script src="app.js"></script><script data-x src="../../secret.js"></script><script src="missing.js"></script><a href="https://example.com/a.js">x</a>`);
});
test.afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

test("html API: inlines assets of the same project only and isolates the page", async ({ request }) => {
  const r = await request.get(url(PAGE)), body = await r.text();
  expect(r.status()).toBe(200);
  const csp = r.headers()["content-security-policy"];
  expect(csp).toContain("sandbox allow-scripts");
  expect(csp).not.toContain("allow-same-origin");
  const css = Buffer.from(body.match(/data:text\/css;base64,([^"]+)/)![1], "base64").toString();
  expect(css).toContain(`data:font/woff2;base64,${b64("font-bytes")}`); // "/font.woff2" is found in public/
  expect(body).toContain("data:image/svg+xml;base64,");
  expect(body).toContain('src="../../secret.js"');
  expect(body).not.toContain(b64("TOP-SECRET"));
  expect(body).toContain('src="missing.js"');
  expect(body).toContain('href="https://example.com/a.js"');
});

test("html API: refuses other file types and paths outside home", async ({ request }) => {
  expect((await request.get(url(join(DIR, "docs/app.js")))).status()).toBe(400);
  expect((await request.get(url("/usr/share/x.html"))).status()).toBe(500);
});

const start = async (page: Page) => {
  await page.goto("/");
  await expect(page.locator("#projBtn")).not.toBeEmpty();
  await page.waitForFunction(() => (0, eval)("state.home && state.cwd"));
};

test("every way an agent writes the path becomes clickable, files outside the home folder do not", async ({ page }) => {
  await start(page);
  const paths = (src: string) => page.evaluate((s) => {
    const el = document.createElement("div"); el.innerHTML = (window as any).md(s);
    return [...el.querySelectorAll<HTMLElement>("code.path")].map((c) => c.dataset.path);
  }, src);
  const tilde = PAGE.replace(homedir(), "~"), F = "```";
  for (const src of [`${F}\nfile://${PAGE}\n${F}`, `${F}\nfile://${PAGE}?theme=dark\n${F}`, `\`file://${PAGE}\``, `\`${PAGE}\``, `\`${tilde}\``,
    `[mock](file://${PAGE})`, `[mock](${tilde})`, `Open file://${PAGE}.`]) expect(await paths(src), src).toEqual([PAGE]);
  // Any other file in the home folder opens too; outside it the server refuses, so no link
  expect(await paths(`\`${join(DIR, "docs/app.js")}\``)).toEqual([join(DIR, "docs/app.js")]);
  for (const src of ["`/etc/x.html`", "`/etc/x.js`", `${F}\nfile:///etc/x.html\n${F}`]) expect(await paths(src), src).toEqual([]);
});

test("the preview runs the page without access to the app, and switches to source", async ({ page }) => {
  await start(page);
  await page.evaluate((p) => (window as any).openFile(p), PAGE);
  const frame = page.frameLocator("#fCode iframe");
  await expect(frame.locator("#out")).toHaveText("script ran false");
  await expect(frame.locator("body")).toHaveCSS("background-color", "rgb(1, 2, 3)");
  expect(await frame.locator("img").evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(7);
  expect(await frame.locator("body").evaluate(() => { try { return String(parent.document.title); } catch { return "blocked"; } })).toBe("blocked");
  expect(await frame.locator("body").evaluate((_, u) => fetch(u).then((r) => String(r.status), () => "blocked"), "http://localhost:3199/sessions")).toBe("blocked");
  const href = await page.locator("#fCrumb a").getAttribute("href");
  const tab = await page.context().newPage();
  await tab.goto(href + "&theme=dark");
  await expect(tab.locator("#out")).toHaveText("script ran true");
  expect(await tab.evaluate(() => origin)).toBe("null");
  await page.locator('#fMode [data-v="source"]').click();
  await expect(page.locator("#fCode textarea")).toHaveValue(/doctype html/);
});

test("an HTML fragment (a template) opens as source", async ({ page }) => {
  put("docs/part.html", "<div data-bind='text: x'></div>");
  await start(page);
  await page.evaluate((p) => (window as any).openFile(p), join(DIR, "docs/part.html"));
  await expect(page.locator("#fCode textarea")).toHaveValue(/data-bind/);
  await expect(page.locator("#fMode")).toHaveCount(0);
});
