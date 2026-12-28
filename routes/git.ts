// Git tools for the Files panel: file history (log and diff).
import { execFile } from "node:child_process";
import { dirname, relative } from "node:path";
import { json, safeDir, type Route } from "../lib/http.js";
import { safePath } from "./files.js";

const PAGE = 50;
const MAX_DIFF = 200 * 1024;
const SHA = /^[0-9a-f]{40,64}$/;

/** Run git in `cwd` with an argument array (never a shell). `timeout` 0 means no timeout. */
export function git(cwd: string, args: string[], timeout = 15_000): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((done) => {
    execFile("git", args, { cwd, maxBuffer: 64 << 20, timeout }, (error, out, err) => {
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
];
