// Review ("meeting") store and helpers: a reviewer's answer kept per host, the context file the reviewer reads,
// and the folder git diff. Must not import agent.ts or acp.ts (they import this module).
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { Item } from "./handoff.js";

const execFileAsync = promisify(execFile);

export type ReviewerEnv = "claude" | "agy" | "go";
export type Review = {
  id: string;
  host: string;
  reviewer: ReviewerEnv;
  sid: string;
  model?: string;
  ask: string;
  text: string;
  tools: { name: string; arg: string }[];
  status: "running" | "done" | "error" | "stopped";
  error?: string;
  startedAt: number;
  endedAt?: number;
  upto: number; // host message count covered
  full?: true; // asked with full access: may edit the project and run commands
};

export const reviewRuns = new Map<string, { host: string; id: string; reviewer: ReviewerEnv; cwd: string; full?: boolean; refused?: { step: string; at: number } }>(); // reviewer sid -> review; refused: the last step not allowed, and how much of the answer was there

// Without full access, the one place a reviewer may write: its own notes folder, only .md and .html (revised plans, mockups).
export const reviewerDir = (reviewer: ReviewerEnv) => join(".agent-tmp", "reviewer", reviewer);
export function reviewWritable(sid: string, path: unknown): boolean {
  const run = reviewRuns.get(sid);
  if (!run || typeof path !== "string" || !path) return false;
  // shortcut: lexical check only, a symlink inside the folder could point out; reviewers have no shell to make one
  const base = resolve(run.cwd, reviewerDir(run.reviewer));
  const target = resolve(run.cwd, path);
  return target.startsWith(base + sep) && /\.(md|html)$/i.test(target);
}

const byId = new Map<string, Review>();
const byHost = new Map<string, Review[]>();
const writes = new Map<string, Promise<void>>();

const storeDir = () => process.env.REVIEWS_DIR || join(homedir(), ".cache", "claude-sdk-app", "reviews");
const fileFor = (host: string) => join(storeDir(), host.replace(/:/g, "_") + ".json");

