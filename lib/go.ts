// Go backend: Claude Code itself running on the OpenCode Go gateway, the same thing
// a claude-go style wrapper runs. Key, env, live model list and the blocked-dir guard.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { HOME } from "./http.js";

const execFileAsync = promisify(execFile);

export const GO_DEFAULT_MODEL = "deepseek-v4.1-flash";
const FALLBACK_MODELS = ["deepseek-v4.1-flash", "deepseek-v4-pro"];
const GO_MODELS_URL = process.env.GO_MODELS_URL || "https://opencode.ai/inference/go/v1/models";
const GO_MODELS_TTL_MS = 10 * 60_000;

// The key is read from the keyring, never from a file. Cached for the life of the process.
let keyPromise: Promise<string | null> | undefined;
export function goKey(): Promise<string | null> {
  if (keyPromise) return keyPromise;
  keyPromise = (async () => {
    if (process.env.OPENCODE_GO_KEY) return process.env.OPENCODE_GO_KEY;
    try {
      const { stdout } = await execFileAsync("secret-tool", ["lookup", "service", "opencode-go"], { timeout: 10_000 });
      return stdout.trim() || null;
    } catch {
      return null;
    }
  })();
  return keyPromise;
}

// The env object exactly as the claude-go wrapper builds it: drop the host Claude session's
// endpoint/auth, then point every model slot at the chosen gateway model.
export async function goEnv(model: string): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v == null) continue;
    if (/^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|CLAUDE_AGENT_SDK|CLAUDE_PID$|CLAUDE_EFFORT$|CLAUDE_DESKTOP|CLAUDE_PREVIEW)/.test(k)) continue;
    env[k] = v;
  }
  const key = await goKey();
  env.CLAUDE_CONFIG_DIR = join(HOME, ".claude-go");
  env.ANTHROPIC_BASE_URL = process.env.GO_BASE_URL || "https://opencode.ai/inference/go/anthropic"; // tests point it at a dead port
  if (key) env.ANTHROPIC_AUTH_TOKEN = key;
  delete env.ANTHROPIC_API_KEY;
  for (const slot of ["FABLE", "OPUS", "SONNET", "HAIKU"]) env[`ANTHROPIC_DEFAULT_${slot}_MODEL`] = model;
  env.ANTHROPIC_MODEL = model;
  return env;
}

function parseModelIds(raw: unknown): string[] {
  const data = (raw as { data?: unknown })?.data;
  if (!Array.isArray(data)) return [];
  return data
    .map((m: any) => (m && typeof m.id === "string" ? m.id : ""))
    .filter((id: string) => id && !id.includes("embedding"))
    .sort();
}

let modelsCache: { at: number; models: string[] } | undefined;
let modelsInFlight: Promise<string[]> | undefined;
export async function goModels(): Promise<string[]> {
  if (modelsCache && Date.now() - modelsCache.at < GO_MODELS_TTL_MS) return modelsCache.models;
  if (modelsInFlight) return modelsInFlight;
  modelsInFlight = (async () => {
    try {
      const key = await goKey();
      if (!key) return FALLBACK_MODELS;
      let raw: unknown;
      if (GO_MODELS_URL.startsWith("file:")) {
        raw = JSON.parse(await readFile(fileURLToPath(GO_MODELS_URL), "utf8"));
      } else {
        const res = await fetch(GO_MODELS_URL, { headers: { Authorization: `Bearer ${key}` } });
        if (!res.ok) return FALLBACK_MODELS;
        raw = await res.json();
      }
      const models = parseModelIds(raw);
      if (!models.length) return FALLBACK_MODELS;
      modelsCache = { at: Date.now(), models };
      return models;
    } catch {
      return FALLBACK_MODELS;
    }
  })().finally(() => {
    modelsInFlight = undefined;
  });
  return modelsInFlight;
}

function expandHome(p: string): string {
  if (p === "~") return HOME;
  if (p.startsWith("~/")) return join(HOME, p.slice(2));
  return p;
}

export const GO_BLOCKED_DIRS: string[] = (
  process.env.GO_BLOCKED_DIRS
    ? process.env.GO_BLOCKED_DIRS.split(":").map((s) => s.trim()).filter(Boolean)
    : []
).map((p) => resolve(expandHome(p)));

export const GO_BLOCKED_ERROR =
  "Go is off in this folder (GO_BLOCKED_DIRS). Use Claude here.";

export function goBlocked(cwd: string): boolean {
  const norm = resolve(expandHome(cwd));
  return GO_BLOCKED_DIRS.some((dir) => norm === dir || norm.startsWith(dir + sep));
}
