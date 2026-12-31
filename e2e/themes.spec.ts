import { test, expect, type Page } from "@playwright/test";

// Three themes (Settings > Appearance) share one layout; only tokens change. No agent calls here.
async function boot(page: Page) {
  await page.goto("/");
  await page.waitForFunction("typeof setLook === 'function' && typeof syncing === 'boolean' && !syncing && !!document.getElementById('modelBtn').dataset.short");
}
const token = (page: Page, name: string) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);

test("Warm is the default; a picked theme changes font, colours and browser bar, and survives a reload", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await boot(page);
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain("Be Vietnam Pro");
  await page.locator("#gearBtn").click();
  await expect(page.locator('#lookCards [data-look="warm"]')).toHaveAttribute("aria-checked", "true");
  await page.locator('#lookCards [data-look="compact"]').click();
  await expect(page.locator('#lookCards [data-look="compact"]')).toHaveAttribute("aria-checked", "true");
  await page.reload();
  await page.waitForFunction("typeof setLook === 'function'");
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain("Geist");
  expect(await token(page, "--bg")).toBe("rgb(251, 252, 253)");
  await expect(page.locator('meta[name="theme-color"]').first()).toHaveAttribute("content", "rgb(251, 252, 253)");
  await page.evaluate(() => (window as any).setTheme("dark"));
  expect(await token(page, "--bg")).toBe("rgb(27, 30, 36)");
});

test("an accent picked by hand wins over the theme's own accent", async ({ page }) => {
  await boot(page);
  const send = () => page.locator("#send").evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.evaluate(() => { (window as any).setTheme("light"); (window as any).setLook("compact"); });
  await expect.poll(send).toBe("rgb(37, 99, 235)");
  await page.evaluate(() => (window as any).setAccent("orange"));
  await expect.poll(send).toBe("rgb(185, 84, 51)");
  await page.evaluate(() => (window as any).setAccent("theme"));
  await expect.poll(send).toBe("rgb(37, 99, 235)");
});

for (const look of ["warm", "clean", "compact"]) {
  test(`${look}: composer controls never overlap, and phone targets are at least 44px`, async ({ page }) => {
    await page.addInitScript((l) => localStorage.setItem("look", l), look);
    await boot(page);
    for (const width of [320, 360, 390, 430, 768, 1024, 1366, 1920, 2560]) {
      await page.setViewportSize({ width, height: 844 });
      for (const label of ["Auto", "Bypass permissions"]) {
        const problems = await page.evaluate(([label, phone]) => {
          const mode = document.getElementById("mode") as HTMLSelectElement;
          mode.selectedIndex = [...mode.options].findIndex((o) => o.text === label);
          const out: string[] = [];
          if (document.documentElement.scrollWidth > innerWidth) out.push("page scrolls sideways");
          for (const sel of [".bar", "main > header"]) {
            const els = [...document.querySelectorAll<HTMLElement>(`${sel} button, ${sel} select`)].filter((e) => e.checkVisibility() && e.offsetWidth);
            const box = els.map((e) => ({ id: e.id || e.title, r: e.getBoundingClientRect() }));
            box.forEach((a, i) => {
              if (phone && a.id !== "hBranch" && (a.r.width < 43.5 || a.r.height < 43.5)) out.push(`${a.id} is ${a.r.width}x${a.r.height}`);
              for (const b of box.slice(0, i))
                if (Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 1 && Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 1) out.push(`${a.id} overlaps ${b.id}`);
            });
          }
          return out;
        }, [label, width <= 760] as const);
        expect(problems, `${width}px, ${label}`).toEqual([]);
      }
    }
  });
}

test("the mode arrow has room next to its label on every width", async ({ page }) => {
  await boot(page);
  for (const width of [390, 900, 1366]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.locator("#mode").evaluate((el) => parseFloat(getComputedStyle(el).paddingRight))).toBeGreaterThanOrEqual(22);
  }
});

test("on a big screen the header buttons end at the chat column's edge", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await boot(page);
  const [btn, box] = [(await page.locator("#scBtn").boundingBox())!, (await page.locator("#box").boundingBox())!];
  expect(Math.abs(btn.x + btn.width - (box.x + box.width))).toBeLessThanOrEqual(2);
  expect((await page.locator("aside").boundingBox())!.width).toBe(340);
});

test("the floating monkey stays off the composer when a side panel narrows the chat", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await page.locator("#filesBtn").click();
  await expect(page.locator("#files")).toBeVisible();
  const [monkey, box] = [(await page.locator(".qc-dock").boundingBox())!, (await page.locator("#box").boundingBox())!];
  expect(monkey.y + monkey.height).toBeLessThanOrEqual(box.y);
});

