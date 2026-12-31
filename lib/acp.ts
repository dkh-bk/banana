// The ACP (Agent Client Protocol) core: one shared JSON-RPC stdio process per provider,
// live event streaming into lib/agent.ts's SSE pipeline, permissions, queue, and history replay.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants as fsConstants } from "node:fs";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { totalmem } from "node:os";
import { delimiter, dirname, join, resolve, sep } from "node:path";
import { pending, send } from "./agent.js";
import { HOME } from "./http.js";
import * as push from "./push.js";
import { isReviewSid, tagReview } from "./review.js";
import { inSameRepoWorktree } from "./worktree-edits.js";

export type ProviderId = "agy";
export type Image = { mediaType: string; data: string };
export type AcpCommand = { name: string; description: string };
export type AcpQueued = { id: string; text: string; images: Image[] };
export type AcpContext = { used: number; size: number };

export type ProviderConfig = {
  id: ProviderId;
  label: string;
  cmd: string;
  args: string[];
  env?: Record<string, string>;
  cost: "flat";
  setup?: () => Promise<void>;
};

const FAKE_ACP_PATH = resolve(import.meta.dirname, "..", "e2e", "fixtures", "fake-acp.mjs");
const USE_FAKE = Boolean(process.env.ACP_FAKE);

// The systemd service has a short PATH (no ~/.opencode/bin, which only .bashrc adds): look in PATH,
// then in the CLIs' usual install folders, else keep the bare name (spawn then fails with ENOENT).
function findCmd(name: string, extraDirs: string[]): string {
  for (const dir of [...(process.env.PATH ?? "").split(delimiter).filter(Boolean), ...extraDirs]) {
    const file = join(dir, name);
    try {
      accessSync(file, fsConstants.X_OK);
      return file;
    } catch { /* not here */ }
  }
  return name;
}

async function ensureAgyMonkeySettings() {
  const dir = join(HOME, ".gemini", "antigravity-cli", "monkey");
  const file = join(dir, "settings.json");
  const defaults = {
    agentMode: "auto",
    enableTerminalSandbox: true,
    toolPermission: "proceed-in-sandbox",
  };
  await mkdir(dir, { recursive: true });
  try {
    // Only create if missing; never touch ~/.gemini/antigravity-cli/settings.json.
    await writeFile(file, JSON.stringify(defaults, null, 2) + "\n", { flag: "wx" });
  } catch (err: any) {
    if (err?.code !== "EEXIST") throw err;
    // Upgrade untouched v1 default (`{"agentMode":"default"}`) to sandboxed auto defaults.
    try {
      const cur = JSON.parse(await readFile(file, "utf8"));
      if (cur && typeof cur === "object" && !Array.isArray(cur) && Object.keys(cur).length === 1 && cur.agentMode === "default") {
        await writeFile(file, JSON.stringify(defaults, null, 2) + "\n", "utf8");
      }
    } catch { /* keep user's file */ }
  }
}

export const PROVIDERS: Record<ProviderId, ProviderConfig> = USE_FAKE
  ? {
      agy: {
        id: "agy",
        label: "Antigravity",
        cmd: process.execPath,
        args: [FAKE_ACP_PATH, "--provider", "agy"],
        cost: "flat",
      },
    }
  : {
      agy: {
        id: "agy",
        label: "Antigravity",
        cmd: findCmd("agy", [join(HOME, ".local", "bin")]),
        args: ["acp", "--cli_dir_name", "monkey", "--sandbox"],
        cost: "flat",
        setup: ensureAgyMonkeySettings,
      },
    };

export const ACP_ID = /^agy:[A-Za-z0-9_-]{6,80}$/;

export function isAcpId(sid: string): boolean {
  return ACP_ID.test(sid);
}

export function acpId(provider: ProviderId, native: string): string {
  return `${provider}:${native}`;
}

export function splitAcpId(sid: string): { provider: ProviderId; native: string } {
  if (!ACP_ID.test(sid)) throw new Error(`Invalid ACP session id: ${sid}`);
  const i = sid.indexOf(":");
  return { provider: sid.slice(0, i) as ProviderId, native: sid.slice(i + 1) };
}

function expandHome(p: string): string {
  if (p === "~") return HOME;
  if (p.startsWith("~/")) return join(HOME, p.slice(2));
  return p;
}

export type AcpRun = {
  provider: ProviderId;
  native: string;
  events: object[];
  cwd: string;
  title: string;
  model?: string;
  mode?: string;
  queue: AcpQueued[];
  commands: AcpCommand[];
  context?: AcpContext;
  cancelled?: boolean;
  cancelTimer?: NodeJS.Timeout;
  giveUp?: () => void; // ends the turn without the agent's answer
  pendingPermIds: Set<string>;
};

const DEFAULT_PROVIDER_MODEL: Partial<Record<ProviderId, string>> = {
  agy: "gemini-4-neon-medium",
};

export const acpRuns = new Map<string, AcpRun>();
const sessionCommands = new Map<string, AcpCommand[]>();
const sessionContext = new Map<string, AcpContext>();
const historyCache = new Map<string, object[]>();
const historyInFlight = new Map<string, Promise<object[]>>();
const HISTORY_CACHE_MAX = 30;
function getCachedHistory(sid: string): object[] | undefined {
  const hit = historyCache.get(sid);
  if (!hit) return undefined;
  historyCache.delete(sid);
  historyCache.set(sid, hit);
  return hit;
}
function setCachedHistory(sid: string, events: object[]) {
  historyCache.delete(sid);
  historyCache.set(sid, events);
  while (historyCache.size > HISTORY_CACHE_MAX) {
    const oldest = historyCache.keys().next().value;
    if (oldest !== undefined) historyCache.delete(oldest);
    else break;
  }
}
function truncToolOut(s: string): string {
  return s.length > 4000 ? s.slice(0, 3950) + `\n… (${s.length - 3950} more chars)` : s;
}
// Model/mode last sent to the agent per session, so a turn only calls set_model/set_mode on a change.
const sessionApplied = new Map<string, { model?: string; mode?: string }>();

