// The agent core: one SDK run per session, the live event stream (SSE clients), permission prompts,
// and sessions running in other Claude processes.
import type { ServerResponse } from "node:http";
import { readdir, readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { watch } from "node:fs";
import { query, getSessionMessages, getSessionInfo, type CanUseTool, type PermissionMode, type Query, type SDKUserMessage, type SettingSource } from "@anthropic-ai/claude-agent-sdk";
import { HOME } from "./http.js";
import { AGENT } from "./agent-config.js";
import { goEnv, GO_DEFAULT_MODEL } from "./go.js";
import * as push from "./push.js";
import { isReviewSid, reviewFull, reviewWritable, tagReview } from "./review.js";

export const MODES: PermissionMode[] = ["auto", "default", "acceptEdits", "plan", "bypassPermissions"];
export const MODELS = ["opus", "sonnet", "claude-fable-5-2", "haiku"];
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

// Single user, many sessions at once: one long-lived host (CLI process) per session, and one Run
// while a turn is in flight. Every event carries its session id (`sid`) and is kept in the run until
// the turn ends, so a reloaded tab or a session opened mid-turn can replay what it missed.
type Queued = { id: string; text: string; images: Image[] }; // id doubles as the user message uuid (rewind target)
type Run = {
  events: object[];
  cwd: string;
  backend?: "claude" | "go";
  title: string;
  model?: string;
  effort?: Effort;
  mode: PermissionMode;
  queue: Queued[];
  inTools: boolean;
  interrupted: boolean;
  interruptTimer?: NodeJS.Timeout;
};
type Host = {
  sid: string;
  q: Query;
  chan: ReturnType<typeof inputChannel>;
  abort: AbortController;
  cwd: string;
  backend: "claude" | "go";
  model?: string;
  effort?: Effort;
  mode: PermissionMode;
  allowBypass: boolean;
  lastCost: number;
  pid?: number;
  pidSid?: string; // CLI session id (a side chat resuming main has main's id)
  title: string; // last turn's title, for turns the CLI starts by itself
  pump: Promise<void>;
};
export const clients = new Set<ServerResponse>();
export const pending = new Map<string, { answer: (a: unknown) => void; sid?: string }>();
export const runs = new Map<string, Run>();
export const hosts = new Map<string, Host>();
export type SideChat = { sid: string; from: string; cwd: string; title: string; log: object[]; seq: number; closed: boolean; ended?: boolean };
export const sideChats = new Map<string, SideChat>();

export function send(event: object) {
  const sid = (event as { sid?: unknown })?.sid;
  const e = typeof sid === "string" && isReviewSid(sid) ? tagReview(sid, event as { type?: string; [k: string]: unknown }) : event;
  const line = `data: ${JSON.stringify(e)}\n\n`;
  for (const c of clients) c.write(line);
}
export function emit(sid: string, event: object) {
  const sc = sideChats.get(sid);
  // seq: lets a page that loads the log tell which live events the log already holds
  const base = { ...event, sid, ...(sc ? { side: sc.from, seq: ++sc.seq } : {}) };
  const e = (isReviewSid(sid) ? tagReview(sid, base) : base) as { type?: string; text?: string; sid: string; side?: string; seq?: number };
  const logs = [runs.get(sid)?.events, sc?.log].filter(Boolean) as (typeof e)[][];
  for (const log of logs) {
    // Streamed text/thinking arrives as many tiny deltas; the browser appends them, so keep one merged
    // copy in the replay log (a tab opened mid-turn replays a few events, not thousands).
    const last = log[log.length - 1];
    if ((e.type === "text" || e.type === "thinking") && last?.type === e.type) log[log.length - 1] = { ...last, text: last.text! + e.text };
    else log.push(e);
  }
  send(e);
}

// Sessions open in another Claude process (CLI, desktop, IDE). Every live process writes
// ~/.claude/sessions/<pid>.json with its sessionId and status (busy/idle); our own SDK hosts do too
// (and stay "busy" even when idle), so we skip our own host pids rather than session ids.
// procStart guards against a dead pid reused by another process.
const PIDS_DIR = join(HOME, ".claude", "sessions");
const GO_PIDS_DIR = process.env.GO_SESSIONS_DIR || join(HOME, ".claude-go", "sessions");
export type ExtApp = "cli" | "desktop" | "other";
export type Ext = { status: "busy" | "idle"; app: ExtApp; procs: { pid: number; procStart?: number }[] };
export let external = new Map<string, Ext>();
export let goSessions = new Map<string, number>();
export function externalSessions(): Record<string, { status: "busy" | "idle"; app: ExtApp; pid: number }> {
  return Object.fromEntries([...external].map(([sid, x]) => [sid, { status: x.status, app: x.app, pid: x.procs[0].pid }]));
}
async function procAlive(pid: number, procStart?: number): Promise<boolean> {
  const stat = await readFile(`/proc/${pid}/stat`, "utf8");
  return !procStart || stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] === String(procStart);
}
// A CLI this server started itself: a turn, or a short probe() that resumes a session to read its context.
// One started in the web terminal has the shell as its parent, so it still counts as external.
async function startedHere(pid: number): Promise<boolean> {
  const stat = await readFile(`/proc/${pid}/stat`, "utf8");
  return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1] === String(process.pid);
}
async function findHostPid(host: Host) {
  for (let i = 0; i < 10 && host.pid === undefined && hosts.get(host.sid) === host; i++) {
    if (i) await new Promise((r) => setTimeout(r, 500));
    await findHostPidOnce(host);
  }
}
async function findHostPidOnce(host: Host) {
  const used = new Set([...hosts.values()].map((h) => h.pid).filter((x): x is number => x != null));
  for (const dir of [PIDS_DIR, GO_PIDS_DIR]) {
    for (const f of await readdir(dir).catch(() => [] as string[])) {
      if (!/^\d+\.json$/.test(f)) continue;
      try {
        const p = JSON.parse(await readFile(join(dir, f), "utf8"));
        if (p.sessionId !== (host.pidSid ?? host.sid) || p.entrypoint !== "sdk-ts" || typeof p.pid !== "number" || used.has(p.pid)) continue;
        if (!(await procAlive(p.pid, p.procStart))) continue;
        host.pid = p.pid;
        rescan();
        return;
      } catch { /* dead pid, or a file half-written */ }
    }
  }
}
async function scanExternal() {
  const hostPids = new Set([...hosts.values()].map((h) => h.pid).filter((x): x is number => x != null));
  const pendingPidSids = new Set([...runs.keys(), ...hosts.keys()].filter((sid) => hosts.get(sid)?.pid == null));
  for (const h of hosts.values()) if (h.pid == null && h.pidSid) pendingPidSids.add(h.pidSid);
  const found = new Map<string, { pid: number; procStart?: number; entrypoint: string; status: string }[]>();
  for (const f of await readdir(PIDS_DIR).catch(() => [] as string[])) {
    if (!/^\d+\.json$/.test(f)) continue;
    try {
      const p = JSON.parse(await readFile(join(PIDS_DIR, f), "utf8"));
      if (typeof p.sessionId !== "string" || typeof p.pid !== "number") continue;
      if (hostPids.has(p.pid)) continue;
      if (pendingPidSids.has(p.sessionId) && p.entrypoint === "sdk-ts") continue;
      if (!(await procAlive(p.pid, p.procStart))) continue;
      if (p.entrypoint === "sdk-ts" && (await startedHere(p.pid))) continue;
      const rawStart = typeof p.procStart === "number" ? p.procStart : typeof p.procStart === "string" && p.procStart ? Number(p.procStart) : undefined;
      const procStart = typeof rawStart === "number" && Number.isFinite(rawStart) ? rawStart : undefined;
      let list = found.get(p.sessionId);
      if (!list) found.set(p.sessionId, (list = []));
      list.push({
        pid: p.pid,
        procStart,
        entrypoint: typeof p.entrypoint === "string" ? p.entrypoint : "",
        status: typeof p.status === "string" ? p.status : "",
      });
    } catch { /* dead pid, or a file half-written */ }
  }
  const nextGo = new Map<string, number>();
  for (const f of await readdir(GO_PIDS_DIR).catch(() => [] as string[])) {
    if (!/^\d+\.json$/.test(f)) continue;
    try {
      const p = JSON.parse(await readFile(join(GO_PIDS_DIR, f), "utf8"));
      if (typeof p.sessionId !== "string" || typeof p.pid !== "number") continue;
      if (hostPids.has(p.pid)) continue;
      if (pendingPidSids.has(p.sessionId) && p.entrypoint === "sdk-ts") continue;
      if (!(await procAlive(p.pid, p.procStart))) continue;
      if (typeof p.startedAt !== "number") continue;
      let list = found.get(p.sessionId);
      if (!list) found.set(p.sessionId, (list = []));
      // a claude-go run is never a terminal CLI, so it can not be taken over
      list.push({ pid: p.pid, entrypoint: "claude-go", status: typeof p.status === "string" ? p.status : "" });
      if (!nextGo.has(p.sessionId) || p.status === "busy") nextGo.set(p.sessionId, p.startedAt);
    } catch { /* dead pid, or a file half-written */ }
  }
  const next = new Map<string, Ext>();
  for (const [sid, list] of found) {
    list.sort((a, b) => a.pid - b.pid);
    const status = list.some((p) => p.status === "busy" || p.status === "waiting") ? "busy" : "idle";
    const app: ExtApp = list.every((p) => p.entrypoint === "cli") ? "cli" : list.some((p) => p.entrypoint === "claude-desktop") ? "desktop" : "other";
    next.set(sid, {
      status,
      app,
      procs: list.map(({ pid, procStart }) => ({ pid, ...(procStart !== undefined ? { procStart } : {}) })),
    });
  }
  const key = (m: Map<string, unknown>) => JSON.stringify([...m].sort());
  if (key(next) === key(external) && key(nextGo) === key(goSessions)) return;
  external = next;
  goSessions = nextGo;
  send({ type: "external", sessions: externalSessions(), go: Object.fromEntries(goSessions) });
}

