// Throwaway home folder and server for the demo recording: fake project, fake sessions, no login, no real data.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

export const REPO = resolve(import.meta.dirname, "..", "..");
export const PORT = Number(process.env.DEMO_PORT ?? 3197);
const ROOT = join(tmpdir(), `banana-demo-${PORT}`); // one home per port, so takes can run side by side
const HOME = join(ROOT, "home");
export const SHOP = join(HOME, "projects", "acme-shop");

const DISCOUNT = `export type Discount = { code: string; percent: number };

export function applyDiscounts(total: number, discounts: Discount[]) {
  for (const d of discounts) {
    total -= (total * d.percent) / 100;
  }
  return total;
}
`;
export const OLD = "  for (const d of discounts) {";
export const NEW = "  const unique = new Map(discounts.map((d) => [d.code, d]));\n  for (const d of unique.values()) {";
export const DISCOUNT_FILE = join(SHOP, "src/cart/discount.ts");
export const applyFix = () => writeFileSync(DISCOUNT_FILE, DISCOUNT.replace(OLD, NEW));

type Turn = { role: "user" | "assistant"; text: string | object[] };
/** Write a Claude Code transcript, so the session list shows the session like a real one. */
export function writeSession(id: string, cwd: string, turns: Turn[], minutesAgo = 0, model = "claude-opus-5-6") {
  const dir = join(HOME, ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  let parentUuid: string | null = null;
  const lines = turns.map((t) => {
    const uuid = randomUUID();
    const line = JSON.stringify({
      parentUuid, isSidechain: false, type: t.role, uuid, sessionId: id, cwd, gitBranch: "main", version: "2.0.0", userType: "external",
      timestamp: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
      message: t.role === "user"
        ? { role: "user", content: t.text }
        : { id: `msg_${uuid}`, type: "message", role: "assistant", model, content: typeof t.text === "string" ? [{ type: "text", text: t.text }] : t.text },
    });
    parentUuid = uuid;
    return line;
  });
  writeFileSync(join(dir, `${id}.jsonl`), lines.join("\n") + "\n");
}

/** Mark a session as a live claude-go run, owned by this process so the server sees a running pid. */
export function markGoRun(id: string) {
  const dir = join(HOME, ".claude-go", "sessions");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: id, status: "busy", startedAt: Date.now() - 95_000 }));
}

export function buildSandbox() {
  rmSync(ROOT, { recursive: true, force: true });
  const files: Record<string, string> = {
    "src/cart/discount.ts": DISCOUNT,
    "src/cart/total.ts": 'import { applyDiscounts } from "./discount";\n',
    "src/checkout/index.ts": 'export * from "../cart/total";\n',
    "tests/discount.test.ts": "// cart discount tests\n",
    "package.json": '{ "name": "acme-shop", "private": true }\n',
    "README.md": "# Acme Shop\n",
  };
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(SHOP, path, ".."), { recursive: true });
    writeFileSync(join(SHOP, path), body);
  }
  // The server watches these folders only if they exist when it starts.
  for (const d of [".claude", ".claude-go"]) mkdirSync(join(HOME, d, "sessions"), { recursive: true });
  writeFileSync(join(HOME, ".sudo_as_admin_successful"), ""); // silences Ubuntu's sudo hint in the terminal
  writeFileSync(join(HOME, ".bashrc"), "export GIT_PAGER=cat\n");
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=Demo", "-c", "user.email=demo@example.com", ...a], { cwd: SHOP, stdio: "ignore" });
  git("init", "-b", "main"); git("add", "."); git("commit", "-m", "init");
  const blog = join(HOME, "projects", "acme-blog");
  mkdirSync(blog, { recursive: true });
  const past: [string, string, number][] = [
    [SHOP, "Add a wishlist button to the product page", 95],
    [SHOP, "Speed up the category page query", 60 * 26],
    [SHOP, "Upgrade the payment SDK", 60 * 50],
    [blog, "Set up the RSS feed", 60 * 5],
    [blog, "Fix the dark mode flash on load", 60 * 74],
  ];
  for (const [cwd, title, ago] of past) writeSession(randomUUID(), cwd, [{ role: "user", text: title }, { role: "assistant", text: "Done." }], ago);
}

/** The server gets an explicit environment, so nothing from the real shell (keys, login, paths) reaches it. */
export async function startServer(): Promise<ChildProcess> {
  mkdirSync(join(ROOT, "tmp"), { recursive: true });
  const child = spawn(process.execPath, [join(REPO, "node_modules/tsx/dist/cli.mjs"), "server.ts"], {
    cwd: REPO,
    env: {
      HOME, PATH: "/usr/bin:/bin", TMPDIR: join(ROOT, "tmp"), LANG: "C.UTF-8", PORT: String(PORT),
      ACP_FAKE: "1", OPENCODE_GO_KEY: "demo", GO_BASE_URL: "http://127.0.0.1:9",
      GO_MODELS_URL: new URL("../../e2e/fixtures/go-models.json", import.meta.url).href,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error("demo server exited; is the port busy?");
    if (await fetch(`http://localhost:${PORT}/sessions`).then((r) => r.ok, () => false)) return child;
    await new Promise((r) => setTimeout(r, 200));
  }
  child.kill();
  throw new Error("demo server did not start");
}