// Sessions where the user answered an edit with "Always"; agy only offers "once", so it is remembered here.
const alwaysEdits = new Set<string>();
const EDIT_MODES = ["auto", "accept-edits"];

// An edit is asked about only for being outside the session folder. A guard hook that names any other
// rule (a credential file, say) must reach the user.
function isPlainEdit(params: any): boolean {
  if (params?.toolCall?.kind !== "edit") return false;
  const trigger = params._meta?.antigravity?.autoReview?.trigger;
  return trigger?.type !== "force_ask_hook" || /^write-outside :: [^;]+$/.test(String(trigger.detail));
}

const PROVIDER_IDS: readonly ProviderId[] = ["agy"];
const PROBE_DIR = join(HOME, ".cache", "claude-sdk-app", "acp-probe");
const BACKEND_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const UNAVAILABLE_COOLDOWN_MS = 10 * 60 * 1000;
const SESSION_LIST_TTL_MS = 60 * 1000;

export type AcpBackendMeta = {
  label: string;
  cost: "flat";
  models: { id: string; name: string }[];
  modes: { id: string; name: string }[];
  blockedDirs: string[];
  available: boolean;
};

export type AcpSessionRow = {
  sid: string;
  provider: ProviderId;
  title: string;
  cwd: string;
  updatedAt: string;
};

type CachedBackend = {
  models: { id: string; name: string }[];
  modes: { id: string; name: string }[];
  updatedAt: number;
};

let backendCacheLoaded = false;
const backendCache = new Map<ProviderId, CachedBackend>();
const probing = new Map<ProviderId, Promise<void>>();
const providerUnavailableAt = new Map<ProviderId, number>();

let sessionListCache: { at: number; rows: AcpSessionRow[] } | null = null;
let sessionListInFlight: Promise<AcpSessionRow[]> | null = null;
const sessionCwds = new Map<string, string>();
// Titles seen by this server (first prompt, then session_info_update), for list rows the agent leaves untitled.
const sessionTitles = new Map<string, string>();
const deletedSessions = new Set<string>();

function cacheFilePath(): string | null {
  if (process.env.ACP_CACHE_FILE) return process.env.ACP_CACHE_FILE;
  if (USE_FAKE) return null;
  return join(HOME, ".cache", "claude-sdk-app", "acp-backends.json");
}

async function loadBackendCacheOnce(): Promise<void> {
  if (backendCacheLoaded) return;
  backendCacheLoaded = true;
  const file = cacheFilePath();
  if (!file) return;
  try {
    const raw = JSON.parse(await readFile(file, "utf8"));
    if (!raw || typeof raw !== "object") return;
    for (const p of PROVIDER_IDS) {
      const entry = raw[p];
      if (!entry || !Array.isArray(entry.models) || !Array.isArray(entry.modes) || typeof entry.updatedAt !== "number") continue;
      const models = entry.models
        .filter((m: any) => m && typeof m.id === "string")
        .map((m: any) => ({ id: m.id, name: String(m.name ?? m.id) }));
      const modes = entry.modes
        .filter((m: any) => m && typeof m.id === "string")
        .map((m: any) => ({ id: m.id, name: String(m.name ?? m.id) }));
      backendCache.set(p, { models, modes, updatedAt: entry.updatedAt });
    }
  } catch { /* missing or unreadable cache file */ }
}

async function saveBackendCache(): Promise<void> {
  const file = cacheFilePath();
  if (!file) return;
  try {
    await mkdir(dirname(file), { recursive: true });
    const data: Record<string, CachedBackend> = {};
    for (const [k, v] of backendCache) data[k] = v;
    await writeFile(file, JSON.stringify(data, null, 2) + "\n", "utf8");
  } catch { /* write errors ignored */ }
}

function pushMergedEvent(log: { type?: string; text?: string }[], e: { type?: string; text?: string }) {
  const last = log[log.length - 1];
  if ((e.type === "text" || e.type === "thinking" || e.type === "user") && last?.type === e.type && typeof e.text === "string" && typeof last.text === "string") {
    log[log.length - 1] = { ...last, text: last.text + e.text };
  } else {
    log.push(e);
  }
}

export function acpEmit(sid: string, event: object) {
  const base = { ...event, sid };
  const e = (isReviewSid(sid) ? tagReview(sid, base) : base) as { type?: string; text?: string; sid: string };
  const log = acpRuns.get(sid)?.events as (typeof e)[] | undefined;
  if (log) {
    const last = log[log.length - 1];
    if ((e.type === "text" || e.type === "thinking") && last?.type === e.type) {
      log[log.length - 1] = { ...last, text: (last.text ?? "") + (e.text ?? "") };
    } else {
      log.push(e);
    }
  }
  send(e);
}

function formatToolOutput(rawOutput: unknown, content?: unknown): string {
  const v = rawOutput !== undefined ? rawOutput : content;
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "object" && !Array.isArray(v) && typeof (v as { output?: unknown }).output === "string") {
    return (v as { output: string }).output;
  }
  if (Array.isArray(v)) {
    return v
      .map((b) => (typeof b === "string" ? b : b?.type === "text" ? b.text : b?.content?.text ?? JSON.stringify(b)))
      .join("\n");
  }
  return JSON.stringify(v);
}