export async function takeOver(sid: string): Promise<{ ok: true } | { status: 409; error: string }> {
  await scanExternal();
  const ext = external.get(sid);
  if (!ext) return { ok: true };
  if (ext.status === "busy") return { status: 409, error: "This session is working elsewhere. Wait for it to finish." };
  if (ext.app !== "cli") return { status: 409, error: "Only a terminal CLI can be taken over." };
  const targets: Ext["procs"] = [];
  for (const p of ext.procs) if (await procAlive(p.pid, p.procStart).catch(() => false)) targets.push(p);
  if (!targets.length) {
    await scanExternal();
    return { ok: true };
  }
  for (const p of targets) {
    try { process.kill(p.pid, "SIGTERM"); } catch { /* already gone */ }
  }
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const alive = await Promise.all(targets.map((p) => procAlive(p.pid, p.procStart).catch(() => false)));
    if (!alive.some(Boolean)) {
      await scanExternal();
      return { ok: true };
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  await scanExternal();
  return { status: 409, error: "The CLI did not close within 5 s. Nothing was changed; close it in its terminal." };
}
let scanTimer: NodeJS.Timeout | undefined;
const rescan = () => { clearTimeout(scanTimer); scanTimer = setTimeout(scanExternal, 500); };
try { watch(PIDS_DIR, rescan); } catch { /* no CLI has run yet */ }
try { watch(GO_PIDS_DIR, rescan); } catch { /* claude-go has not run yet */ }
setInterval(rescan, 30_000); // a process killed with -9 leaves its file behind; catch it dying
scanExternal();

const REVIEW_DENY = "Reviewers are read-only, except .md/.html files in .agent-tmp/reviewer/<env>/.";
const EDIT_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
// true: an edit inside the reviewer folder; false: an edit anywhere else; undefined: not an edit tool
function reviewEdit(sid: string, tool: string, input: any): boolean | undefined {
  if (reviewFull(sid) || !EDIT_TOOLS.has(tool)) return undefined;
  return reviewWritable(sid, input?.file_path ?? input?.notebook_path);
}

export const canUseToolFor = (sid: string): CanUseTool => (toolName, input, { suggestions, signal }) =>
  new Promise((resolve) => {
    const id = randomUUID();
    const answer = (a: unknown) => {
      if (!pending.delete(id)) return;
      emit(sid, { type: "permission_done", id });
      // AskUserQuestion: the browser sends { answers: { [question]: "label, label" } }; the tool reads them from its input.
      const answers = toolName === "AskUserQuestion" && a && typeof a === "object" ? (a as { answers?: unknown }).answers : undefined;
      if (answers && typeof answers === "object" && Object.values(answers).every((v) => typeof v === "string"))
        resolve({ behavior: "allow", updatedInput: { ...input, answers } });
      else if (toolName === "AskUserQuestion") resolve({ behavior: "deny", message: "The user skipped these questions." });
      else if (a === "a") resolve({ behavior: "allow", updatedInput: input, updatedPermissions: suggestions });
      else if (a === "y") resolve({ behavior: "allow", updatedInput: input });
      else resolve({ behavior: "deny", message: "User denied this tool call." });
    };
    pending.set(id, { answer, sid });
    signal.addEventListener("abort", () => answer("n"));
    emit(sid, { type: "permission", id, name: toolName, input });
  });

const resultText = (c: unknown): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => (b?.type === "text" ? b.text : `[${b?.type}]`)).join("\n") : "";

