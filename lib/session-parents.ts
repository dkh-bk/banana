// Which session sits under which: display only, one level. The file is shared with an external tool,
// which writes it with the same lock steps: keep both alike.
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { HOME } from "./http.js";

// by "owner": placed by hand, an external tool never changes it; its parent null keeps the session at the top level.
export type ParentEntry = { parent: string | null; by: "stn" | "owner"; at: number };
export type Parents = Record<string, ParentEntry>;

const LOCK_WAIT_MS = 1000, LOCK_DEAD_MS = 10_000;
const parentsFile = () => process.env.SESSION_PARENTS_FILE || join(HOME, ".local/share/claude-sessions/parents.json");

/** null: a file this version cannot read; it must be left alone. */
export function readParents(): Parents | null {
  try {
    const j = JSON.parse(readFileSync(parentsFile(), "utf8"));
    return j?.schema === 1 && j.parents && typeof j.parents === "object" && !Array.isArray(j.parents) ? j.parents : null;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? {} : null;
  }
}

function ancestors(id: string, parents: Parents): string[] {
  const seen: string[] = [];
  for (let p = parents[id]?.parent; p && !seen.includes(p); p = parents[p]?.parent) seen.push(p);
  return seen;
}

/** The topmost listed session above `id`. In a loop nobody is on top, so its members all stay at the top level. */
export function shownParent(id: string, parents: Parents, listed: Set<string>): string | null {
  const up = ancestors(id, parents);
  return up.includes(id) ? null : up.filter((p) => listed.has(p)).at(-1) ?? null;
}

// shortcut: two programs removing the same dead lock at the same instant can still lose one entry; use flock if it ever happens
function withLock(file: string, run: () => void): void {
  const lock = `${file}.lock`, end = Date.now() + LOCK_WAIT_MS;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  for (;;) {
    try { closeSync(openSync(lock, "wx", 0o600)); break; } catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err; }
    const made = statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
    if (made !== undefined && Date.now() - made > LOCK_DEAD_MS) { rmSync(lock, { force: true }); continue; }
    if (Date.now() > end) throw new Error("parents.json is locked");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
  try { run(); } finally { rmSync(lock, { force: true }); }
}

/** Put `id` under `parent`, or at the top level (null). Throws a message for the user when it cannot. */
export function nestUnder(id: string, parent: string | null, now: number): void {
  const file = parentsFile();
  withLock(file, () => {
    const parents = readParents();
    if (!parents) throw new Error("The nesting file cannot be read. It was left unchanged.");
    if (parent && ancestors(parent, parents).includes(id)) throw new Error("That session is already nested under this one.");
    // the picked parent as it is, even if it has one itself (archived or gone, or it would not be on offer): shownParent finds the top
    parents[id] = { parent, by: "owner", at: now };
    if (parent) for (const [kid, e] of Object.entries(parents)) if (e.parent === id) parents[kid] = { ...e, parent, at: now };
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ schema: 1, parents }, null, 2), { mode: 0o600 });
    renameSync(tmp, file);
  });
}