function resolveIdleKillMs(): number {
  const envMins = Number(process.env.ACP_IDLE_MINUTES);
  if (Number.isFinite(envMins) && envMins > 0) return Math.round(envMins * 60_000);
  // Keep ACP warm longer on 24GB+ workstations; stay lean on 16GB laptops.
  return (totalmem() >= 24 * 1024 ** 3 ? 60 : 15) * 60_000;
}
const IDLE_KILL_MS = resolveIdleKillMs();

export class AcpProcess {
  readonly provider: ProviderId;
  readonly config: ProviderConfig;
  readonly child: ChildProcess;
  agentCapabilities: Record<string, unknown> = {};
  readonly loadedSessions = new Set<string>();

  private nextId = 1;
  private inflight = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private updateListeners = new Map<string, (update: any) => void>();
  private buf = "";
  private idleTimer?: NodeJS.Timeout;
  private idleAt = 0;
  private closed = false;

  constructor(provider: ProviderId) {
    this.provider = provider;
    this.config = PROVIDERS[provider];
    this.child = spawn(this.config.cmd, this.config.args, {
      env: { ...process.env, ...this.config.env },
      stdio: ["pipe", "pipe", "pipe"],
    });

    this.child.stdout!.setEncoding("utf8");
    this.child.stdout!.on("data", (chunk: string) => this.onStdout(chunk));

    this.child.stderr!.setEncoding("utf8");
    this.child.stderr!.on("data", (chunk: string) => {
      for (const line of chunk.split("\n")) {
        if (line) process.stderr.write(`[acp:${provider}] ${line}\n`);
      }
    });

    this.child.stdin!.on("error", () => {}); // a write to a dying agent; "exit" does the cleanup
    this.child.on("error", (err) => this.onClose(`${this.config.label} agent exited: ${err.message}`));
    this.child.on("exit", () => this.onClose(`${this.config.label} agent exited`));
  }