export type Turn = { sid: string; isNew: boolean; text: string; images: Image[]; title: string; cwd: string; backend?: "claude" | "go"; model?: string; effort?: Effort; mode: PermissionMode; side?: { from: string }; review?: true };
type Image = { mediaType: string; data: string };

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MAX_IMAGE_B64 = Math.ceil((5 * 1024 * 1024 * 4) / 3); // API limit: 5 MB per image

export function checkImages(images: unknown): Image[] {
  if (images === undefined) return [];
  if (!Array.isArray(images) || images.length > 10) throw new Error("Up to 10 images per message.");
  for (const i of images)
    if (!IMAGE_TYPES.includes(i?.mediaType) || typeof i?.data !== "string" || i.data.length > MAX_IMAGE_B64)
      throw new Error("Images must be PNG, JPEG, GIF or WebP, 5 MB max each.");
  return images;
}

function userMsg(text: string, images: Image[], uuid: string, priority?: "next" | "later"): SDKUserMessage {
  const content = images.length
    ? [
        ...images.map((i) => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.mediaType as "image/png", data: i.data } })),
        ...(text ? [{ type: "text" as const, text }] : []),
      ]
    : text;
  return { type: "user", message: { role: "user", content }, parent_tool_use_id: null, uuid: uuid as SDKUserMessage["uuid"], ...(priority ? { priority } : {}) };
}

