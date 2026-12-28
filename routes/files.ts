// Folder picker (/dirs) and the Files panel: tree, file list for the fuzzy filter, viewer and saving edits.
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { HOME, json, readJson, safeDir, gitBranch, trusted, type Route } from "../lib/http.js";

// Same trust as /dirs: any path inside $HOME (symlinks resolved). `rel` may be relative to the session folder or absolute.
export async function safePath(root: string, rel: unknown): Promise<string> {
  if (typeof rel !== "string") throw new Error("Bad path.");
  const real = await realpath(resolve(root, rel));
  if (real !== HOME && !real.startsWith(HOME + sep)) throw new Error("Path must be inside your home directory.");
  return real;
}
const sh = (cmd: string, args: string[], cwd: string, input?: string) =>
  new Promise<string>((done) => {
    const p = execFile(cmd, args, { cwd, maxBuffer: 64 << 20, timeout: 15_000 }, (_err, out) => done(out ?? ""));
    if (input !== undefined) p.stdin?.end(input);
  });

// git status of the repo holding `dir`, cached briefly: path (relative to the repo top) → M | A | D | U(ntracked).
const statusCache = new Map<string, { at: number; top: string; files: Map<string, string>; dirs: Set<string> }>();
async function gitStatus(dir: string) {
  const top = (await sh("git", ["rev-parse", "--show-toplevel"], dir)).trim();
  if (!top) return null;
  const hit = statusCache.get(top);
  if (hit && Date.now() - hit.at < 3000) return hit;
  const parts = (await sh("git", ["status", "--porcelain=v1", "-z"], top)).split("\0");
  const files = new Map<string, string>(), dirs = new Set<string>();
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (e.length < 4) continue;
    const xy = e.slice(0, 2), path = e.slice(3).replace(/\/$/, "");
    if (xy[0] === "R" || xy[0] === "C") i++; // the next part is the old name
    files.set(path, xy === "??" ? "U" : xy.includes("A") ? "A" : xy.includes("D") ? "D" : "M");
    for (let j = path.indexOf("/"); j > 0; j = path.indexOf("/", j + 1)) dirs.add(path.slice(0, j));
    if (e.endsWith("/")) dirs.add(path); // untracked folder
  }
  const st = { at: Date.now(), top, files, dirs };
  statusCache.set(top, st);
  return st;
}

async function listDir(dir: string) {
  const entries = (await readdir(dir, { withFileTypes: true })).filter((e) => e.name !== ".git").slice(0, 5000);
  const st = await gitStatus(dir);
  const names = entries.map((e) => e.name);
  const ignored = new Set(st && names.length
    ? (await sh("git", ["check-ignore", "--stdin", "-z"], dir, names.join("\0") + "\0")).split("\0").filter(Boolean)
    : []);
  const rows = await Promise.all(entries.map(async (e) => {
      const isDir = e.isDirectory() || (e.isSymbolicLink() && (await stat(join(dir, e.name)).then((x) => x.isDirectory(), () => false)));
      const key = st ? relative(st.top, join(dir, e.name)) : "";
      const status = !st ? null : isDir ? (st.dirs.has(key) || st.files.get(key) === "U" ? "M" : null) : st.files.get(key) ?? null;
      return { name: e.name, dir: isDir, ignored: ignored.has(e.name), status };
    }));
  return rows.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
}

// Every file under `dir` for the fuzzy filter: git's view (tracked + untracked, minus ignored), else a capped walk.
const MAX_LIST = 100_000;
async function listFiles(dir: string) {
  if (await gitStatus(dir)) {
    const files = (await sh("git", ["ls-files", "-co", "--exclude-standard", "-z"], dir)).split("\0").filter(Boolean);
    return { files: [...new Set(files)].slice(0, MAX_LIST), truncated: files.length > MAX_LIST };
  }
  const files: string[] = [], queue = [""];
  while (queue.length && files.length < MAX_LIST) {
    const rel = queue.shift()!;
    for (const e of await readdir(join(dir, rel), { withFileTypes: true }).catch(() => [])) {
      if (e.name === ".git" || e.name === "node_modules") continue;
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) queue.push(p); else files.push(p);
    }
  }
  return { files: files.slice(0, MAX_LIST), truncated: files.length >= MAX_LIST };
}