  async initialize(): Promise<void> {
    const res = await this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
    });
    this.agentCapabilities = res?.agentCapabilities ?? {};
  }

  touch() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  // keepDeadline: listing sessions is not use, so an open sidebar must not keep an idle agent alive.
  scheduleIdleKill(keepDeadline = false) {
    this.touch();
    if (this.closed) return;
    const delay = keepDeadline && this.idleAt ? Math.max(this.idleAt - Date.now(), 30_000) : IDLE_KILL_MS;
    this.idleAt = Date.now() + delay;
    for (const run of acpRuns.values()) {
      if (run.provider === this.provider) return;
    }
    this.idleTimer = setTimeout(() => {
      for (const run of acpRuns.values()) {
        if (run.provider === this.provider) return;
      }
      this.kill();
    }, delay);
    this.idleTimer.unref();
  }

  private writeJson(msg: object) {
    if (this.closed || !this.child.stdin || this.child.stdin.destroyed) {
      throw new Error(`${this.config.label} agent exited`);
    }
    this.child.stdin.write(JSON.stringify(msg) + "\n");
  }

  request(method: string, params?: unknown): Promise<any> {
    if (this.closed) return Promise.reject(new Error(`${this.config.label} agent exited`));
    this.touch();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.inflight.set(id, { resolve, reject });
      try {
        this.writeJson({ jsonrpc: "2.0", id, method, params });
      } catch (err) {
        this.inflight.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  notify(method: string, params?: unknown) {
    if (this.closed) return;
    try {
      this.writeJson({ jsonrpc: "2.0", method, params });
    } catch { /* ignore if already dead */ }
  }

  setUpdateListener(native: string, fn: ((update: any) => void) | null) {
    if (fn) this.updateListeners.set(native, fn);
    else this.updateListeners.delete(native);
  }

  kill() {
    this.touch();
    try {
      this.child.kill();
    } catch { /* ignore */ }
    this.onClose(`${this.config.label} agent exited`);
  }

  private onStdout(chunk: string) {
    this.buf += chunk;
    let nl: number;
    while ((nl = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!line) continue;
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        process.stderr.write(`[acp:${this.provider}] non-JSON stdout: ${line}\n`);
        continue;
      }
      this.dispatch(msg);
    }
  }

  private dispatch(msg: any) {
    // Response to one of our requests.
    if (msg.id !== undefined && msg.method === undefined) {
      const p = this.inflight.get(msg.id);
      if (!p) return;
      this.inflight.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else p.resolve(msg.result);
      return;
    }

    // Notification from agent.
    if (msg.method !== undefined && msg.id === undefined) {
      if (msg.method === "session/update") {
        const sid = msg.params?.sessionId;
        const update = msg.params?.update;
        if (typeof sid === "string" && update) {
          this.updateListeners.get(sid)?.(update);
        }
      }
      return;
    }

    // Request from agent -> client (must be answered).
    if (msg.method !== undefined && msg.id !== undefined) {
      this.handleAgentRequest(msg.id, msg.method, msg.params).catch((err) => {
        try {
          this.writeJson({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
          });
        } catch { /* ignore */ }
      });
    }
  }

  private async handleAgentRequest(id: unknown, method: string, params: any) {
    const reply = (result: unknown) => {
      if (!this.closed) this.writeJson({ jsonrpc: "2.0", id, result });
    };
    const replyError = (code: number, message: string) => {
      if (!this.closed) this.writeJson({ jsonrpc: "2.0", id, error: { code, message } });
    };

    if (method === "session/request_permission") {
      const result = await this.handlePermissionRequest(params);
      return reply(result);
    }

    if (method === "fs/read_text_file" || method === "fs/write_text_file") {
      const rsid = acpId(this.provider, params?.sessionId);
      const target = this.resolveAllowedPath(params?.sessionId, params?.path);
      if (!target) return replyError(-32602, "Path is outside the active session workspace.");
      if (method === "fs/read_text_file") {
        const content = await readFile(target, "utf8");
        return reply({ content });
      }
      if (isReviewSid(rsid)) await mkdir(dirname(target), { recursive: true });
      await writeFile(target, String(params?.content ?? ""), "utf8");
      return reply(null);
    }

    replyError(-32601, `Method not found: ${method}`);
  }

  private resolveAllowedPath(nativeSessionId: unknown, rawPath: unknown): string | null {
    if (typeof rawPath !== "string" || !rawPath) return null;
    const candidates: string[] = [];
    if (typeof nativeSessionId === "string") {
      const sid = acpId(this.provider, nativeSessionId);
      const run = acpRuns.get(sid);
      if (run && isReviewSid(sid)) return resolve(run.cwd, rawPath); // an agent called into a session is not limited to its folder
      if (run) candidates.push(run.cwd);
    }
    if (!candidates.length) {
      for (const run of acpRuns.values()) {
        if (run.provider === this.provider) candidates.push(run.cwd);
      }
    }
    for (const cwd of candidates) {
      const base = resolve(cwd);
      const target = resolve(base, rawPath);
      if (target === base || target.startsWith(base + sep)) return target;
    }
    return null;
  }

  private async handlePermissionRequest(params: any): Promise<object> {
    const native = params?.sessionId;
    if (typeof native !== "string") return { outcome: { outcome: "cancelled" } };
    const sid = acpId(this.provider, native);
    const run = acpRuns.get(sid);
    if (!run) return { outcome: { outcome: "cancelled" } };

    const toolCall = params?.toolCall ?? {};
    const options: { optionId: string; kind: string; name?: string }[] = Array.isArray(params?.options) ? params.options : [];
    const pick = (kinds: string[]) => {
      for (const k of kinds) {
        const found = options.find((o) => o.kind === k);
        if (found) return found.optionId;
      }
      return undefined;
    };
    if (isReviewSid(sid)) {
      const optionId = pick(["allow_once", "allow_always"]); // called agents work without asking
      return optionId ? { outcome: { outcome: "selected", optionId } } : { outcome: { outcome: "cancelled" } };
    }

    const plainEdit = isPlainEdit(params), once = pick(["allow_once"]);
    if (plainEdit && once && run.mode !== "plan") {
      const paths = [...(toolCall.locations ?? []), ...(toolCall.content ?? [])].map((x: any) => x?.path).filter((x) => typeof x === "string");
      const allowed = alwaysEdits.has(sid) || (EDIT_MODES.includes(run.mode ?? "") && await inSameRepoWorktree(run.cwd, paths));
      // the turn may have been stopped while git answered
      if (run.cancelled || acpRuns.get(sid) !== run) return { outcome: { outcome: "cancelled" } };
      if (allowed) return { outcome: { outcome: "selected", optionId: once } };
    }

    return new Promise((resolve) => {
      const id = randomUUID();
      const answer = (a: unknown) => {
        if (!pending.delete(id)) return;
        run.pendingPermIds.delete(id);
        acpEmit(sid, { type: "permission_done", id });
        if (a === "cancelled") {
          resolve({ outcome: { outcome: "cancelled" } });
          return;
        }
        let optionId: string | undefined;
        if (a === "y") optionId = pick(["allow_once", "allow_always"]);
        else if (a === "a") {
          optionId = pick(["allow_always", "allow_once"]);
          if (plainEdit) alwaysEdits.add(sid);
        }
        else optionId = pick(["reject_once", "reject_always"]);
        resolve(optionId ? { outcome: { outcome: "selected", optionId } } : { outcome: { outcome: "cancelled" } });
      };
      pending.set(id, { answer, sid });
      run.pendingPermIds.add(id);
      acpEmit(sid, {
        type: "permission",
        id,
        name: toolCall.title || toolCall.name || "tool",
        input: toolCall.rawInput ?? {},
        kind: toolCall.kind,
      });
    });
  }

  private onClose(message: string) {
    if (this.closed) return;
    this.closed = true;
    this.touch();
    if (processes.get(this.provider) === this) processes.delete(this.provider);
    const err = new Error(message);
    for (const p of this.inflight.values()) p.reject(err);
    this.inflight.clear();
    // Clean up any pending permissions belonging to active runs on this provider.
    for (const run of acpRuns.values()) {
      if (run.provider !== this.provider) continue;
      for (const id of [...run.pendingPermIds]) pending.get(id)?.answer("cancelled");
    }
  }
}

const processes = new Map<ProviderId, AcpProcess>();
const starting = new Map<ProviderId, Promise<AcpProcess>>();

export async function getProcess(provider: ProviderId): Promise<AcpProcess> {
  const existing = processes.get(provider);
  if (existing) return existing;

  const inflightStart = starting.get(provider);
  if (inflightStart) return inflightStart;

  const p = (async () => {
    try {
      const cfg = PROVIDERS[provider];
      if (cfg.setup) await cfg.setup();
      const proc = new AcpProcess(provider);
      processes.set(provider, proc);
      try {
        await proc.initialize();
        providerUnavailableAt.delete(provider);
        return proc;
      } catch (err) {
        proc.kill();
        throw err;
      }
    } catch (err) {
      providerUnavailableAt.set(provider, Date.now());
      throw err;
    }
  })();

  starting.set(provider, p);
  try {
    return await p;
  } finally {
    if (starting.get(provider) === p) starting.delete(provider);
  }
}