function inputChannel() {
  const buf: SDKUserMessage[] = [];
  let wake: (() => void) | null = null;
  let done = false;
  return {
    push(m: SDKUserMessage) { buf.push(m); wake?.(); wake = null; },
    end() { done = true; wake?.(); wake = null; },
    stream: (async function* (): AsyncGenerator<SDKUserMessage> {
      while (true) {
        while (buf.length) yield buf.shift()!;
        if (done) return;
        await new Promise<void>((r) => (wake = r));
      }
    })(),
  };
}

const emitQueue = (sid: string, run: Run) =>
  emit(sid, { type: "queue", items: run.queue.map(({ id, text, images }) => ({ id, text, images: images.length })) });

function flush(sid: string, priority: "next" | "later" = "next") {
  const run = runs.get(sid);
  const host = hosts.get(sid);
  if (!run || !host || !run.queue.length || (priority === "next" && !run.inTools)) return;
  for (const item of run.queue.splice(0)) {
    host.chan.push(userMsg(item.text, item.images, item.id, priority));
    emit(sid, { type: "user", uuid: item.id, text: item.text, images: item.images.map((i) => `data:${i.mediaType};base64,${i.data}`) });
  }
  emitQueue(sid, run);
}

export function enqueue(sid: string, text: string, images: Image[]) {
  const run = runs.get(sid);
  if (!run) return;
  run.queue.push({ id: randomUUID(), text, images });
  emitQueue(sid, run);
  flush(sid);
}

export function cancelQueued(sid: string, id: string): boolean {
  const run = runs.get(sid);
  if (!run) return false;
  const i = run.queue.findIndex((q) => q.id === id);
  if (i < 0) return false;
  run.queue.splice(i, 1);
  emitQueue(sid, run);
  return true;
}

