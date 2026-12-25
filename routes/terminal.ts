// Embedded terminal: node-pty shells over a WebSocket.
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { spawn as ptySpawn, type IPty } from "node-pty";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { UUID, json, safeDir, trusted, type Route } from "../lib/http.js";

// A shell outlives its page: after the socket drops it keeps running for TERM_GRACE, and the page
// that comes back (reload, other device) gets the recent output replayed before live output.
// TERMINAL=off turns it off when the page is reached through PUBLIC_HOST (localhost keeps it).
const TERM_GRACE = 10 * 60_000, TERM_BUF = 256 * 1024, TERM_MAX = 20;
type Term = { id: string; cwd: string; pty: IPty; buf: string; ws: WebSocket | null; timer?: NodeJS.Timeout; started: number };
const terms = new Map<string, Term>();
const termEnabled = (req: IncomingMessage) =>
  !(process.env.TERMINAL === "off" && process.env.PUBLIC_HOST && req.headers.host === process.env.PUBLIC_HOST);
const termSend = (t: Term, msg: unknown) => { if (t.ws?.readyState === 1) t.ws.send(JSON.stringify(msg)); };

// Bash gets a short prompt (folder name only, the tab already shows it) so the panel's narrow width
// is left for the command: an rcfile that loads ~/.bashrc first, then overrides PS1.
const SHELL = process.env.SHELL || "/bin/bash";
const BASH_RC = join(tmpdir(), "claude-sdk-term.bashrc");
writeFileSync(BASH_RC, `[ -f ~/.bashrc ] && . ~/.bashrc\nPS1='\\[\\e[1;34m\\]\\W\\[\\e[0m\\]\\$ '\n`);
const shellArgs = /(^|\/)bash$/.test(SHELL) ? ["--rcfile", BASH_RC] : [];

function newTerm(id: string, cwd: string, cols: number, rows: number): Term {
  const env = { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" } as Record<string, string>;
  delete env.PORT;
  const pty = ptySpawn(SHELL, shellArgs, { name: "xterm-256color", cwd, env, cols, rows });
  const t: Term = { id, cwd, pty, buf: "", ws: null, started: Date.now() };
  pty.onData((d) => {
    t.buf += d;
    if (t.buf.length > TERM_BUF) { const cut = t.buf.indexOf("\n", t.buf.length - TERM_BUF); t.buf = t.buf.slice(cut < 0 ? t.buf.length - TERM_BUF : cut + 1); }
    termSend(t, { o: d });
  });
  pty.onExit(({ exitCode }) => { termSend(t, { x: exitCode }); clearTimeout(t.timer); terms.delete(id); t.ws?.close(1000); });
  terms.set(id, t);
  return t;
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
async function onTermSocket(req: IncomingMessage, ws: WebSocket) {
  const q = new URL(req.url ?? "/", "http://x").searchParams;
  const id = q.get("id") ?? "", size = (k: string, d: number) => Math.max(2, Math.min(1000, Number(q.get(k)) || d));
  let t = terms.get(id);
  if (!t) {
    if (!q.get("new") || !UUID.test(id)) return ws.close(4404, "No such terminal");
    if (terms.size >= TERM_MAX) return ws.close(4429, "Too many terminals");
    let cwd: string;
    try { cwd = await safeDir(q.get("cwd")); } catch (err) { return ws.close(4400, err instanceof Error ? err.message : "Bad folder"); }
    t = newTerm(id, cwd, size("cols", 80), size("rows", 24));
  }
  const term = t;
  clearTimeout(term.timer);
  term.ws?.close(4409, "Opened elsewhere"); // one page drives a shell at a time
  term.ws = ws;
  if (term.buf) ws.send(JSON.stringify({ o: term.buf, replay: true }));
  ws.on("message", (raw) => {
    let m: { i?: unknown; r?: unknown; k?: unknown };
    try { m = JSON.parse(String(raw)); } catch { return; }
    if (typeof m.i === "string") term.pty.write(m.i);
    else if (Array.isArray(m.r)) { const [c, r] = m.r.map(Number); if (c >= 2 && r >= 2 && c <= 1000 && r <= 1000) term.pty.resize(c, r); }
    else if (m.k) term.pty.kill();
  });
  ws.on("close", () => {
    if (term.ws !== ws) return;
    term.ws = null;
    if (terms.has(term.id)) term.timer = setTimeout(() => term.pty.kill(), TERM_GRACE);
  });
}

export const routes: Route[] = [
  { method: "GET", match: "/terms", handle: async (req, res, url) => {
    if (!termEnabled(req)) return json(res, 200, { enabled: false, terms: [] });
    json(res, 200, { enabled: true, terms: [...terms.values()].sort((a, b) => a.started - b.started).map((t) => ({ id: t.id, cwd: t.cwd, attached: !!t.ws })) });
  } },
];

/** server.on("upgrade") hands every WebSocket request here. */
export function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
  const path = new URL(req.url ?? "/", "http://x").pathname;
  if (path !== "/term" || !trusted(req, true) || !termEnabled(req)) { socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"); return; }
  wss.handleUpgrade(req, socket, head, (ws) => { onTermSocket(req, ws).catch(() => ws.close(1011)); });
}