export async function newAcpSession(
  provider: ProviderId,
  cwd: string,
  model?: string,
  mode?: string,
): Promise<{
  sid: string;
  models: { id: string; name: string }[];
  modes: { id: string; name: string }[];
  currentModel?: string;
  currentMode?: string;
}> {
  const cfg = PROVIDERS[provider];
  const proc = await getProcess(provider);
  const res = await proc.request("session/new", { cwd, mcpServers: [] });
  const native = String(res.sessionId);
  proc.loadedSessions.add(native);

  // agy answers with `models` / `modes`; opencode only with `configOptions` (select options, possibly grouped).
  const option = (id: string) => (Array.isArray(res?.configOptions) ? res.configOptions : []).find((c: any) => c?.id === id);
  const optionValues = (id: string): { id: string; name: string }[] =>
    ((option(id)?.options ?? []) as any[])
      .flatMap((o) => (Array.isArray(o?.options) ? o.options : [o]))
      .map((o) => ({ id: String(o.value), name: String(o.name ?? o.value) }));
  const rawModels: any[] = Array.isArray(res?.models?.availableModels) ? res.models.availableModels : [];
  const models = rawModels.length ? rawModels.map((m) => ({ id: String(m.modelId ?? m.id), name: String(m.name ?? m.modelId ?? m.id) })) : optionValues("model");

  const rawModes: any[] = Array.isArray(res?.modes?.availableModes) ? res.modes.availableModes : [];
  const modes = rawModes.length ? rawModes.map((m) => ({ id: String(m.id), name: String(m.name ?? m.id) })) : optionValues("mode");

  let currentModel: string | undefined = res?.models?.currentModelId ?? option("model")?.currentValue;
  let currentMode: string | undefined = res?.modes?.currentModeId ?? option("mode")?.currentValue;

  const preferredModel =
    model ||
    (DEFAULT_PROVIDER_MODEL[provider] && models.some((m) => m.id === DEFAULT_PROVIDER_MODEL[provider])
      ? DEFAULT_PROVIDER_MODEL[provider]
      : undefined);

  if (preferredModel && preferredModel !== currentModel) {
    await proc.request("session/set_model", { sessionId: native, modelId: preferredModel });
    currentModel = preferredModel;
  }
  if (mode && mode !== currentMode) {
    await proc.request("session/set_mode", { sessionId: native, modeId: mode });
    currentMode = mode;
  }

  const sid = acpId(provider, native);
  deletedSessions.delete(sid);
  sessionApplied.set(sid, { model: currentModel, mode: currentMode });
  if (resolve(expandHome(cwd)) !== resolve(PROBE_DIR)) {
    sessionCwds.set(sid, cwd);
    sessionListCache = null;
  }
  backendCache.set(provider, { models, modes, updatedAt: Date.now() });
  providerUnavailableAt.delete(provider);
  await saveBackendCache();
  proc.scheduleIdleKill();
  return { sid, models, modes, currentModel, currentMode };
}

export type AcpTurn = {
  sid: string;
  isNew: boolean;
  text: string;
  images: Image[];
  title: string;
  cwd: string;
  model?: string;
  mode?: string;
  clientId?: string;
};

