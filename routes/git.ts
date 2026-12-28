// Git tools for the Files panel and the header: file history (log and diff) and switching the local branch.
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { readlink, realpath } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENT } from "../lib/agent-config.js";
import { external, runs } from "../lib/agent.js";
import { acpRuns } from "../lib/acp.js";
import { json, readJson, safeDir, trusted, type Route } from "../lib/http.js";
import { safePath } from "./files.js";

const PAGE = 50;
const MAX_DIFF = 200 * 1024;
const SHA = /^[0-9a-f]{40,64}$/;
const BANANA_DIR = realpathSync(join(dirname(fileURLToPath(import.meta.url)), ".."));

/** Run git in `cwd` with an argument array (never a shell). `timeout` 0 means no timeout. */
export function git(cwd: string, args: string[], timeout = 15_000): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((done) => {
    execFile("git", args, { cwd, maxBuffer: 64 << 20, timeout, env: { ...process.env, LC_ALL: "C" } }, (error, out, err) => {
      done({ ok: !error, out: out ?? "", err: (err || error?.message || "").trim() });
    });
  });
}

/** The top folder of the repository that holds `dir`, or null when it is not in one. */
export async function repoTop(dir: string): Promise<string | null> {
  const r = await git(dir, ["rev-parse", "--show-toplevel"]);
  const top = r.ok ? r.out.trim() : "";
  return top ? safeDir(top) : null;
}

type Commit = { sha: string; author: string; at: number; subject: string; add: number | null; del: number | null; path: string };

// `git log --follow -z --numstat` records: \x01<sha>\0<author>\0<at>\0<subject>\0\n<add>\t<del>\t<path>\0 (rename: old\0new\0).
function parseLog(out: string): Commit[] {
  const commits: Commit[] = [];
  for (const rec of out.split(/\x01(?=[0-9a-f]{40,64}\x00)/).slice(1)) {
    const [sha, author, at, subject, stat = "", ...extra] = rec.split("\0");
    const cols = stat.replace(/^\n/, "").split("\t");
    const add = cols[0] && cols[0] !== "-" ? Number(cols[0]) : null;
    const del = cols[1] && cols[1] !== "-" ? Number(cols[1]) : null;
    const path = [cols.slice(2).join("\t"), ...extra].filter(Boolean).pop() ?? "";
    commits.push({ sha, author, at: Number(at), subject, add, del, path });
  }
  return commits;
}

type Branch = { name: string; at: number; worktree: boolean };

async function branchList(top: string): Promise<Branch[] | null> {
  const r = await git(top, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:lstrip=2)%00%(committerdate:unix)%00%(worktreepath)", "refs/heads"]);
  if (!r.ok) return null;
  return Promise.all(r.out.split("\n").filter(Boolean).map(async (line) => {
    const [name, at, wt = ""] = line.split("\0");
    const path = wt ? await realpath(wt).catch(() => wt) : "";
    return { name, at: Number(at), worktree: !!path && path !== top };
  }));
}

// An agent is working in `top`: a live run's folder is there, or a busy external session's process works there.
async function busyAt(top: string): Promise<boolean> {
  const inside = (p: string) => p === top || p.startsWith(top + sep);
  for (const run of [...runs.values(), ...acpRuns.values()]) {
    const cwd = await realpath(run.cwd).catch(() => null);
    if (cwd && inside(cwd)) return true;
  }
  for (const ext of external.values()) {
    if (ext.status !== "busy") continue;
    for (const proc of ext.procs) {
      const cwd = await readlink(`/proc/${proc.pid}/cwd`).then((p) => realpath(p), () => null).catch(() => null);
      if (cwd && inside(cwd)) return true;
    }
  }
  return false;
}

async function blockedAt(top: string): Promise<"busy" | "self" | null> {
  if (top === BANANA_DIR) return "self";
  return (await busyAt(top)) ? "busy" : null;
}

