import { test, expect } from "@playwright/test";
import { existsSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, sep } from "node:path";

const FAVORITES_FILE = join(tmpdir(), "csw-favorites-e2e.json");
const REPO_DIR = realpathSync(join(import.meta.dirname, ".."));

test.describe("Favorite folders", () => {
  test.beforeAll(() => {
    rmSync(FAVORITES_FILE, { force: true });
  });

  test.afterAll(() => {
    rmSync(FAVORITES_FILE, { force: true });
  });

  test("POST /favorites toggles favorites in GET /sessions and rejects invalid cwd", async ({ request }) => {
    const init = await request.get("/sessions");
    expect(init.status()).toBe(200);
    expect((await init.json()).favorites).toEqual([]);

    const add = await request.post("/favorites", { data: { cwd: REPO_DIR, on: true } });
    expect(add.status()).toBe(200);
    expect(await add.json()).toEqual({ favorites: [REPO_DIR] });

    // Adding the same folder again does not duplicate it.
    const dup = await request.post("/favorites", { data: { cwd: REPO_DIR, on: true } });
    expect(dup.status()).toBe(200);
    expect(await dup.json()).toEqual({ favorites: [REPO_DIR] });

    const afterAdd = await request.get("/sessions");
    expect(afterAdd.status()).toBe(200);
    expect((await afterAdd.json()).favorites).toEqual([REPO_DIR]);

    const remove = await request.post("/favorites", { data: { cwd: REPO_DIR, on: false } });
    expect(remove.status()).toBe(200);
    expect(await remove.json()).toEqual({ favorites: [] });

    const afterRemove = await request.get("/sessions");
    expect(afterRemove.status()).toBe(200);
    expect((await afterRemove.json()).favorites).toEqual([]);

    const outside = await request.post("/favorites", { data: { cwd: "/etc", on: true } });
    expect(outside.status()).toBe(400);

    const missing = await request.post("/favorites", { data: { cwd: join(REPO_DIR, "does-not-exist-fav"), on: true } });
    expect(missing.status()).toBe(400);

    const badBody = await request.post("/favorites", { data: { cwd: REPO_DIR, on: "yes" } });
    expect(badBody.status()).toBe(400);
  });

  test("sidebar star toggles favorite order and welcome screen", async ({ page }) => {
    rmSync(FAVORITES_FILE, { force: true });
    await page.goto("/");
    await expect(page.locator("#wrap .empty")).toBeVisible();
    await expect(page.locator("#projects .proj").first()).toBeVisible();
    await expect(page.locator(".empty .empty-prompt")).toHaveCount(0);

    const projs = page.locator("#projects .proj");
    const cwds = await projs.evaluateAll((els) => els.map((e) => e.getAttribute("data-cwd") || ""));
    const home = homedir();
    const valid = cwds.filter((c) => (c === home || c.startsWith(home + sep)) && existsSync(c));
    // Prefer a non-first valid folder inside $HOME so starring also verifies reordering to top.
    const cwd = valid.length > 1 ? valid[valid.length - 1] : (valid[0] || REPO_DIR);
    const target = page.locator(`#projects .proj[data-cwd="${cwd}"]`);
    const count = cwds.length;

    await target.locator("summary").hover();
    await target.locator("button.fav").click();

    const firstProj = page.locator("#projects .proj").first();
    await expect(firstProj).toHaveAttribute("data-cwd", cwd!);
    await expect(firstProj).toHaveClass(/\bfaved\b/);
    if (count > 1) await expect(firstProj).toHaveClass(/\bfav-last\b/);

    await expect(page.locator(".empty .empty-label")).toHaveText("Favorite projects");
    const favCard = page.locator(`.empty .empty-proj[data-cwd="${cwd}"]`);
    await expect(favCard).toBeVisible();
    await expect(favCard.locator(".ic.star")).toHaveCount(1);

    // Unstar -> returns to Recent projects (when sessions exist) and removes .faved.
    await firstProj.locator("button.fav").click();
    const unstarred = page.locator(`#projects .proj[data-cwd="${cwd}"]`);
    await expect(unstarred).not.toHaveClass(/\bfaved\b/);
    await expect(page.locator(".empty .empty-label")).toHaveText("Recent projects");
    await expect(page.locator(".empty .empty-hint")).toContainText("Star a folder in the sidebar to pin it here.");
  });
});