export async function runAcpTurn({ sid, isNew, text, images, title, cwd, model, mode, clientId }: AcpTurn) {
  const { provider, native } = splitAcpId(sid);
  const prevHistory = historyCache.get(sid);
  historyCache.delete(sid);
  historyInFlight.delete(sid);

  const run: AcpRun = {
    provider,
    native,
    events: [],
    cwd,
    title,
    model,
    mode,
    queue: [],
    commands: sessionCommands.get(sid) ?? [],
    context: sessionContext.get(sid),
    pendingPermIds: new Set(),
  };
  const gaveUp = new Promise<never>((_, reject) => { run.giveUp = () => reject(new Error("Interrupted.")); });
  gaveUp.catch(() => {});
  const orStop = <T>(p: Promise<T>) => Promise.race([p, gaveUp]);
  acpRuns.set(sid, run);
  deletedSessions.delete(sid);
  sessionCwds.set(sid, cwd);
  if (!sessionTitles.has(sid) && title) sessionTitles.set(sid, title);

  acpEmit(sid, { type: "busy", before: 0, cwd, title, backend: provider, model, ...(clientId ? { clientId } : {}) });
  acpEmit(sid, {
    type: "user",
    uuid: randomUUID(),
    text,
    images: images.map((i) => `data:${i.mediaType};base64,${i.data}`),
  });

  let proc: AcpProcess | null = null;
  let lastText = "";
  const completedTools = new Set<string>();

  try {
    proc = await orStop(getProcess(provider));
    proc.touch();

    if (!isNew && !proc.loadedSessions.has(native)) {
      proc.setUpdateListener(native, () => {}); // discard replayed history for this live turn
      await orStop(proc.request("session/load", { sessionId: native, cwd, mcpServers: [] }));
      proc.loadedSessions.add(native);
    }
    // The browser may switch model/mode between turns (same backend): apply what changed.
    const applied = sessionApplied.get(sid) ?? {};
    if (model && model !== applied.model) {
      await orStop(proc.request("session/set_model", { sessionId: native, modelId: model }));
    }
    if (mode && mode !== applied.mode) await orStop(proc.request("session/set_mode", { sessionId: native, modeId: mode }));
    sessionApplied.set(sid, { model: model ?? applied.model, mode: mode ?? applied.mode });

    proc.setUpdateListener(native, (update: any) => {
      const kind = update?.sessionUpdate;
      if (kind === "agent_message_chunk") {
        const chunk = update.content?.type === "text" && typeof update.content.text === "string" ? update.content.text : "";
        if (chunk) {
          lastText += chunk;
          acpEmit(sid, { type: "text", text: chunk });
        }
      } else if (kind === "agent_thought_chunk") {
        const chunk = update.content?.type === "text" && typeof update.content.text === "string" ? update.content.text : "";
        if (chunk) acpEmit(sid, { type: "thinking", text: chunk });
      } else if (kind === "tool_call") {
        acpEmit(sid, {
          type: "tool",
          id: update.toolCallId,
          name: update.title || update.name || "tool",
          input: update.rawInput ?? {},
          kind: update.kind,
        });
      } else if (kind === "tool_call_update") {
        if ((update.status === "completed" || update.status === "failed") && update.toolCallId && !completedTools.has(update.toolCallId)) {
          completedTools.add(update.toolCallId);
          acpEmit(sid, {
            type: "tool_result",
            id: update.toolCallId,
            content: formatToolOutput(update.rawOutput, update.content),
            isError: update.status === "failed",
          });
        }
      } else if (kind === "usage_update") {
        const ctx: AcpContext = { used: Number(update.used ?? 0), size: Number(update.size ?? 0) };
        run.context = ctx;
        sessionContext.set(sid, ctx);
        acpEmit(sid, { type: "context", ...ctx });
      } else if (kind === "available_commands_update") {
        const cmds: AcpCommand[] = (Array.isArray(update.availableCommands) ? update.availableCommands : [])
          .map((c: any) => ({ name: String(c.name ?? ""), description: String(c.description ?? "") }))
          .filter((c: AcpCommand) => c.name);
        run.commands = cmds;
        sessionCommands.set(sid, cmds);
      } else if (kind === "session_info_update") {
        if (typeof update.title === "string" && update.title) { run.title = update.title; sessionTitles.set(sid, update.title); }
      }
    });

    const prompt: object[] = [
      ...images.map((i) => ({ type: "image", mimeType: i.mediaType, data: i.data })),
      ...(text ? [{ type: "text", text }] : []),
    ];

    const res = await orStop(proc.request("session/prompt", { sessionId: native, prompt }));
    const stopReason = res?.stopReason ?? "end_turn";

    if (run.cancelled || stopReason === "cancelled") {
      acpEmit(sid, { type: "error", message: "Interrupted." });
    } else {
      const subtype = stopReason === "end_turn" ? "success" : stopReason;
      if (subtype === "success" && (prevHistory || isNew)) {
        const nextHistory = prevHistory ? [...prevHistory] : [];
        for (const ev of run.events as { type?: string; text?: string; content?: string; [k: string]: unknown }[]) {
          if (ev.type === "user" || ev.type === "thinking" || ev.type === "text") {
            pushMergedEvent(nextHistory, ev);
          } else if (ev.type === "tool") {
            nextHistory.push(ev);
          } else if (ev.type === "tool_result") {
            nextHistory.push({ ...ev, content: truncToolOut(String(ev.content ?? "")) });
          }
        }
        setCachedHistory(sid, nextHistory);
      }
      acpEmit(sid, { type: "result", subtype, usage: res?.usage, backend: provider, model });
      if (!isReviewSid(sid))
        push.notifyAll({
          sid,
          title: run.title || title,
          body: subtype === "success" ? lastText.replace(/\s+/g, " ").trim().slice(0, 180) || "Done." : "Turn ended with an error.",
        }).catch(() => {});
    }
  } catch (err) {
    acpEmit(sid, {
      type: "error",
      message: run.cancelled ? "Interrupted." : err instanceof Error ? err.message : String(err),
    });
  } finally {
    clearTimeout(run.cancelTimer);
    for (const id of [...run.pendingPermIds]) pending.get(id)?.answer("cancelled");
    proc?.setUpdateListener(native, null);
    acpRuns.delete(sid);
    sessionListCache = null;
    send({ type: "idle", sid });
    proc?.scheduleIdleKill();

    const next = !run.cancelled ? run.queue.shift() : undefined;
    if (next) {
      runAcpTurn({ sid, isNew: false, text: next.text, images: next.images, title: run.title, cwd: run.cwd, model: run.model, mode: run.mode });
      for (const item of run.queue) enqueueAcp(sid, item.text, item.images);
    }
  }
}

const emitAcpQueue = (sid: string, run: AcpRun) =>
  acpEmit(sid, { type: "queue", items: run.queue.map(({ id, text, images }) => ({ id, text, images: images.length })) });

export function enqueueAcp(sid: string, text: string, images: Image[]) {
  const run = acpRuns.get(sid);
  if (!run) return;
  run.queue.push({ id: randomUUID(), text, images });
  emitAcpQueue(sid, run);
}

export function cancelQueuedAcp(sid: string, id: string): boolean {
  const run = acpRuns.get(sid);
  if (!run) return false;
  const i = run.queue.findIndex((q) => q.id === id);
  if (i < 0) return false;
  run.queue.splice(i, 1);
  emitAcpQueue(sid, run);
  return true;
}

export function interruptAcp(sid: string) {
  const run = acpRuns.get(sid);
  if (!run) return;
  run.cancelled = true;
  if (run.queue.length) {
    acpEmit(sid, { type: "queue_restore", items: run.queue.splice(0).map(({ text }) => ({ text })) });
    emitAcpQueue(sid, run);
  }
  for (const id of [...run.pendingPermIds]) pending.get(id)?.answer("cancelled");
  processes.get(run.provider)?.notify("session/cancel", { sessionId: run.native });
  // Same 5 s as Claude turns. The agent process is shared, so end it only when no other session is using it.
  run.cancelTimer ??= setTimeout(() => {
    if (acpRuns.get(sid) !== run) return;
    run.giveUp?.();
    if (![...acpRuns.values()].some((r) => r !== run && r.provider === run.provider)) processes.get(run.provider)?.kill();
  }, 5_000);
}

