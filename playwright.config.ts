import { defineConfig } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const PORT = 3199;
const GO_SESSIONS_DIR = join(tmpdir(), "csw-go-sessions-e2e");
mkdirSync(GO_SESSIONS_DIR, { recursive: true });
process.env.GO_SESSIONS_DIR = GO_SESSIONS_DIR;
// Sessions the test server creates or forks; e2e/cleanup.ts deletes them before and after the suite.
process.env.E2E_SESSION_LOG = join(tmpdir(), "csw-e2e-sessions.log");
// Test sessions must not notify the real browsers. Set here (not only on webServer) because some
// specs import lib/acp.ts and lib/agent.ts directly, so turns also end inside the test workers.
process.env.PUSH_FILE = join(tmpdir(), "csw-push-e2e.json");
// Go backend is tested offline against a model-list fixture; the key is a stub, never the real one.
process.env.OPENCODE_GO_KEY = "test";
process.env.GO_MODELS_URL = new URL("./e2e/fixtures/go-models.json", import.meta.url).href;
process.env.GO_BLOCKED_DIRS = join(homedir(), ".cache", "claude-sdk-app", "e2e-go-blocked");
process.env.REVIEWS_DIR = join(tmpdir(), "csw-reviews-e2e");
// The real file is shared with an external tool; specs also import lib/session-parents.ts directly.
process.env.SESSION_PARENTS_FILE = join(tmpdir(), "csw-parents-e2e", "parents.json");

export default defineConfig({
  testDir: "e2e",
  workers: 1, // the server runs one agent turn at a time
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  globalSetup: "./e2e/cleanup.ts",
  globalTeardown: "./e2e/cleanup.ts",
  use: { baseURL: `http://localhost:${PORT}`, channel: "chrome", trace: "retain-on-failure" },
  webServer: {
    command: "npx tsx server.ts",
    env: {
      PORT: String(PORT),
      AUTH_FILE: join(tmpdir(), "csw-auth-e2e.json"),
      E2E_SESSION_LOG: process.env.E2E_SESSION_LOG,
      ACP_FAKE: "1",
      ACP_CACHE_FILE: join(tmpdir(), "csw-acp-cache-e2e.json"),
      XDG_CACHE_HOME: join(tmpdir(), "csw-cache-e2e"),
      OPENCODE_GO_KEY: "test",
      GO_BASE_URL: "http://127.0.0.1:9",
      GO_MODELS_URL: process.env.GO_MODELS_URL,
      GO_BLOCKED_DIRS: process.env.GO_BLOCKED_DIRS,
      PLUGINS_DIR: "plugins:e2e/fixtures/plugins",
      PLUGINS_FILE: join(tmpdir(), "csw-plugins-e2e.json"),
      FAVORITES_FILE: join(tmpdir(), "csw-favorites-e2e.json"),
      QUICK_ACTIONS_FILE: join(tmpdir(), "csw-quick-actions-e2e.json"),
      QUICK_CHAT_DIR: join(homedir(), ".cache", "claude-sdk-app", "e2e-quick-chat"),
      SCRATCH_DIR: join(homedir(), ".cache", "claude-sdk-app", "e2e-scratch"),
      QUICK_CHAT_KEPT_FILE: join(tmpdir(), "csw-quick-kept-e2e.json"),
      PUSH_FILE: process.env.PUSH_FILE,
      GO_SESSIONS_DIR,
      REVIEWS_DIR: process.env.REVIEWS_DIR,
      SESSION_PARENTS_FILE: process.env.SESSION_PARENTS_FILE,
    },
    url: `http://localhost:${PORT}/sessions`,
    reuseExistingServer: false,
  },
});
