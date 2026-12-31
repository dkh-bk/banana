// Which file edits an agent may make outside its session folder without a question:
// those in another worktree of the same repository.
import { execFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

// The file may not exist yet: resolve the links of its closest existing parent.
// null for a dangling link, which would be written wherever it points.
async function realTarget(path: string): Promise<string | null> {
  const rest: string[] = [];
  for (let dir = path; ; dir = dirname(dir)) {
    try {
      return join(await realpath(dir), ...rest);
    } catch {
      if (dir === dirname(dir) || await lstat(dir).then(() => true, () => false)) return null;
      rest.unshift(basename(dir));
    }
  }
}

async function worktrees(cwd: string): Promise<string[]> {
  const out = await new Promise<string>((done) =>
    execFile("git", ["-C", cwd, "worktree", "list", "--porcelain"], { timeout: 5_000 }, (err, stdout) => done(err ? "" : stdout)));
  const dirs = out.split("\n\n").filter((b) => b && !/^(bare|prunable)\b/m.test(b)).map((b) => b.match(/^worktree (.+)$/m)?.[1]);
  return (await Promise.all(dirs.map((d) => d && realpath(d).catch(() => null)))).filter((d): d is string => !!d);
}

export async function inSameRepoWorktree(cwd: string, paths: string[]): Promise<boolean> {
  if (!paths.length) return false;
  const [roots, targets] = await Promise.all([worktrees(cwd), Promise.all(paths.map((p) => realTarget(resolve(cwd, p))))]);
  return targets.every((t) => t && roots.some((r) => {
    // git's own files stay out: a hook written there runs as a command later
    return t.startsWith(r + sep) && !relative(r, t).split(sep).includes(".git");
  }));
}
