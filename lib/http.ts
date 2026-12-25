// Shared HTTP helpers and the folder sandbox used by every route module.
import type { IncomingMessage, ServerResponse } from "node:http";
import { readdir, realpath, stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { createReadStream } from "node:fs";
import { gzipSync } from "node:zlib";

export const PORT = Number(process.env.PORT ?? 3000);
export const HOME = homedir();
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A route module exports `routes: Route[]`; server.ts tries them in order. `match` is an exact path, a RegExp or a test. */
export type Route = {
  method: "GET" | "POST" | "PUT";
  match: string | RegExp | ((path: string) => boolean);
  handle: (req: IncomingMessage, res: ServerResponse, url: URL) => unknown;
};

// The browser picks the working folder, so only accept real directories inside $HOME (symlinks resolved).
export async function safeDir(p: unknown): Promise<string> {
  if (typeof p !== "string" || !p) throw new Error("Missing folder.");
  const real = await realpath(p);
  if (real !== HOME && !real.startsWith(HOME + sep)) throw new Error("Folder must be inside your home directory.");
  if (!(await stat(real)).isDirectory()) throw new Error("Not a folder.");
  return real;
}

// listSessions() reads only the head of each file, so a first message with a big pasted image hides its cwd.
// Scan that session's file for the first "cwd" instead (only runs for those few sessions).
export async function cwdFromFile(id: string): Promise<string | null> {
  const root = join(HOME, ".claude", "projects");
  for (const d of await readdir(root).catch(() => [])) {
    try {
      for await (const chunk of createReadStream(join(root, d, `${id}.jsonl`), { encoding: "utf8", highWaterMark: 1 << 20 })) {
        const m = /"cwd":("(?:[^"\\]|\\.)*")/.exec(chunk);
        if (m) return JSON.parse(m[1]);
      }
    } catch {} // not in this project folder
  }
  return null;
}

export const gitBranch = (dir: string) =>
  new Promise<string | null>((resolve) =>
    execFile("git", ["-C", dir, "branch", "--show-current"], (err, out) => resolve(err ? null : out.trim() || null)));

export async function readJson(req: IncomingMessage, max = 1_000_000): Promise<any> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > max) throw new Error("Body too large");
  }
  return JSON.parse(body || "{}");
}

export function json(res: ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data);
  const accept = String((res as any).req?.headers?.["accept-encoding"] ?? "");
  if (body.length > 4096 && /\bgzip\b/.test(accept)) {
    res.writeHead(status, {
      "content-type": "application/json",
      "content-encoding": "gzip",
      vary: "accept-encoding",
    }).end(gzipSync(body));
    return;
  }
  res.writeHead(status, { "content-type": "application/json" }).end(body);
}

// Block DNS rebinding and cross-site requests from other pages in your browser.
// PUBLIC_HOST: the Cloudflare Tunnel hostname; Cloudflare Access must guard it (Access JWT is also verified in lib/cfaccess.ts).
export function trusted(req: IncomingMessage, needOrigin = false): boolean {
  const allowed = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];
  const origins = allowed.map((h) => `http://${h}`);
  if (process.env.PUBLIC_HOST) { allowed.push(process.env.PUBLIC_HOST); origins.push(`https://${process.env.PUBLIC_HOST}`); }
  const origin = req.headers.origin;
  if (!allowed.includes(req.headers.host ?? "")) return false;
  return origin ? origins.includes(origin) : !needOrigin;
}