export function interrupt(sid: string) {
  const run = runs.get(sid);
  if (!run) return;
  if (run.queue.length) {
    emit(sid, { type: "queue_restore", items: run.queue.splice(0).map(({ text }) => ({ text })) });
    emitQueue(sid, run);
  }
  run.interrupted = true;
  const host = hosts.get(sid);
  if (!host) return;
  // Soft interrupt keeps the CLI and its MCP servers alive; abort after 5 s if it hangs.
  host.q.interrupt().catch(() => {});
  if (!run.interruptTimer) {
    run.interruptTimer = setTimeout(() => {
      if (runs.get(sid) === run) host.abort.abort();
    }, 5_000);
  }
}

// Context fill (vs the auto-compact window) and plan limits, asked of a live CLI over its control channel.
export async function contextOf(q: Query) {
  const c = await q.getContextUsage({ detail: "summary" });
  return { pct: c.percentage, used: c.totalTokens, max: c.rawMaxTokens };
}
export async function usageOf(q: Query) {
  const r = (await q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })).rate_limits;
  const w = (x?: { utilization: number | null; resets_at: string | null } | null) => (x && x.utilization != null ? { pct: x.utilization, resetsAt: x.resets_at } : null);
  return { fiveHour: w(r?.five_hour), week: w(r?.seven_day) };
}
// Plan usage: the last answer (from a turn's end or a probe) serves for a minute, since a probe starts a CLI.
type Usage = Awaited<ReturnType<typeof usageOf>>;
let lastUsage: { at: number; data: Usage } | undefined;
let usageProbe: Promise<Usage> | undefined;
const noteUsage = (data: Usage) => { lastUsage = { at: Date.now(), data }; return data; };
export async function planUsage(): Promise<Usage> {
  if (lastUsage && Date.now() - lastUsage.at < 60_000) return lastUsage.data;
  return (usageProbe ??= probe({ cwd: HOME }, usageOf).then(noteUsage).finally(() => { usageProbe = undefined; }));
}
// Slash commands (built-ins, skills, project .claude/commands) the CLI would accept as a prompt.
// Hidden: ones that only make sense in the terminal UI, or are internal.
const TUI_ONLY = new Set(["color", "focus", "heapdump", "agents", "extra-usage", "workflow-launch-exec"]);
export async function commandsOf(q: Query) {
  return (await q.supportedCommands())
    .filter((c) => !c.name.startsWith("_") && !TUI_ONLY.has(c.name))
    .map(({ name, description, argumentHint }) => ({ name, description, argumentHint }));
}
// Same settings as the `claude` CLI: user (~/.claude/settings.json: enabled plugins and their MCP servers,
// permissions, hooks, user CLAUDE.md), project (.claude/settings.json, CLAUDE.md) and local (.claude/settings.local.json).
export const CLI_SETTING_SOURCES: SettingSource[] = ["user", "project", "local"];

// Outside a turn: start an idle CLI (no prompt is ever sent, so no tokens), ask it, close it.
export async function probe<T>(options: { cwd: string; resume?: string; model?: string; settingSources?: SettingSource[]; enableFileCheckpointing?: boolean }, ask: (q: Query) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  const idle = (async function* (): AsyncGenerator<SDKUserMessage> {
    await new Promise((r) => stop.signal.addEventListener("abort", r));
  })();
  const q = query({ prompt: idle, options: { settingSources: [], ...options } });
  try { return await ask(q); } finally { stop.abort(); q.close(); }
}

// Rewind (conversation part): sid → uuid of the last message to keep. The next turn of that session
// resumes from there (resumeSessionAt), which drops everything after it from the transcript chain.
export const rewindAt = new Map<string, string>();

// Resolves once the CLI is gone.
export async function closeHost(sid: string): Promise<void> {
  const host = hosts.get(sid);
  if (!host) return;
  hosts.delete(sid);
  host.chan.end();
  const timer = setTimeout(() => host.abort.abort(), 3_000);
  timer.unref();
  await host.pump.finally(() => clearTimeout(timer));
}

export function dropSideChat(sid: string) {
  closeHost(sid);
  sideChats.delete(sid);
  const run = runs.get(sid);
  if (!run) return;
  clearTimeout(run.interruptTimer);
  runs.delete(sid);
  send({ type: "idle", sid });
}
export function dropSideChatsOf(main: string) {
  for (const sc of [...sideChats.values()]) if (sc.from === main) dropSideChat(sc.sid);
}