// Raw history index a review's card goes before: the shortest prefix whose items hold the `upto` messages it covered.
export function reviewAnchor(raw: any[], toItems: (raw: any[]) => Item[], upto: number): number {
  let lo = 0, hi = raw.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (toItems(raw.slice(0, mid)).filter((i) => "role" in i).length >= upto) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export function isReviewSid(sid: string): boolean {
  return reviewRuns.has(sid);
}
// Read on every tool call: the next ask to the same agent may have another access.
export const reviewFull = (sid: string): boolean => reviewRuns.get(sid)?.full === true;

function persist(host: string): Promise<void> {
  const prev = writes.get(host) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    const dir = storeDir();
    await mkdir(dir, { recursive: true });
    const file = fileFor(host);
    const tmp = `${file}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(byHost.get(host) ?? [], null, 2) + "\n", "utf8");
    await rename(tmp, file);
  });
  writes.set(host, next);
  return next;
}

export async function loadReviews(host: string): Promise<Review[]> {
  let list = byHost.get(host);
  if (!list) {
    try {
      const raw = JSON.parse(await readFile(fileFor(host), "utf8"));
      list = Array.isArray(raw) ? (raw as Review[]) : [];
      // first read in this process: a "running" review belonged to a server that has since stopped
      for (const r of list) if (r.status === "running") r.status = "stopped";
    } catch {
      list = [];
    }
    byHost.set(host, list);
    for (const r of list) byId.set(r.id, r);
  }
  return [...list];
}

export async function saveReview(r: Review): Promise<void> {
  let list = byHost.get(r.host);
  if (!list) await loadReviews(r.host);
  list = byHost.get(r.host)!;
  const i = list.findIndex((x) => x.id === r.id);
  if (i >= 0) list[i] = r;
  else list.push(r);
  byId.set(r.id, r);
  await persist(r.host);
}

export async function deleteReviews(host: string): Promise<void> {
  const list = await loadReviews(host);
  for (const r of list) byId.delete(r.id);
  byHost.set(host, []);
  writes.set(host, (writes.get(host) ?? Promise.resolve()).catch(() => {}).then(async () => {
    await rm(fileFor(host), { force: true });
  }));
  await writes.get(host);
}

export async function reviewSessionIds(): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const r of byId.values()) ids.add(r.sid);
  for (const f of await readdir(storeDir()).catch(() => [] as string[])) {
    if (!f.endsWith(".json")) continue;
    try {
      const raw = JSON.parse(await readFile(join(storeDir(), f), "utf8"));
      if (Array.isArray(raw)) for (const r of raw) if (r && typeof r.sid === "string") ids.add(r.sid);
    } catch { /* half-written or not ours */ }
  }
  return ids;
}

const ARG_KEYS = ["command", "file_path", "path", "pattern", "url", "query", "description"];
function toolArg(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  for (const k of ARG_KEYS) {
    const v = (input as Record<string, unknown>)[k];
    if (typeof v === "string" && v) return v.replace(/\s+/g, " ").trim().slice(0, 120);
  }
  return "";
}

export function reviewRefused(sid: string, step: string): void {
  const run = reviewRuns.get(sid);
  if (run) run.refused = { step, at: byId.get(run.id)?.text.length ?? 0 };
}

// Adds { review: id, host } to the event and folds it into the stored Review.
export function tagReview(sid: string, e: { type?: string; [k: string]: unknown }): object {
  const run = reviewRuns.get(sid);
  // emit() tags then calls send(), which tags again: fold each event once
  if (!run || e.review) return e;
  const tag = { review: run.id, host: run.host };
  const r = byId.get(run.id);
  if (!r || r.status !== "running") return { ...e, ...tag };
  // agy ends its turn as a success when a step is refused: nothing said since then means there is no answer
  if (e.type === "result" && e.subtype === "success" && !e.interrupted && !r.text.slice(run.refused?.at ?? 0).trim()) {
    const why = run.refused ? `: review only does not allow "${run.refused.step}". Ask again with Full access to allow it.` : ". Ask again.";
    e = { type: "error", message: `Stopped without an answer${why}` };
  }
  let dirty = false;
  if (e.type === "text" && typeof e.text === "string") {
    r.text += e.text;
  } else if (e.type === "tool") {
    r.tools.push({ name: String(e.name ?? "tool"), arg: toolArg(e.input) });
    dirty = true;
  } else if (e.type === "error") {
    r.status = "error";
    r.error = typeof e.message === "string" ? e.message : String(e.message ?? "Error");
    r.endedAt = Date.now();
    dirty = true;
  } else if (e.type === "result") {
    const subtype = String(e.subtype ?? "");
    if (e.interrupted || subtype === "cancelled") r.status = "stopped";
    else if (subtype === "success") r.status = "done";
    else {
      r.status = "error";
      r.error = `Turn ended: ${subtype || "error"}`;
    }
    r.endedAt = Date.now();
    dirty = true;
  }
  if (dirty) persist(r.host).catch(() => {});
  return { ...e, ...tag };
}

const MAX_PATCH = 200_000;

async function git(cwd: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], { maxBuffer: 20 * 1024 * 1024 });
    return { ok: true, out: stdout };
  } catch (err: any) {
    return { ok: false, out: typeof err?.stdout === "string" ? err.stdout : "" };
  }
}

export async function diffStat(cwd: string): Promise<{ files: number; add: number; del: number; patch: string } | null> {
  const top = await git(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (!top.ok || top.out.trim() !== "true") return null;
  const [num, patch, status] = await Promise.all([
    git(cwd, ["diff", "HEAD", "--numstat"]),
    git(cwd, ["diff", "HEAD"]),
    git(cwd, ["status", "--porcelain"]),
  ]);
  if (!num.ok) return null; // unborn HEAD
  let files = 0, add = 0, del = 0;
  for (const line of num.out.split("\n")) {
    if (!line.trim()) continue;
    const [a, d] = line.split("\t");
    files++;
    add += Number(a) || 0; // "-" for a binary file
    del += Number(d) || 0;
  }
  const untracked = status.out.split("\n").filter((l) => l.startsWith("?? ")).map((l) => l.slice(3).trim()).filter(Boolean);
  files += untracked.length;
  if (!files) return null;
  let p = patch.ok ? patch.out : "";
  if (untracked.length) {
    if (p && !p.endsWith("\n")) p += "\n";
    p += `Untracked files:\n${untracked.map((f) => `- ${f}`).join("\n")}\n`;
  }
  if (p.length > MAX_PATCH) p = p.slice(0, MAX_PATCH) + "\n[diff truncated]\n";
  return { files, add, del, patch: p };
}

function sliceFrom(items: Item[], from: number): Item[] {
  if (from <= 0) return items;
  let n = 0;
  for (let i = 0; i < items.length; i++) {
    if ("role" in items[i]) {
      if (n === from) return items.slice(i);
      n++;
    }
  }
  return [];
}

const pad2 = (n: number) => String(n).padStart(2, "0");
const stamp = (d: Date) =>
  `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

export async function reviewFile(o: { cwd: string; host: string; hostLabel: string; items: Item[]; from: number; diff: string | null }): Promise<string> {
  const native = o.host.replace(/^[^:]*:/, "");
  const file = `.agent-tmp/review-${native.slice(0, 8)}.md`;
  const items = sliceFrom(o.items, o.from);
  const count = items.filter((i) => "role" in i).length;
  const out = [
    `# Review context: ${o.hostLabel} session ${o.host}`,
    `Folder: ${o.cwd}`,
    `Exported: ${stamp(new Date())} · ${count} messages${o.from ? ` (from message ${o.from + 1})` : ""}`,
  ];
  let section: "user" | "assistant" | null = null;
  let inTools = false;
  for (const item of items) {
    if ("summary" in item) {
      out.push("", "## Summary of the earlier conversation", item.summary);
      section = null;
      inTools = false;
    } else if ("role" in item) {
      out.push("", item.role === "user" ? "## User" : "## Assistant", item.text);
      section = item.role;
      inTools = false;
    } else {
      if (section !== "assistant") {
        out.push("", "## Assistant");
        section = "assistant";
      } else if (!inTools) {
        out.push("");
      }
      out.push(`- Tool: ${item.tool}${item.arg ? ` ${item.arg}` : ""}${item.error ? " -> error" : ""}`);
      inTools = true;
    }
  }
  out.push("", "## git diff");
  if (o.diff) out.push("```diff", o.diff.replace(/\n$/, ""), "```");
  else out.push("(no uncommitted changes)");
  await mkdir(join(o.cwd, ".agent-tmp"), { recursive: true });
  await writeFile(join(o.cwd, file), out.join("\n") + "\n", "utf8");
  return file;
}

export function reviewPrompt(o: { file: string; ask: string; hostLabel: string; followUp: boolean; reviewer: ReviewerEnv; full?: boolean }): string {
  if (o.full) {
    const intro = o.followUp
      ? `You have full access for this request. Read \`${o.file}\` again: it holds the new messages since your last turn and the current git diff.`
      : `You are helping in another agent's session (${o.hostLabel}), with full access. Read \`${o.file}\`: it holds the conversation so far and the current git diff.`;
    // agy runs commands in a read-only sandbox until it asks to leave it; the app grants that ask
    const sandbox = o.reviewer === "agy" ? " Your command sandbox is read-only: run a command that writes with BypassSandbox set to true, it is approved automatically." : "";
    return `${intro} You may edit files and run commands in this folder.${sandbox} Keep changes that are already there. Do not commit, push, deploy or change anything outside this folder unless the request asks for it. End with the files you changed and what you checked. The request: ${o.ask}`;
  }
  if (o.followUp) return `This request is review only: do not edit the project's files or run commands that change anything; you may write .md or .html files only under \`${reviewerDir(o.reviewer)}/\`. Read \`${o.file}\` again: it holds the new messages since your last review and the current git diff. Then answer: ${o.ask}`;
  return `You are reviewing another agent's work (${o.hostLabel}). Do not edit the project's files or run commands that change anything. You may write .md or .html files only under \`${reviewerDir(o.reviewer)}/\` (for example a revised copy of a plan or mockup); say which files you wrote. Read \`${o.file}\`: it holds the conversation so far and the current git diff. Then answer: ${o.ask}`;
}
