// UI screenshots for visual review (not part of the e2e suite): npx playwright test -c playwright.shots.config.ts
// Output: test-results/shots/*.png (desktop + mobile, dark + light).
// Runs against an empty sandbox HOME so real sessions, paths and config never appear in the shots.
import base from "./playwright.config.js";
import { defineConfig } from "@playwright/test";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SANDBOX = join(tmpdir(), "csw-shots-home");
rmSync(SANDBOX, { recursive: true, force: true });
mkdirSync(join(SANDBOX, ".claude"), { recursive: true });

export default defineConfig({ ...base, testDir: "e2e-shots", webServer: {
  ...base.webServer!, env: { ...(base.webServer as any).env, PORT: "3198", HOME: SANDBOX, CLAUDE_CONFIG_DIR: join(SANDBOX, ".claude"),
    QUICK_CHAT_DIR: join(SANDBOX, ".cache", "claude-sdk-app", "quick-chat") },
  url: "http://localhost:3198/sessions" },
  use: { ...base.use, baseURL: "http://localhost:3198" } });