let shuttingDown = false;
function shutdownHosts() {
  if (shuttingDown) return;
  shuttingDown = true;
  const pumps = [...hosts.values()].map((h) => h.pump);
  for (const sid of [...hosts.keys()]) closeHost(sid);
  if (!pumps.length) process.exit(0);
  const timer = setTimeout(() => process.exit(0), 3_000);
  timer.unref();
  Promise.allSettled(pumps).then(() => process.exit(0));
}
process.once("SIGTERM", shutdownHosts);
process.once("SIGINT", shutdownHosts);

async function getHost(turn: Turn, at?: string): Promise<Host> {
  const { sid, isNew, cwd, model, effort, mode, side, review } = turn;
  const effMode: PermissionMode = review ? "default" : mode;
  const existing = hosts.get(sid);
  if (
    existing &&
    !existing.abort.signal.aborted &&
    existing.cwd === cwd &&
    existing.backend === (turn.backend ?? "claude") &&
    !at &&
    !(effMode === "bypassPermissions" && !existing.allowBypass)
  ) {
    if (model !== existing.model) {
      await existing.q.setModel(model);
      existing.model = model;
    }
    if (effMode !== existing.mode) {
      await existing.q.setPermissionMode(effMode);
      existing.mode = effMode;
    }
    if (effort !== existing.effort) {
      await existing.q.applyFlagSettings({ effortLevel: effort ?? null });
      existing.effort = effort;
    }
    return existing;
  }
  // A side chat is not saved, so its CLI cannot be restarted: refuse instead of closing it.
  if (side && !isNew) throw new Error(existing && !existing.abort.signal.aborted
    ? "A side chat can't switch to Bypass permissions. Pick another mode, or start a new side chat."
    : "This side chat has ended.");
  if (existing) closeHost(sid);
  const abort = new AbortController();
  const chan = inputChannel();
  const allowBypass = !review && effMode === "bypassPermissions";
  const canUseTool: CanUseTool = review
    // full access answers "yes" here instead of using bypassPermissions: the user's deny rules still hold, and
    // access can change between asks without restarting the agent (its session is not saved, so it cannot resume)
    ? async (tool, input) => (reviewFull(sid) && tool !== "AskUserQuestion") || reviewEdit(sid, tool, input) === true
      ? { behavior: "allow", updatedInput: input }
      : { behavior: "deny", message: tool === "AskUserQuestion" ? "Nobody can answer here. Ask in your final reply." : REVIEW_DENY }
    : canUseToolFor(sid);
  const sessionOpts = side
    ? (await getSessionInfo(side.from).catch(() => null) ? { resume: side.from } : { sessionId: sid })
    : isNew ? { sessionId: sid } : { resume: sid, ...(at ? { resumeSessionAt: at } : {}) };
  const backend: "claude" | "go" = turn.backend ?? "claude";
  const backendLine = backend === "go"
    ? `If asked what model you are, say honestly that ${AGENT.name} runs on ${model ?? GO_DEFAULT_MODEL} through the OpenCode Go plan.`
    : `If asked what model you are, say honestly that ${AGENT.name} runs on Claude by Anthropic.`;
  const q = query({
    prompt: chan.stream,
    options: {
      ...sessionOpts,
      ...(side || review
        ? { persistSession: false, promptSuggestions: false }
        : {
            enableFileCheckpointing: true, // lets Rewind restore files to their state before any prompt of this session
            promptSuggestions: true,
          }),
      cwd,
      model,
      effort,
      thinking: { type: "adaptive", display: "summarized" }, // newer models omit thinking text unless asked
      canUseTool,
      // a hook runs before the user's allow rules, so a reviewer edit outside its folder is refused even when a rule allows it
      ...(review ? { hooks: { PreToolUse: [{ hooks: [async (h: any) => reviewEdit(sid, h.tool_name, h.tool_input) === false
        ? { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: REVIEW_DENY } }
        : {}] }] } } : {}),
      permissionMode: effMode, // always explicit
      allowDangerouslySkipPermissions: allowBypass,
      abortController: abort,
      settingSources: CLI_SETTING_SOURCES,
      systemPrompt: {
        type: "preset",
        preset: "claude_code",
        append:
          `In this app you go by the name ${AGENT.name}. Introduce and refer to yourself as ${AGENT.name}. ` +
          backendLine +
          "\n\n" +
          "This chat UI renders a fenced code block with the language `draft` as a copyable card. Whenever you write text the user will paste somewhere else (an email, a PMS/issue/PR comment, a chat message, a ticket), put the whole draft inside one ```draft block (markdown inside is fine). One block per draft.",
      },
      includePartialMessages: true,
      // Without this the CLI skipped suggestions on this account (checked 2026-12-09 with Haiku);
      // "true" keeps them on near the plan usage limit, at the limit they stay off.
      env: backend === "go"
        ? { ...(await goEnv(model ?? GO_DEFAULT_MODEL)), CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: "true" }
        : { ...process.env, CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: "true" },
    },
  });
  const host: Host = { sid, q, chan, abort, cwd, backend, model, effort, mode: effMode, allowBypass, title: turn.title, lastCost: 0, pump: Promise.resolve() };
  hosts.set(sid, host);
  host.pump = pumpHost(host);
  return host;
}