export function acpCommands(sid: string): AcpCommand[] {
  return acpRuns.get(sid)?.commands ?? sessionCommands.get(sid) ?? [];
}

export function acpContext(sid: string): AcpContext | undefined {
  return acpRuns.get(sid)?.context ?? sessionContext.get(sid);
}

export async function listAcpSessions(
  provider: ProviderId,
  cwd?: string,
): Promise<{ sid: string; title: string; cwd: string; updatedAt: string }[]> {
  try {
    const proc = await getProcess(provider);
    const res = await proc.request("session/list", cwd ? { cwd } : {});
    proc.scheduleIdleKill(true);
    const list: any[] = Array.isArray(res?.sessions) ? res.sessions : [];
    return list
      .map((s) => ({
        sid: acpId(provider, String(s.sessionId)),
        title: String(s.title ?? ""),
        cwd: String(s.cwd ?? ""),
        updatedAt: String(s.updatedAt ?? ""),
      }))
      .filter((s) => !deletedSessions.has(s.sid));
  } catch {
    return [];
  }
}

export async function loadAcpHistory(sid: string, cwd: string): Promise<object[]> {
  const cached = getCachedHistory(sid);
  if (cached) return cached;
  // A live turn owns the session's update listener; loading now would steal its stream.
  if (acpRuns.has(sid)) throw new Error("This session is running a turn.");
  const inflight = historyInFlight.get(sid);
  if (inflight) return inflight;

  const job = (async () => {
    const { provider, native } = splitAcpId(sid);
    const proc = await getProcess(provider);
    proc.touch();

    const events: { type?: string; text?: string; [k: string]: unknown }[] = [];
    const completedTools = new Set<string>();

    proc.setUpdateListener(native, (update: any) => {
      const kind = update?.sessionUpdate;
      if (kind === "user_message_chunk") {
        const chunk = update.content?.type === "text" && typeof update.content.text === "string" ? update.content.text : "";
        if (chunk) pushMergedEvent(events, { type: "user", text: chunk });
      } else if (kind === "agent_message_chunk") {
        const chunk = update.content?.type === "text" && typeof update.content.text === "string" ? update.content.text : "";
        if (chunk) pushMergedEvent(events, { type: "text", text: chunk });
      } else if (kind === "agent_thought_chunk") {
        const chunk = update.content?.type === "text" && typeof update.content.text === "string" ? update.content.text : "";
        if (chunk) pushMergedEvent(events, { type: "thinking", text: chunk });
      } else if (kind === "tool_call") {
        events.push({
          type: "tool",
          id: update.toolCallId,
          name: update.title || update.name || "tool",
          input: update.rawInput ?? {},
          kind: update.kind,
        });
      } else if (kind === "tool_call_update") {
        if ((update.status === "completed" || update.status === "failed") && update.toolCallId && !completedTools.has(update.toolCallId)) {
          completedTools.add(update.toolCallId);
          events.push({
            type: "tool_result",
            id: update.toolCallId,
            content: truncToolOut(formatToolOutput(update.rawOutput, update.content)),
            isError: update.status === "failed",
          });
        }
      }
    });

    try {
      await proc.request("session/load", { sessionId: native, cwd, mcpServers: [] });
      proc.loadedSessions.add(native);
    } finally {
      proc.setUpdateListener(native, null);
      proc.scheduleIdleKill();
    }

    if (events.length > 0) setCachedHistory(sid, events);
    return events;
  })().finally(() => {
    if (historyInFlight.get(sid) === job) historyInFlight.delete(sid);
  });

  historyInFlight.set(sid, job);
  return job;
}

export async function acpBackends(): Promise<Record<ProviderId, AcpBackendMeta>> {
  await loadBackendCacheOnce();
  const now = Date.now();
  const out = {} as Record<ProviderId, AcpBackendMeta>;

  for (const p of PROVIDER_IDS) {
    const cached = backendCache.get(p);
    const unavailAt = providerUnavailableAt.get(p);
    const stale = !cached || now - cached.updatedAt > BACKEND_CACHE_TTL_MS;
    const inCooldown = unavailAt !== undefined && now - unavailAt < UNAVAILABLE_COOLDOWN_MS;

    // A probe starts the agent (hundreds of MB): do it when nothing is known yet, else only refresh while it runs.
    if (stale && (!cached || processes.has(p)) && !inCooldown && !probing.has(p)) {
      const job = (async () => {
        try {
          await mkdir(PROBE_DIR, { recursive: true });
          await newAcpSession(p, PROBE_DIR);
        } catch {
          if (!providerUnavailableAt.has(p)) providerUnavailableAt.set(p, Date.now());
        }
      })();
      probing.set(p, job);
      job.finally(() => {
        if (probing.get(p) === job) probing.delete(p);
      });
    }

    out[p] = {
      label: PROVIDERS[p].label,
      cost: PROVIDERS[p].cost,
      models: cached?.models ?? [],
      modes: cached?.modes ?? [],
      blockedDirs: [],
      available: !providerUnavailableAt.has(p),
    };
  }

  return out;
}

// The sidebar must not wait on a cold CLI start (seconds) or a hung CLI: wait briefly, else answer with
// the last known rows and let the refresh finish in the background.
const SESSION_LIST_WAIT_MS = 1500;
let lastSessionRows: AcpSessionRow[] = [];
let sessionRowsLoaded = false;

const sessionRowsPath = () => cacheFilePath()?.replace(/(\.json)?$/, "-sessions.json") ?? null;