const IMAGE_EXT: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".svg": "image/svg+xml", ".ico": "image/x-icon", ".avif": "image/avif", ".bmp": "image/bmp",
};
const MAX_VIEW = 1 << 20; // 1 MB
const revOf = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

async function readForView(path: string) {
  const s = await stat(path);
  if (!s.isFile()) throw new Error("Not a file.");
  if (IMAGE_EXT[extname(path).toLowerCase()]) return { image: true, size: s.size };
  if (s.size > MAX_VIEW) return { tooBig: true, size: s.size };
  const buf = await readFile(path);
  if (buf.subarray(0, 8000).includes(0)) return { binary: true, size: s.size };
  return { text: buf.toString("utf8"), size: s.size, rev: revOf(buf), utf8: isUtf8(buf) };
}

export const routes: Route[] = [
  { method: "GET", match: "/dirs", handle: async (req, res, url) => {
    const dir = await safeDir(url.searchParams.get("path") || HOME);
    const entries = await readdir(dir, { withFileTypes: true });
    json(res, 200, {
      path: dir,
      parent: dir === HOME ? null : dirname(dir),
      branch: await gitBranch(dir),
      dirs: entries.filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules")
        .map((e) => e.name).sort((a, b) => a.localeCompare(b)),
    });
  } },
  { method: "GET", match: /^\/files\//, handle: async (req, res, url) => {
    const root = await safeDir(url.searchParams.get("cwd"));
    const what = url.pathname.slice(7);
    if (what === "tree") json(res, 200, { entries: await listDir(await safeDir(await safePath(root, url.searchParams.get("path") ?? ""))) });
    else if (what === "list") json(res, 200, await listFiles(root));
    else if (what === "read") json(res, 200, await readForView(await safePath(root, url.searchParams.get("path"))));
    else if (what === "raw") { // images for the viewer; CSP so an SVG opened directly cannot run script on this origin
      const path = await safePath(root, url.searchParams.get("path"));
      const type = IMAGE_EXT[extname(path).toLowerCase()];
      if (!type) return json(res, 400, { error: "Not an image." });
      res.writeHead(200, { "content-type": type, "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        "x-content-type-options": "nosniff", "cache-control": "no-cache" }).end(await readFile(path));
    } else json(res, 404, { error: "Not found" });
  } },
  // Save an edit. `rev` is the version the edit started from: if the file changed since, nothing is written.
  { method: "PUT", match: "/files/write", handle: async (req, res, url) => {
    if (!trusted(req, true)) return json(res, 403, { error: "Forbidden" });
    const path = await safePath(await safeDir(url.searchParams.get("cwd")), url.searchParams.get("path"));
    req.setEncoding("utf8"); // readJson joins chunks as strings: a character split between two chunks would be corrupted
    const { text, rev } = await readJson(req, MAX_VIEW * 7); // JSON can escape one byte as six characters
    if (typeof text !== "string" || typeof rev !== "string") return json(res, 400, { error: "Body must be { text, rev }." });
    const buf = Buffer.from(text, "utf8");
    if (buf.length > MAX_VIEW) return json(res, 413, { error: "File is too big to save (limit 1 MB)." });
    const now = revOf(await readFile(path));
    if (now !== rev) return json(res, 409, { error: "This file changed on disk.", rev: now });
    await writeFile(path, buf); // in place, so the mode, owner and symlinks stay
    statusCache.clear();
    json(res, 200, { rev: revOf(buf), size: buf.length });
  } },
];