async function pumpHost(host: Host) {
  const sid = host.sid;
  let pumpErr: unknown;
  try {
    for await (const msg of host.q) {
      if (msg.type === "system" && msg.subtype === "init" && host.pid === undefined) {
        const cliSid = (msg as { session_id?: unknown }).session_id;
        if (typeof cliSid === "string" && host.pidSid === undefined) host.pidSid = cliSid;
        findHostPid(host);
      }
      if ((msg as { type: string }).type === "prompt_suggestion") {
        const text = (msg as { suggestion?: string }).suggestion;
        if (text) send({ type: "suggestion", sid, text });
        continue;
      }
      if ("parent_tool_use_id" in msg && msg.parent_tool_use_id) continue; // hide subagent internals
      let run = runs.get(sid);
      // Like the CLI, a background task ending while idle makes it start a turn by itself
      // (task_notification, then system/init): show that turn as a normal run.
      if (!run && msg.type === "system" && msg.subtype === "task_notification")
        emit(sid, { type: "task_done", taskId: msg.task_id, toolUseId: msg.tool_use_id, status: msg.status });
      if (!run && msg.type === "system" && msg.subtype === "init") run = await startCliTurn(host);
      if (!run) continue;
      if (msg.type === "stream_event") {
        const e = msg.event;
        if (e.type === "message_start") run.inTools = false;
        else if (e.type === "content_block_delta" && e.delta.type === "text_delta") emit(sid, { type: "text", text: e.delta.text });
        else if (e.type === "content_block_delta" && e.delta.type === "thinking_delta") emit(sid, { type: "thinking", text: e.delta.thinking });
      } else if (msg.type === "assistant") {
        // A local slash command (/context, /usage…) answers with a synthetic message, never streamed.
        const synthetic = msg.message.model === "<synthetic>";
        for (const b of msg.message.content)
          if (synthetic && b.type === "text") emit(sid, { type: "text", text: b.text });
          else if (b.type === "tool_use") { emit(sid, { type: "tool", id: b.id, name: b.name, input: b.input }); run.inTools = true; }
        if (run.inTools) flush(sid);
      } else if (msg.type === "user" && Array.isArray(msg.message.content)) {
        for (const b of msg.message.content)
          if (b.type === "tool_result")
            emit(sid, { type: "tool_result", id: b.tool_use_id, content: resultText(b.content), isError: !!b.is_error });
      } else if (msg.type === "system" && msg.subtype === "task_notification") {
        // A background task (Bash run_in_background, agent…) ended; toolUseId is the tool call that started it.
        emit(sid, { type: "task_done", taskId: msg.task_id, toolUseId: msg.tool_use_id, status: msg.status });
      } else if (msg.type === "result") {
        run.inTools = false;
        clearTimeout(run.interruptTimer);
        run.interruptTimer = undefined;
        // total_cost_usd is cumulative over the process life; emit the delta for this turn.
        const total = msg.total_cost_usd ?? host.lastCost;
        const cost = Math.max(0, total - host.lastCost);
        host.lastCost = total;
        const interrupted = run.interrupted;
        emit(sid, {
          type: "result",
          subtype: msg.subtype,
          turns: msg.num_turns,
          cost,
          sessionId: msg.session_id,
          ...(interrupted ? { interrupted: true } : {}),
        });
        // Push to subscribed browsers; the service worker shows it only when no app window is visible.
        if (!sideChats.has(sid) && !isReviewSid(sid))
          getSessionInfo(sid).then((i) => i?.customTitle || i?.summary, () => null).then((t) => push.notifyAll({
            sid, title: t || run.title,
            body: interrupted
              ? "Interrupted."
              : msg.subtype === "success"
                ? msg.result.replace(/\s+/g, " ").trim().slice(0, 180) || "Done."
                : "Turn ended with an error.",
          })).catch(() => {});
        // Best effort: ask the live CLI for updated context and rate limits.
        await Promise.all([
          contextOf(host.q).then((c) => emit(sid, { type: "context", sessionId: msg.session_id, ...c })),
          usageOf(host.q).then((u) => send({ type: "usage", ...noteUsage(u) })),
        ]).catch(() => {});
        if (run.queue.length) {
          run.interrupted = false;
          flush(sid, "later");
        } else if (runs.get(sid) === run) {
          runs.delete(sid);
          send({ type: "idle", sid });
        }
      }
    }
  } catch (err) {
    pumpErr = err;
  } finally {
    // Only end an active turn if this host is still the session's current host (not already replaced by closeHost).
    if (hosts.get(sid) === host) {
      hosts.delete(sid);
      const sc = sideChats.get(sid);
      if (sc) sc.ended = true;
      const run = runs.get(sid);
      if (run) {
        clearTimeout(run.interruptTimer);
        const message = host.abort.signal.aborted
          ? "Interrupted."
          : pumpErr instanceof Error
            ? pumpErr.message
            : pumpErr
              ? String(pumpErr)
              : "CLI process exited unexpectedly.";
        emit(sid, { type: "error", message });
        runs.delete(sid);
        send({ type: "idle", sid });
      }
    }
    setTimeout(rescan, 1500);
  }
}

