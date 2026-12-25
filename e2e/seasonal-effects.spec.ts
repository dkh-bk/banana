import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PLUGINS_FILE = join(tmpdir(), "csw-plugins-e2e.json");
const MEDIA_DIR = join(process.cwd(), "plugins", "seasonal-effects");

function wavBytes(): Buffer {
  const sampleRate = 8000;
  const samples = 800;
  const dataSize = samples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

async function openEffects(page: Page, request: APIRequestContext) {
  const enable = await request.put("/api/plugins/seasonal-effects", { data: { enabled: true } });
  expect(enable.status()).toBe(200);
  await page.goto("/");
  await page.locator('#pluginBtns button[title="Seasonal effects"]').click();
  await expect(page.locator("#pluginView")).toBeVisible();
}

test.describe("Seasonal effects plugin", () => {
  test.beforeAll(() => {
    rmSync(PLUGINS_FILE, { force: true });
  });

  test.afterAll(() => {
    rmSync(PLUGINS_FILE, { force: true });
  });

  test("seg buttons list registered effects and Off removes the snow layer", async ({ page, request }) => {
    await openEffects(page, request);
    const seg = page.locator("#pluginView .seg");
    await expect(seg.getByRole("button")).toHaveText(["Off", "Snowfall", "Tết"]);
    const off = seg.getByRole("button", { name: "Off" });
    const snow = seg.getByRole("button", { name: "Snowfall" });
    await expect(off).toHaveAttribute("aria-pressed", "true");
    await expect(snow).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator(".snow-effect")).toHaveCount(0);

    await snow.click();
    await expect(snow).toHaveAttribute("aria-pressed", "true");
    await expect(off).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator(".snow-effect")).toBeVisible();
    await expect(page.locator(".snow-effect .flake")).toHaveCount(30);

    await off.click();
    await expect(off).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".snow-effect")).toHaveCount(0);

    await page.reload();
    await expect(page.locator(".snow-effect")).toHaveCount(0);
    await page.locator('#pluginBtns button[title="Seasonal effects"]').click();
    await expect(page.locator("#pluginView .seg").getByRole("button", { name: "Off" })).toHaveAttribute("aria-pressed", "true");
  });

  test("Tet is registered and swapping effects tears down the previous layer", async ({ page, request }) => {
    await openEffects(page, request);
    const seg = page.locator("#pluginView .seg");
    const tet = seg.getByRole("button", { name: "Tết" });
    const snow = seg.getByRole("button", { name: "Snowfall" });
    const off = seg.getByRole("button", { name: "Off" });

    await tet.click();
    await expect(page.locator(".tet-effect")).toBeVisible();
    await expect(page.locator(".tet-effect .petal")).toHaveCount(18);

    await snow.click();
    await expect(page.locator(".tet-effect")).toHaveCount(0);
    await expect(page.locator(".snow-effect")).toBeVisible();

    await off.click();
    await expect(page.locator(".snow-effect")).toHaveCount(0);
  });

  test("serves listed mp3 media files and returns 404 for unlisted or missing files", async ({ request }) => {
    const missing = await request.get("/plugins/seasonal-effects/tet.mp3");
    expect(missing.status()).toBe(404);

    const unlisted = await request.get("/plugins/seasonal-effects/other.mp3");
    expect(unlisted.status()).toBe(404);

    const mediaPath = join(MEDIA_DIR, "tet.mp3");
    writeFileSync(mediaPath, Buffer.from("ID3 tiny mp3 payload"));
    try {
      const res = await request.get("/plugins/seasonal-effects/tet.mp3");
      expect(res.status()).toBe(200);
      expect(res.headers()["content-type"]).toBe("audio/mpeg");
    } finally {
      rmSync(mediaPath, { force: true });
    }
  });

  test("music is off by default, disabled with Off, and its choice survives reload", async ({ page, request }) => {
    await openEffects(page, request);
    const music = page.locator("#pluginView input[type=checkbox]");
    await expect(music).not.toBeChecked();
    await expect(music).toBeDisabled();
    await expect(page.locator("#pluginView .se-track")).toHaveCount(0);

    await page.locator("#pluginView .seg").getByRole("button", { name: "Snowfall" }).click();
    await expect(music).toBeEnabled();
    await expect(music).not.toBeChecked();
    await music.check();
    const pill = page.locator("#pluginView .se-track");
    await expect(pill).toHaveAttribute("data-source", "builtin");
    await expect(pill).toContainText("Jingle Bells · built-in");

    await page.reload();
    await expect(page.locator(".snow-effect")).toBeVisible();
    await page.locator('#pluginBtns button[title="Seasonal effects"]').click();
    await expect(page.locator("#pluginView .seg").getByRole("button", { name: "Snowfall" })).toHaveAttribute("aria-pressed", "true");
    const music2 = page.locator("#pluginView input[type=checkbox]");
    await expect(music2).toBeChecked();
    await expect(music2).toBeEnabled();
    await expect(page.locator("#pluginView .se-track")).toHaveAttribute("data-source", "builtin");

    await music2.uncheck();
    await expect(page.locator("#pluginView .se-track")).toHaveCount(0);
  });

  test("music uses your own mp3 when present and Off removes the pill", async ({ page, request }) => {
    const mediaPath = join(MEDIA_DIR, "tet.mp3");
    writeFileSync(mediaPath, wavBytes());
    try {
      await openEffects(page, request);
      const seg = page.locator("#pluginView .seg");
      await seg.getByRole("button", { name: "Tết" }).click();
      const music = page.locator("#pluginView input[type=checkbox]");
      await music.check();
      const pill = page.locator("#pluginView .se-track");
      await expect(pill).toHaveAttribute("data-source", "file");
      await expect(pill).toContainText("tet.mp3 · your file");

      await seg.getByRole("button", { name: "Snowfall" }).click();
      await expect(pill).toHaveAttribute("data-source", "builtin");
      await expect(pill).toContainText("Jingle Bells · built-in");

      await seg.getByRole("button", { name: "Off" }).click();
      await expect(page.locator("#pluginView .se-track")).toHaveCount(0);
      await expect(music).toBeDisabled();
    } finally {
      rmSync(mediaPath, { force: true });
    }
  });

  test("system theme uses the colours of the theme the system is in", async ({ page, request }) => {
    await request.put("/api/plugins/seasonal-effects", { data: { enabled: true } });
    const colours = async (os: "light" | "dark", theme: string | null, effect: string, item: string) => {
      await page.emulateMedia({ colorScheme: os });
      await page.goto("/");
      await page.evaluate(([t, e]) => {
        localStorage.setItem("seasonalEffect", e!);
        t ? localStorage.setItem("theme", t) : localStorage.removeItem("theme");
      }, [theme, effect]);
      await page.reload();
      await expect(page.locator(item).nth(1)).toBeAttached();
      return page.locator(item).evaluateAll((els) => els.slice(0, 2).map((el) => getComputedStyle(el).backgroundColor));
    };
    for (const [effect, item] of [["snow", ".flake"], ["tet", ".petal"]]) {
      const light = await colours("light", "light", effect, item);
      expect(await colours("light", null, effect, item)).toEqual(light);
      const dark = await colours("dark", "dark", effect, item);
      expect(await colours("dark", null, effect, item)).toEqual(dark);
      expect(dark).not.toEqual(light);
    }
  });
});