async function loadSessionRowsOnce(): Promise<void> {
  if (sessionRowsLoaded) return;
  sessionRowsLoaded = true;
  const file = sessionRowsPath();
  if (!file) return;
  try {
    const rows = JSON.parse(await readFile(file, "utf8"));
    if (!Array.isArray(rows) || lastSessionRows.length) return;
    lastSessionRows = rows.filter((r) => PROVIDER_IDS.includes(r?.provider) && typeof r.sid === "string" && typeof r.cwd === "string"
      && typeof r.title === "string" && typeof r.updatedAt === "string" && !deletedSessions.has(r.sid));
    for (const r of lastSessionRows) if (!sessionCwds.has(r.sid)) sessionCwds.set(r.sid, r.cwd);
  } catch { /* missing or unreadable cache file */ }
}

async function saveSessionRows(): Promise<void> {
  const file = sessionRowsPath();
  if (!file) return;
  try {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(lastSessionRows) + "\n", { mode: 0o600 });
  } catch { /* write errors ignored */ }
}

// start: the user is in an ACP environment. Otherwise a stopped agent stays stopped and its last known rows are listed.
export async function listAllAcpSessions(start: boolean): Promise<AcpSessionRow[]> {
  await loadSessionRowsOnce();
  if (!start && !PROVIDER_IDS.some((p) => processes.has(p))) return lastSessionRows;
  if (sessionListCache && Date.now() - sessionListCache.at < SESSION_LIST_TTL_MS) {
    return sessionListCache.rows;
  }
  if (!sessionListInFlight) {
    const probeNorm = resolve(PROBE_DIR);
    sessionListInFlight = (async () => {
      const lists = await Promise.all(
        PROVIDER_IDS.map(async (provider) => {
          const failedAt = providerUnavailableAt.get(provider);
          if (failedAt !== undefined && Date.now() - failedAt < UNAVAILABLE_COOLDOWN_MS) return [];
          const rows = await listAcpSessions(provider);
          return rows.map((r) => ({ ...r, provider }));
        }),
      );
      const merged = lists
        .flat()
        .filter((r) => r.cwd && resolve(expandHome(r.cwd)) !== probeNorm);
      for (const r of merged) {
        sessionCwds.set(r.sid, r.cwd);
        if (!r.title) r.title = sessionTitles.get(r.sid) ?? "";
      }
      sessionListCache = { at: Date.now(), rows: merged };
      lastSessionRows = merged;
      if (PROVIDER_IDS.every((p) => processes.has(p))) await saveSessionRows(); // a failed start lists nothing: keep the file
      return merged;
    })().finally(() => {
      sessionListInFlight = null;
    });
  }
  let timer: NodeJS.Timeout | undefined;
  const refresh = sessionListInFlight;
  const stale = new Promise<AcpSessionRow[]>((r) => {
    timer = setTimeout(() => {
      r(lastSessionRows);
      refresh.then(() => send({ type: "sessions" }), () => {}); // browsers reload the list once it is there
    }, SESSION_LIST_WAIT_MS);
  });
  try {
    return await Promise.race([sessionListInFlight, stale]);
  } finally {
    clearTimeout(timer);
  }
}

export async function deleteAcpSession(sid: string): Promise<void> {
  if (acpRuns.has(sid)) throw new Error("This session is running a turn.");
  const { provider, native } = splitAcpId(sid);
  const knownInMem =
    sessionCwds.has(sid) ||
    sessionTitles.has(sid) ||
    historyCache.has(sid) ||
    lastSessionRows.some((r) => r.sid === sid);

  if (USE_FAKE) {
    const proc = await getProcess(provider);
    try {
      await proc.request("session/delete", { sessionId: native });
    } finally {
      proc.loadedSessions.delete(native);
      proc.scheduleIdleKill();
    }
  } else {
    const cfg = PROVIDERS[provider];
    const args = ["conversations", "clean", "--yes", native];
    await new Promise<void>((resolvePromise, rejectPromise) => {
      execFile(cfg.cmd, args, { timeout: 15_000 }, (err, stdout, stderr) => {
        if (!err) return resolvePromise();
        const combined = `${stdout || ""}\n${stderr || ""}\n${err.message || ""}`;
        if (/not found|no such session|does not exist|unknown session/i.test(combined)) {
          if (knownInMem) return resolvePromise();
          return rejectPromise(new Error("Session not found."));
        }
        rejectPromise(new Error(stderr?.trim() || stdout?.trim() || err.message));
      });
    });
    processes.get(provider)?.loadedSessions.delete(native);
  }

  deletedSessions.add(sid);
  historyCache.delete(sid);
  historyInFlight.delete(sid);
  sessionCwds.delete(sid);
  sessionTitles.delete(sid);
  sessionApplied.delete(sid);
  alwaysEdits.delete(sid);
  sessionCommands.delete(sid);
  sessionContext.delete(sid);
  sessionListCache = null;
  lastSessionRows = lastSessionRows.filter((r) => r.sid !== sid);
  await saveSessionRows();
}

export const _acpRunning = (provider: ProviderId) => processes.has(provider) || starting.has(provider);

export function acpSessionCwd(sid: string): string | undefined {
  return sessionListCache?.rows.find((r) => r.sid === sid)?.cwd ?? sessionCwds.get(sid);
}

export function _resetAcpForTests() {
  for (const proc of [...processes.values()]) proc.kill();
  processes.clear();
  starting.clear();
  acpRuns.clear();
  sessionCommands.clear();
  sessionContext.clear();
  historyCache.clear();
  historyInFlight.clear();
  sessionApplied.clear();
  backendCacheLoaded = false;
  sessionRowsLoaded = false;
  backendCache.clear();
  probing.clear();
  providerUnavailableAt.clear();
  sessionListCache = null;
  sessionListInFlight = null;
  lastSessionRows = [];
  sessionCwds.clear();
  sessionTitles.clear();
  deletedSessions.clear();
}