test("Settings fits a phone, with long passkey names and devices in the Security section", async ({ page }) => {
  const json = (body: unknown) => ({ contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/auth/status", (r) => r.fulfill(json({ local: false, authed: true, hasPasskey: true, hasTotp: false, rpReady: true })));
  await page.route("**/auth/passkeys", (r) => r.fulfill(json([{ id: "a", name: "Chrome on a phone with a really long device name 2026", createdAt: 1766900000000 }])));
  await page.route("**/auth/sessions", (r) => r.fulfill(json([
    { id: "b", ua: "Mozilla/5.0 (iPhone) Safari", ip: "2001:0db8:85a3:0000:0000:8a2e:0370:7334", lastSeen: Date.now(), current: true },
    { id: "c", ua: "Mozilla/5.0 (Linux; Android 16) Chrome", ip: "2001:0db8:85a3:0000:0000:8a2e:0370:7335", lastSeen: Date.now() },
  ])));
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await boot(page);
    // Safari before field-sizing makes a select as wide as its longest option.
    await page.addStyleTag({ content: "select { field-sizing: fixed !important; }" });
    await page.evaluate(() => (window as any).openSettings());
    await expect(page.locator("#authSessionsList .auth-item")).toHaveCount(2);
    await expect(page.locator("#authPasskeysList .auth-item")).toHaveCount(1);
    const outside = await page.locator("#setDlg .set").evaluate((set) => {
      const right = set.getBoundingClientRect().right - parseFloat(getComputedStyle(set).paddingRight) + 1;
      return [...set.querySelectorAll<HTMLElement>("*")].filter((e) => e.checkVisibility() && e.getBoundingClientRect().right > right).map((e) => e.id || e.className || e.tagName);
    });
    expect(outside, `${width}px`).toEqual([]);
    await expect(page.locator('#setDlg .dlg-head')).toBeFocused(); // no focus ring on a theme card
  }
});

test("phone: a long model name and a long queued prompt stay inside the composer, a closed drawer casts no shadow", async ({ page }) => {
  for (const width of [320, 360, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await boot(page);
    const m = await page.evaluate(() => {
      (document.getElementById("projBtn") as HTMLButtonElement).disabled = true; // an open session
      const model = document.getElementById("modelBtn")!;
      model.classList.add("is-agy");
      model.innerHTML = '<span class="agy-mark"><svg width="13" height="13"></svg></span>Gemini Example (High)';
      model.dataset.short = "Gemini Example (High)";
      const queue = document.getElementById("queueBox")!;
      queue.hidden = false;
      queue.innerHTML = `<div class="queued"><span class="qt">${"a long queued prompt ".repeat(8)}</span><button type="button">x</button></div>`;
      const right = (sel: string) => document.querySelector(sel)!.getBoundingClientRect().right;
      return { mic: right("#micBtn") <= right("#box"), queue: right(".queued button") <= right("#box"),
        model: model.getBoundingClientRect().width >= 44, shadow: getComputedStyle(document.querySelector("aside")!).boxShadow };
    });
    expect(m, `${width}px`).toEqual({ mic: true, queue: true, model: true, shadow: "none" });
  }
});

test("phone composer stays small: one row of chips, one line of text, one row of controls", async ({ page }) => {
  for (const look of ["warm", "clean", "compact"]) for (const width of [320, 360, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await boot(page);
    await page.evaluate((l) => (window as any).setLook(l), look);
    await page.evaluate(`state.sessionId = "fake-session"`); // an open session: the folder chip is locked
    for (const label of ["Auto", "Bypass permissions"]) {
      const m = await page.evaluate((label) => {
        (document.getElementById("projBtn") as HTMLButtonElement).disabled = true;
        const row = document.getElementById("nextRow")!;
        row.hidden = false;
        row.innerHTML = '<button class="nchip"><span class="t">Check the remaining screens on mobile again</span></button>';
        const mode = document.getElementById("mode") as HTMLSelectElement;
        mode.selectedIndex = [...mode.options].findIndex((o) => o.text === label);
        const bar = document.querySelector<HTMLElement>(".bar")!;
        const r = [...bar.querySelectorAll<HTMLElement>("button, select")].filter((e) => e.checkVisibility() && e.id !== "send").map((e) => e.getBoundingClientRect());
        const box = document.getElementById("box")!.getBoundingClientRect(), next = document.querySelector(".nextrow")!.getBoundingClientRect();
        return { total: box.bottom - next.top, rows: new Set(r.map((x) => Math.round(x.top))).size, right: Math.max(...r.map((x) => x.right)) <= box.right,
          apart: r.every((a, i) => !i || a.left >= r[i - 1].right - 1), sideways: document.documentElement.scrollWidth > innerWidth };
      }, label);
      expect(m, `${look} ${width}px ${label}`).toEqual({ total: expect.any(Number), rows: 1, right: true, apart: true, sideways: false });
      expect(m.total, `${look} ${width}px`).toBeLessThanOrEqual(160);
    }
  }
  // long text still grows the box
  const h = () => page.locator("#prompt").evaluate((e: HTMLElement) => e.offsetHeight);
  const one = await h();
  await page.locator("#prompt").fill("a\nb\nc\nd");
  expect(await h()).toBeGreaterThan(one + 40);
});
