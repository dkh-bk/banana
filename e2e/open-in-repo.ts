import { expect, type Page } from "@playwright/test";
import { basename } from "node:path";

/** Loads the app and moves the new session from the default scratch folder to this repo. */
export async function openInRepo(page: Page, url = "/") {
  await page.goto(url);
  await moveToRepo(page);
}

export async function moveToRepo(page: Page) {
  await page.waitForFunction("urlReady === true");
  await page.evaluate((cwd) => (window as any).newSession(cwd), process.cwd());
  await expect(page.locator("#projBtn")).toContainText(basename(process.cwd()));
}