async function startCliTurn(host: Host): Promise<Run> {
  const { sid, cwd, backend, model, effort, mode, title } = host;
  const run: Run = { events: [], cwd, backend, title, model, effort, mode, queue: [], inTools: false, interrupted: false };
  runs.set(sid, run);
  const before = await getSessionMessages(sid).then((m) => m.length, () => 0);
  emit(sid, { type: "busy", before, cwd, title });
  return run;
}

export async function runTurn(turn: Turn) {
  const { sid, isNew, text, images, title, cwd, backend, model, effort, mode } = turn;
  const run: Run = { events: [], cwd, backend, title, model, effort, mode, queue: [], inTools: false, interrupted: false };
  runs.set(sid, run);
  const uuid = randomUUID(), at = isNew ? undefined : rewindAt.get(sid);
  rewindAt.delete(sid);
  // before: how many transcript messages precede this turn; a viewer shows those, then replays the events.
  const before = isNew ? 0 : await getSessionMessages(sid).then((m) => (at ? m.findIndex((x) => x.uuid === at) + 1 : m.length), () => 0);
  emit(sid, { type: "busy", before, cwd, title });
  emit(sid, { type: "user", uuid, text, images: images.map((i) => `data:${i.mediaType};base64,${i.data}`) });
  if (run.interrupted) {
    emit(sid, { type: "error", message: "Interrupted." });
    if (runs.get(sid) === run) { runs.delete(sid); send({ type: "idle", sid }); }
    return;
  }
  try {
    const host = await getHost(turn, at);
    if (run.interrupted) {
      emit(sid, { type: "error", message: "Interrupted." });
      if (runs.get(sid) === run) { runs.delete(sid); send({ type: "idle", sid }); }
      return;
    }
    host.title = title;
    host.chan.push(userMsg(text, images, uuid));
  } catch (err) {
    emit(sid, { type: "error", message: err instanceof Error ? err.message : String(err) });
    if (runs.get(sid) === run) {
      runs.delete(sid);
      send({ type: "idle", sid });
    }
  }
}