export const routes: Route[] = [
  { method: "GET", match: "/git/log", handle: async (req, res, url) => {
    const root = await safeDir(url.searchParams.get("cwd"));
    const file = await safePath(root, url.searchParams.get("path"));
    const skipStr = url.searchParams.get("skip") ?? "0";
    if (!/^\d+$/.test(skipStr) || !Number.isSafeInteger(Number(skipStr))) return json(res, 400, { error: "Bad skip." });
    const skip = Number(skipStr);
    const top = await repoTop(dirname(file));
    if (!top) return json(res, 200, { commits: [], more: false, repo: false });
    const r = await git(top, ["--literal-pathspecs", "log", "--follow", "-z", "--numstat", "--no-ext-diff", "--no-textconv",
      "--format=%x01%H%x00%an%x00%at%x00%s", "-n", String(skip + PAGE + 1), "--", relative(top, file)]);
    if (!r.ok) return json(res, 400, { error: r.err });
    const all = parseLog(r.out);
    json(res, 200, { commits: all.slice(skip, skip + PAGE), more: all.length > skip + PAGE });
  } },
  { method: "GET", match: "/git/diff", handle: async (req, res, url) => {
    const root = await safeDir(url.searchParams.get("cwd"));
    const file = await safePath(root, url.searchParams.get("path"));
    const sha = url.searchParams.get("sha") ?? "", at = url.searchParams.get("at") ?? "";
    if (!SHA.test(sha)) return json(res, 400, { error: "Bad sha." });
    if (!at) return json(res, 400, { error: "Missing path." });
    const top = await repoTop(dirname(file));
    if (!top) return json(res, 400, { error: "Not a git repository." });
    const r = await git(top, ["--literal-pathspecs", "log", "--follow", "-n", "1", "--format=", "-p", "--no-ext-diff", "--no-textconv", sha, "--", at]);
    if (!r.ok) return json(res, 400, { error: r.err });
    const hunk = /^@@/m.exec(r.out);
    let patch = hunk ? r.out.slice(hunk.index) : "";
    const buf = Buffer.from(patch);
    const truncated = buf.length > MAX_DIFF;
    if (truncated) patch = buf.subarray(0, MAX_DIFF).toString("utf8");
    json(res, 200, { patch, truncated });
  } },
  { method: "GET", match: "/git/branches", handle: async (req, res, url) => {
    const dir = await safeDir(url.searchParams.get("cwd"));
    const top = await repoTop(dir);
    if (!top) return json(res, 400, { error: "Not a git repository." });
    const branches = await branchList(top);
    if (!branches) return json(res, 400, { error: "Not a git repository." });
    const cur = await git(top, ["branch", "--show-current"]);
    json(res, 200, {
      current: cur.ok && cur.out.trim() ? cur.out.trim() : null,
      blocked: await blockedAt(top),
      branches,
    });
  } },
  { method: "POST", match: "/git/switch", handle: async (req, res, url) => {
    if (!trusted(req, true)) return json(res, 403, { error: "Forbidden" });
    const { cwd, branch } = await readJson(req);
    const dir = await safeDir(cwd);
    const top = await repoTop(dir);
    if (!top) return json(res, 400, { error: "Not a git repository." });
    const branches = await branchList(top);
    if (!branches) return json(res, 400, { error: "Not a git repository." });
    if (typeof branch !== "string" || !branches.some((b) => b.name === branch)) return json(res, 400, { error: "Unknown branch." });
    const blocked = await blockedAt(top);
    if (blocked === "self") return json(res, 409, { error: `${AGENT.name} runs from this folder, so switching is off here.` });
    if (blocked === "busy") return json(res, 409, { error: "An agent is working in this folder. Wait for it to finish to switch branch." });
    const r = await git(top, ["switch", "--no-guess", branch], 0);
    if (!r.ok) return json(res, 409, { error: r.err });
    json(res, 200, { branch });
  } },
];
