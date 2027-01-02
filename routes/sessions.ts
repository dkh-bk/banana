// Session list (sidebar), transcripts, and per-session actions (rename, fork, pin, archive, delete, open in app).
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { StringDecoder } from "node:string_decoder";
import { listSessions, getSessionMessages, getSessionInfo, renameSession, forkSession, archiveSession, deleteSession, tagSession } from "@anthropic-ai/claude-agent-sdk";
import { HOME, UUID, json, readJson, safeDir, cwdFromFile, type Route } from "../lib/http.js";
import { logTestSession } from "../lib/e2e-log.js";
import { MODES, MODELS, EFFORTS, runs, hosts, closeHost, sideChats, dropSideChatsOf, rewindAt, probe } from "../lib/agent.js";
import { isAcpId, splitAcpId, acpRuns, acpBackends, listAllAcpSessions, acpSessionCwd, loadAcpHistory, deleteAcpSession } from "../lib/acp.js";
import { goKey, goModels, GO_BLOCKED_DIRS, GO_DEFAULT_MODEL } from "../lib/go.js";
import { itemsFromClaude, itemsFromAcp, handoffMarkdown, handoffPrompt, type Env, type Item } from "../lib/handoff.js";
import { dropReviewsOf } from "./review.js";
import { reviewSessionIds } from "../lib/review.js";
import { nestUnder, readParents, shownParent } from "../lib/session-parents.js";

const isEnv = (v: unknown): v is Env => v === "claude" || v === "agy";

const inDir = (p: string, dir: string) => !!dir && (p === dir || p.startsWith(dir + sep));
const expandHome = (p: string, home: string) => (p === "~" ? home : p.startsWith("~/") ? join(home, p.slice(2)) : p);

export type SessionFilterContext = {
  home?: string;
  tmpDirs?: string[];
  cacheDir?: string;
  quickChatCwd?: string;
  keptQuick?: ReadonlySet<string>;
  scratchDir?: string;
  favorites?: ReadonlySet<string>;
  linked?: string;
};

export type SessionFilterItem = {
  id: string;
  cwd?: string;
  title?: string;
  live?: boolean;
};

// Hide temp/cache/agent-created sessions and empty drafts across all backends.
export function isHiddenSession(item: SessionFilterItem, ctx: SessionFilterContext = {}): boolean {
  if (ctx.linked && item.id === ctx.linked) return false;
  const home = ctx.home ?? HOME;
  const rawCwd = item.cwd?.trim();
  const norm = rawCwd ? resolve(expandHome(rawCwd, home)) : "";
  const quickChat = ctx.quickChatCwd ? resolve(expandHome(ctx.quickChatCwd, home)) : "";
  if (norm && quickChat && norm === quickChat) return !ctx.keptQuick?.has(item.id);
  if (!item.live && !(item.title ?? "").trim()) return true;
  if (!norm) return false;
  if (ctx.favorites?.has(norm) || (rawCwd && ctx.favorites?.has(rawCwd))) return false;
  const scratch = ctx.scratchDir ? resolve(expandHome(ctx.scratchDir, home)) : "";
  if (scratch && inDir(norm, scratch)) return false;
  if (norm.split(sep).includes(".agent-tmp")) return true;
  const tmpDirs = (ctx.tmpDirs ?? [tmpdir(), "/tmp", "/var/tmp"]).map((d) => resolve(d));
  if (tmpDirs.some((d) => inDir(norm, d))) return true;
  const cacheDir = resolve(ctx.cacheDir ?? (process.env.XDG_CACHE_HOME || join(home, ".cache")));
  if (inDir(norm, cacheDir)) return true;
  return false;
}

async function sendHandoff(
  res: Parameters<Route["handle"]>[1],
  opts: { id: string; source: Env; title: unknown; cwd: string; items: Item[] },
) {
  const count = opts.items.filter((i) => "role" in i).length;
  if (!count) return json(res, 422, { error: "The session has no messages yet." });
  const rawTitle = typeof opts.title === "string" ? opts.title.trim() : "";
  const title = rawTitle ? rawTitle.slice(0, 200) : "(untitled)";
  const native = opts.source === "claude" ? opts.id : splitAcpId(opts.id).native;
  const file = `.agent-tmp/handoff-${native.slice(0, 8)}.md`;
  const md = handoffMarkdown({ title, env: opts.source, id: opts.id, cwd: opts.cwd, at: new Date() }, opts.items);
  try {
    await mkdir(join(opts.cwd, ".agent-tmp"), { recursive: true });
    await writeFile(join(opts.cwd, file), md, "utf8");
  } catch (err) {
    return json(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
  json(res, 200, { file, prompt: handoffPrompt(file, opts.source), cwd: opts.cwd, count });
}

const truncStr = (s: string) => (s.length > 4000 ? s.slice(0, 3950) + `\n… (${s.length - 3950} more chars)` : s);
const slimToolResult = (b: any) => {
  if (typeof b.content === "string") {
    return b.content.length > 4000 ? { ...b, content: truncStr(b.content) } : b;
  }
  if (Array.isArray(b.content)) {
    return {
      ...b,
      content: b.content.map((x: any) =>
        x?.type === "image" ? { type: "image" }
        : x?.type === "text" && typeof x.text === "string" && x.text.length > 4000 ? { ...x, text: truncStr(x.text) }
        : x
      ),
    };
  }
  return b;
};

// A big transcript is mostly images and oversized tool results. Screenshots inside tool results are shown
// only as "[image]", user images become lazy URLs, and tool outputs > 4k chars are truncated server-side
// (matching the client display cap).
const slim = (msgs: any[], sid: string) => msgs.map((m) => {
  const c = m.message?.content;
  if (!Array.isArray(c) || !c.some((b: any) => b?.type === "image" || b?.type === "tool_result")) return m;
  return { ...m, message: { ...m.message, content: c.map((b: any, i: number) =>
    b?.type === "tool_result" ? slimToolResult(b)
    : b?.type === "image" && b.source?.type === "base64" && b.source.data?.length > 20_000 && m.uuid
      ? { type: "image", source: { type: "url", url: `/sessions/${sid}/image/${m.uuid}/${i}` } }
    : b) } };
});

// Stat-validated LRU cache for slimmed Claude transcripts (fast pagination & switching back and forth).
const MSG_CACHE_MAX = 20;

// Last real activity = newest entry "timestamp" in the transcript tail. The CLI appends bookkeeping lines
// (cost-state, mode, session-owner) to old transcripts without a timestamp, which bumps the file mtime.
const activityCache = new Map<string, { mtimeMs: number; size: number; at: number }>();
async function lastActivity(path: string | undefined, fallback: number): Promise<number> {
  if (!path) return fallback;
  try {
    const st = await stat(path);
    const hit = activityCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.at;
    const len = Math.min(st.size, 256 * 1024);
    const buf = Buffer.alloc(len);
    const fh = await open(path, "r");
    try { await fh.read(buf, 0, len, st.size - len); } finally { await fh.close(); }
    const all = buf.toString("utf8").match(/"timestamp":"[^"]+"/g);
    const at = all ? Date.parse(all[all.length - 1].slice(13, -1)) : NaN;
    const result = Number.isFinite(at) ? at : fallback;
    activityCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, at: result });
    return result;
  } catch { return fallback; }
}

// A session's backend (claude vs go) and the optional `Title:` first line live in the head of its
// transcript: read only as far as the first assistant line, cached by path + mtime + size.
const headCache = new Map<string, { mtimeMs: number; size: number; backend: "claude" | "go"; title?: string }>();

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((b: any) => (b?.type === "text" && typeof b.text === "string" ? b.text : "")).join("\n");
  return "";
}

async function readTranscriptHead(path: string): Promise<{ backend: "claude" | "go"; title?: string }> {
  const out: { backend: "claude" | "go"; title?: string } = { backend: "claude" };
  try {
    const st = await stat(path);
    const hit = headCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return { backend: hit.backend, title: hit.title };
    const fh = await open(path, "r");
    try {
      let buf = "";
      const chunk = Buffer.alloc(1 << 16), decoder = new StringDecoder("utf8");
      let sawUser = false;
      while (true) {
        const { bytesRead } = await fh.read(chunk, 0, chunk.length, null);
        if (bytesRead <= 0) break;
        buf += decoder.write(chunk.subarray(0, bytesRead));
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let m: any;
          try { m = JSON.parse(line); } catch { continue; }
          if (m?.type === "user" && !sawUser) {
            sawUser = true;
            const t = /^Title:\s*([^\n]+)/.exec(messageText(m?.message?.content))?.[1]?.trim();
            if (t) out.title = t;
          } else if (m?.type === "assistant" && typeof m?.message?.model === "string") {
            const model = m.message.model;
            out.backend = model === "<synthetic>" || model.startsWith("claude-") ? "claude" : "go";
            headCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, ...out });
            return out;
          }
        }
        if (buf.length > (8 << 20)) break; // shortcut: the first prompt is always near the head
      }
    } finally {
      await fh.close();
    }
    headCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, ...out });
  } catch { /* unreadable or deleted */ }
  return out;
}

// A session opened inside a git worktree is grouped under its main repo.
async function groupCwd(cwd: string): Promise<string> {
  try {
    const gitFile = join(cwd, ".git");
    if ((await stat(gitFile)).isFile()) {
      const text = await readFile(gitFile, "utf8");
      const m = /^gitdir:\s*(.+)$/m.exec(text);
      if (m) {
        const wt = m[1].trim().match(/^(.+)\.git\/worktrees\/[^/]+$/);
        if (wt) return wt[1].replace(/\/+$/, "");
      }
    }
  } catch { /* not a git worktree */ }
  const m = cwd.match(/^(.+)-wt\/[^/]+$/);
  if (m) {
    try {
      if ((await stat(m[1])).isDirectory()) return m[1];
    } catch { /* base repo missing */ }
  }
  return cwd;
}

async function sessionFilePaths(): Promise<Map<string, string>> {
  const root = join(HOME, ".claude", "projects");
  const map = new Map<string, string>();
  await Promise.all((await readdir(root).catch(() => [] as string[])).map(async (d) => {
    for (const f of await readdir(join(root, d)).catch(() => [] as string[])) if (f.endsWith(".jsonl")) map.set(f.slice(0, -6), join(root, d, f));
  }));
  return map;
}
const sessionFileCache = new Map<string, string>();
const msgCache = new Map<string, { mtimeMs: number; size: number; msgs: any[] }>();

async function statSessionFile(id: string): Promise<{ path: string; mtimeMs: number; size: number } | null> {
  const cachedPath = sessionFileCache.get(id);
  if (cachedPath) {
    try {
      const st = await stat(cachedPath);
      if (st.isFile()) return { path: cachedPath, mtimeMs: st.mtimeMs, size: st.size };
    } catch { sessionFileCache.delete(id); }
  }
  const root = join(HOME, ".claude", "projects");
  for (const d of await readdir(root).catch(() => [] as string[])) {
    const p = join(root, d, `${id}.jsonl`);
    try {
      const st = await stat(p);
      if (st.isFile()) {
        sessionFileCache.set(id, p);
        return { path: p, mtimeMs: st.mtimeMs, size: st.size };
      }
    } catch {}
  }
  return null;
}

// The PMS link a session mentions most for its task number (ActiveCollab form: <site>/projects/<id>/tasks/<number>).
async function findTaskUrl(id: string, number: string): Promise<string | null> {
  const file = await statSessionFile(id);
  if (!file) return null;
  const link = new RegExp(`https?://[\\w.:-]+(?:/[\\w-]+)*?/projects/\\d+/tasks/${number}(?!\\d)`, "g");
  const seen = new Map<string, number>();
  for await (const line of createInterface({ input: createReadStream(file.path), crlfDelay: Infinity }))
    for (const [url] of line.matchAll(link)) seen.set(url, (seen.get(url) ?? 0) + 1);
  return [...seen].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

async function getSlimMessages(id: string): Promise<any[]> {
  const st = await statSessionFile(id);
  if (st) {
    const hit = msgCache.get(id);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      msgCache.delete(id);
      msgCache.set(id, hit);
      return hit.msgs;
    }
  }
  const slimmed = slim(await getSessionMessages(id), id);
  if (st) {
    msgCache.delete(id);
    msgCache.set(id, { mtimeMs: st.mtimeMs, size: st.size, msgs: slimmed });
    while (msgCache.size > MSG_CACHE_MAX) {
      const oldest = msgCache.keys().next().value;
      if (oldest !== undefined) msgCache.delete(oldest);
      else break;
    }
  }
  return slimmed;
}

function isToolResultOnly(m: any): boolean {
  if (m?.type !== "user" || !Array.isArray(m.message?.content)) return false;
  return m.message.content.some((b: any) => b?.type === "tool_result")
    && !m.message.content.some((b: any) => b?.type === "text" || b?.type === "image");
}

// Images of recently opened transcripts are fetched in a burst: keep a tiny LRU for a moment.
const IMG_CACHE_MAX = 3;
const imgCache = new Map<string, { at: number; msgs: Promise<any[]> }>();
function getImgMessages(sid: string): Promise<any[]> {
  const now = Date.now();
  const hit = imgCache.get(sid);
  if (hit && now - hit.at <= 60_000) {
    imgCache.delete(sid);
    imgCache.set(sid, hit);
    return hit.msgs;
  }
  const msgs = getSessionMessages(sid);
  msgs.catch(() => { if (imgCache.get(sid)?.msgs === msgs) imgCache.delete(sid); });
  imgCache.delete(sid);
  imgCache.set(sid, { at: now, msgs });
  while (imgCache.size > IMG_CACHE_MAX) {
    const oldest = imgCache.keys().next().value;
    if (oldest !== undefined) imgCache.delete(oldest);
    else break;
  }
  return msgs;
}

function favoritesFile(): string {
  return process.env.FAVORITES_FILE || join(HOME, ".config", "claude-sdk-web", "favorites.json");
}

async function readFavorites(): Promise<string[]> {
  try {
    const data = JSON.parse(await readFile(favoritesFile(), "utf8"));
    if (data && typeof data === "object" && Array.isArray(data.folders)) {
      return [...new Set<string>(data.folders.filter((x: unknown): x is string => typeof x === "string" && x.length > 0))];
    }
  } catch {}
  return [];
}

async function writeFavorites(folders: string[]): Promise<void> {
  const file = favoritesFile();
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ folders }, null, 2) + "\n", "utf8");
}

function quickActionsFile(): string {
  return process.env.QUICK_ACTIONS_FILE || join(HOME, ".config", "claude-sdk-web", "quick-actions.json");
}

const isTextList = (x: unknown): x is string[] => Array.isArray(x) && x.every((t) => typeof t === "string");

async function readQuickActions(): Promise<string[]> {
  try {
    const { actions } = JSON.parse(await readFile(quickActionsFile(), "utf8"));
    if (isTextList(actions)) return actions;
  } catch {}
  return ["OK", "Review tiếp", "Duyệt"];
}

function scratchRoot(): string {
  return process.env.SCRATCH_DIR || join(HOME, ".local", "share", "banana", "scratch");
}

async function ensureScratchRoot(): Promise<string> {
  const dir = scratchRoot();
  const real = resolve(dir);
  // Outside home: skip creating it so safeDir rejects it with its own message.
  if (real !== HOME && !real.startsWith(HOME + sep)) return safeDir(dir);
  await mkdir(dir, { recursive: true });
  return safeDir(dir);
}

function quickChatDir(): string {
  return process.env.QUICK_CHAT_DIR || join(HOME, ".cache", "claude-sdk-app", "quick-chat");
}

async function ensureQuickChatCwd(): Promise<string> {
  const dir = quickChatDir();
  await mkdir(dir, { recursive: true });
  return safeDir(dir);
}

function quickChatKeptFile(): string {
  return process.env.QUICK_CHAT_KEPT_FILE || join(HOME, ".config", "claude-sdk-web", "quick-chat-kept.json");
}

async function readQuickChatKept(): Promise<Set<string>> {
  try {
    const data = JSON.parse(await readFile(quickChatKeptFile(), "utf8"));
    if (data && typeof data === "object" && Array.isArray(data.ids)) {
      return new Set<string>(data.ids.filter((x: unknown): x is string => typeof x === "string" && x.length > 0));
    }
  } catch {}
  return new Set<string>();
}

async function addQuickChatKept(sid: string): Promise<void> {
  const kept = await readQuickChatKept();
  kept.add(sid);
  const file = quickChatKeptFile();
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ ids: [...kept] }, null, 2) + "\n", "utf8");
}

export const routes: Route[] = [
  { method: "GET", match: "/sessions", handle: async (req, res, url) => {
    const [sessions, acpSessions, acpBackendsMeta, favorites, quickActions, quickChatCwd, keptQuick, goAvailable, goModelList, scratchDir] = await Promise.all([
      listSessions({ limit: 300 }), // all projects; grouped by cwd in the browser
      listAllAcpSessions(url.searchParams.has("acp")),
      acpBackends(),
      readFavorites(),
      readQuickActions(),
      ensureQuickChatCwd(),
      readQuickChatKept(),
      goKey().then((k) => !!k),
      goModels(),
      ensureScratchRoot().catch(() => ""),
    ]);
    // ?with=<id>: the session the page was opened on by a link, listed even when it is archived or past the limit
    const linked = url.searchParams.get("with") ?? "";
    if (UUID.test(linked) && !sessions.some((s) => s.sessionId === linked)) {
      const info = await getSessionInfo(linked);
      if (info) sessions.push(info);
    }
    await Promise.all(sessions.filter((s) => !s.cwd).map(async (s) => { s.cwd = (await cwdFromFile(s.sessionId)) ?? undefined; }));
    const paths = await sessionFilePaths();
    // Each file takes read buffers: a few at a time, or a cold list of 300 allocates hundreds of MB the process keeps.
    const queue = sessions.values();
    await Promise.all(Array.from({ length: 8 }, async () => { for (const s of queue) {
      const path = paths.get(s.sessionId);
      s.lastModified = await lastActivity(path, s.lastModified);
      if (path) {
        const head = await readTranscriptHead(path);
        (s as any).backend = head.backend;
        (s as any).headTitle = head.title;
      }
      (s as any).groupCwd = s.cwd ? await groupCwd(s.cwd) : undefined;
    } }));
    const backends = {
      ...acpBackendsMeta,
      go: { available: goAvailable, models: goModelList, blockedDirs: GO_BLOCKED_DIRS, defaultModel: GO_DEFAULT_MODEL },
    };
    const reviewSids = await reviewSessionIds();
    const filterCtx: SessionFilterContext = {
      home: HOME,
      quickChatCwd,
      keptQuick,
      scratchDir,
      favorites: new Set(favorites),
      linked,
    };
    const visible = (id: string, cwd?: string, title?: string, live = false) =>
      !reviewSids.has(id) && !sideChats.has(id) && !isHiddenSession({ id, cwd, title, live }, filterCtx);
    const listed = [
      // a brand-new session has no transcript yet for its first moments; list it from its run
      ...[...runs].filter(([id, r]) => visible(id, r.cwd, r.title, true) && !sessions.some((s) => s.sessionId === id)).map(([id, r]) => ({ id, backend: r.backend ?? "claude", pinned: false, title: r.title, lastModified: Date.now(), cwd: r.cwd, branch: null })),
      ...sessions.filter((s) => {
        const title = s.customTitle || (s as any).headTitle || s.summary;
        return s.cwd && (!s.archived || s.sessionId === linked) && visible(s.sessionId, s.cwd, title, runs.has(s.sessionId));
      }).map((s) => ({
        // the live host knows the backend before the transcript has an assistant line to sniff
        id: s.sessionId, backend: runs.get(s.sessionId)?.backend ?? hosts.get(s.sessionId)?.backend ?? (s as any).backend ?? "claude", pinned: s.tag === "pinned", title: s.customTitle || (s as any).headTitle || s.summary, lastModified: s.lastModified, cwd: s.cwd, branch: s.gitBranch && s.gitBranch !== "HEAD" ? s.gitBranch : null, groupCwd: (s as any).groupCwd, archived: !!s.archived,
      })),
      ...[...acpRuns].filter(([id, r]) => visible(id, r.cwd, r.title, true) && !acpSessions.some((s) => s.sid === id)).map(([id, r]) => ({
        id, backend: r.provider, pinned: false, title: r.title, lastModified: Date.now(), cwd: r.cwd, branch: null,
      })),
      ...acpSessions.filter((s) => s.cwd && visible(s.sid, s.cwd, s.title, acpRuns.has(s.sid))).map((s) => ({
        id: s.sid, backend: s.provider, pinned: false, title: s.title, lastModified: Date.parse(s.updatedAt) || 0, cwd: s.cwd, branch: null,
      })),
    ];
    // the sidebar shows one backend at a time, so only a parent of the same one counts
    const parents = readParents() ?? {}, sameBackend = new Map<string, Set<string>>();
    for (const s of listed) (sameBackend.get(s.backend) ?? sameBackend.set(s.backend, new Set()).get(s.backend)!).add(s.id);
    const inScratch = (p?: string) => !!scratchDir && !!p && (p === scratchDir || p.startsWith(scratchDir + sep));
    json(res, 200, {
      home: HOME,
      defaultCwd: process.cwd(),
      quickChatCwd,
      scratchDir,
      modes: MODES,
      models: MODELS,
      efforts: EFFORTS,
      backends,
      favorites,
      quickActions,
      sessions: listed.map((s) => ({
        ...s,
        groupCwd: inScratch(s.cwd) ? scratchDir : (s as any).groupCwd,
        parent: shownParent(s.id, parents, sameBackend.get(s.backend)!),
      })),
    });
  } },
  { method: "GET", match: /^\/sessions\/[0-9a-f-]{36}\/image\/[0-9a-f-]{36}\/\d+$/, handle: async (req, res, url) => {
    const [, , sid, , uuid, i] = url.pathname.split("/");
    const b = (await getImgMessages(sid)).find((m) => m.uuid === uuid)?.message?.content?.[+i];
    if (b?.type !== "image" || b.source?.type !== "base64") return json(res, 404, { error: "Image not found." });
    res.writeHead(200, { "content-type": b.source.media_type, "cache-control": "private, max-age=31536000, immutable" })
      .end(Buffer.from(b.source.data, "base64"));
  } },
  { method: "GET", match: /^\/sessions\/[0-9a-f-]{36}\/task$/, handle: async (_req, res, url) => {
    const number = url.searchParams.get("number") ?? "";
    if (!/^\d{1,9}$/.test(number)) return json(res, 400, { error: "Bad task number." });
    json(res, 200, { url: await findTaskUrl(url.pathname.split("/")[2], number) });
  } },
  { method: "GET", match: /^\/sessions\//, handle: async (req, res, url) => {
    const id = decodeURIComponent(url.pathname.slice(10));
    const limitParam = url.searchParams.get("limit");
    const beforeParam = url.searchParams.get("before");
    const afterParam = url.searchParams.get("after");
    const after = afterParam !== null ? Number(afterParam) : null;
    const paged = limitParam !== null;
    const limit = paged ? Math.max(1, Math.min(200, Number(limitParam) || 40)) : 0;
    const before = beforeParam !== null && beforeParam !== "" ? Number(beforeParam) : null;

    if (isAcpId(id)) {
      if (acpRuns.has(id)) return json(res, 409, { error: "This session is running a turn." });
      const rawCwd = acpSessionCwd(id) ?? url.searchParams.get("cwd");
      if (!rawCwd) return json(res, 404, { error: "Session not found." });
      const cwd = await safeDir(rawCwd);
      const { provider } = splitAcpId(id);
      const all = await loadAcpHistory(id, cwd);
      if (!paged) return json(res, 200, { backend: provider, events: all });
      const end = before != null && Number.isFinite(before) ? Math.max(0, Math.min(Math.floor(before), all.length)) : all.length;
      let start = Math.max(0, end - limit);
      while (start > 0 && (all[start] as { type?: string })?.type === "tool_result") start--;
      return json(res, 200, { backend: provider, events: all.slice(start, end), total: all.length, start, hasMore: start > 0 });
    }
    if (!UUID.test(id)) return json(res, 400, { error: "Bad session id." });
    const raw = await getSlimMessages(id);
    // Rewound but not continued yet: show the conversation as it will be on the next prompt.
    const at = !runs.has(id) && rewindAt.get(id), keep = at ? raw.findIndex((m) => m.uuid === at) : -1;
    const all = keep >= 0 ? raw.slice(0, keep + 1) : raw;
    if (after !== null) {
      const n = Number.isFinite(after) ? Math.max(0, Math.min(Math.floor(after), all.length)) : 0;
      return json(res, 200, { items: all.slice(n), total: all.length, start: n });
    }
    if (!paged) return json(res, 200, all);
    const end = before != null && Number.isFinite(before) ? Math.max(0, Math.min(Math.floor(before), all.length)) : all.length;
    let start = Math.max(0, end - limit);
    while (start > 0 && isToolResultOnly(all[start])) start--;
    json(res, 200, { items: all.slice(start, end), total: all.length, start, hasMore: start > 0 });
  } },
  { method: "POST", match: /^\/sessions\/agy(:|%3[Aa])[A-Za-z0-9_-]{6,80}\/[a-z]+$/, handle: async (req, res, url) => {
    const [, , rawId, action] = url.pathname.split("/");
    const id = decodeURIComponent(rawId);
    if (action === "open") {
      const body = await readJson(req);
      const rawCwd = acpSessionCwd(id) ?? (typeof body.cwd === "string" ? body.cwd : undefined);
      if (!rawCwd) return json(res, 404, { error: "Session not found." });
      const dir = await safeDir(rawCwd);
      if (body.app === "code") execFile("code", [dir], () => {});
      else if (body.app === "files") execFile("xdg-open", [dir], () => {});
      else if (body.app === "terminal") execFile("gnome-terminal", [`--working-directory=${dir}`], (err) => {
        if (err) execFile("x-terminal-emulator", [], { cwd: dir }, () => {});
      });
      else return json(res, 400, { error: "Bad app." });
      return json(res, 200, { ok: true });
    }
    if (action === "handoff") {
      const body = await readJson(req);
      if (!isEnv(body?.to)) return json(res, 400, { error: "Bad target." });
      const source = splitAcpId(id).provider;
      if (body.to === source) return json(res, 400, { error: "Bad target." });
      if (acpRuns.has(id)) return json(res, 409, { error: "This session is running a turn." });
      const rawCwd = acpSessionCwd(id) ?? (typeof body.cwd === "string" ? body.cwd : undefined);
      if (!rawCwd) return json(res, 404, { error: "Session not found." });
      let cwd: string;
      try {
        cwd = await safeDir(rawCwd);
      } catch (err) {
        return json(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      let events: any[];
      try {
        events = (await loadAcpHistory(id, cwd)) as any[];
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/not found|unknown session/i.test(msg)) return json(res, 404, { error: "Session not found." });
        return json(res, 500, { error: msg });
      }
      return sendHandoff(res, { id, source, title: body.title, cwd, items: itemsFromAcp(events) });
    }
    if (action !== "delete") return json(res, 400, { error: "Not supported on this backend." });
    if (acpRuns.has(id)) return json(res, 409, { error: "This session is running a turn." });
    try {
      await dropReviewsOf(id);
      await deleteAcpSession(id);
      return json(res, 200, { ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/not found|unknown session/i.test(msg)) return json(res, 404, { error: "Session not found." });
      return json(res, 500, { error: msg });
    }
  } },
  { method: "POST", match: /^\/sessions\/[0-9a-f-]{36}\/[a-z]+$/, handle: async (req, res, url) => {
    const [, , id, action] = url.pathname.split("/");
    if (runs.has(id) && ["rename", "archive", "delete", "pin", "rewind", "handoff"].includes(action))
      return json(res, 409, { error: "This session is running a turn." });
    const info = await getSessionInfo(id);
    if (!info) return json(res, 404, { error: "Session not found." });
    const body = await readJson(req);
    if (action === "rename") {
      const title = typeof body.title === "string" ? body.title.trim() : "";
      if (!title || title.length > 200) return json(res, 400, { error: "Bad title." });
      await renameSession(id, title);
    } else if (action === "fork") {
      const fork = await forkSession(id);
      logTestSession(fork.sessionId);
      return json(res, 200, fork);
    } else if (action === "rewind") {
      // Back to just before user message `uuid`: files (from the file checkpoints of that turn), the
      // conversation (cut on the next prompt, see rewindAt), or both. dryRun previews the file changes.
      const { uuid, code, convo, dryRun } = body;
      if (typeof uuid !== "string" || !UUID.test(uuid)) return json(res, 400, { error: "Bad message id." });
      const msgs = await getSessionMessages(id), i = msgs.findIndex((m) => m.uuid === uuid);
      if (i < 0 || msgs[i].type !== "user") return json(res, 404, { error: "Message not found." });
      const cwd = await safeDir(info.cwd || (await cwdFromFile(id)));
      const host = hosts.get(id);
      const files = code || dryRun
        ? host
          ? await host.q.rewindFiles(uuid, { dryRun: !!dryRun })
          : await probe({ cwd, resume: id, enableFileCheckpointing: true }, (q) => q.rewindFiles(uuid, { dryRun: !!dryRun }))
        : null;
      if (dryRun) return json(res, 200, { files });
      if (files && !files.canRewind) return json(res, 409, { error: files.error || "No code checkpoint for this message." });
      if (convo && i > 0) rewindAt.set(id, msgs[i - 1].uuid);
      return json(res, 200, { ok: true, files, fresh: !!convo && i === 0 }); // fresh: nothing left before it, start a new session
    } else if (action === "handoff") {
      if (!isEnv(body?.to)) return json(res, 400, { error: "Bad target." });
      if (body.to === "claude") return json(res, 400, { error: "Bad target." });
      let cwd: string;
      try {
        cwd = await safeDir(info.cwd || (await cwdFromFile(id)));
      } catch (err) {
        return json(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      const msgs = await getSessionMessages(id);
      return sendHandoff(res, { id, source: "claude", title: body.title, cwd, items: itemsFromClaude(msgs) });
    } else if (action === "archive") {
      closeHost(id);
      dropSideChatsOf(id);
      await dropReviewsOf(id);
      await archiveSession(id);
    } else if (action === "delete") {
      const closed = closeHost(id);
      dropSideChatsOf(id);
      await dropReviewsOf(id);
      await deleteSession(id);
      closed.then(() => deleteSession(id)).catch(() => {}); // a CLI that was live writes a last bit while it quits
    } else if (action === "pin") {
      await tagSession(id, body.pinned ? "pinned" : null);
    } else if (action === "nest") {
      const { parent } = body ?? {};
      if (parent !== null && (typeof parent !== "string" || !UUID.test(parent) || parent === id)) return json(res, 400, { error: "Bad parent session." });
      if (parent && !(await getSessionInfo(parent))) return json(res, 404, { error: "Parent session not found." });
      try { nestUnder(id, parent, Math.floor(Date.now() / 1000)); } catch (err) { return json(res, 409, { error: (err as Error).message }); }
    } else if (action === "open") {
      const dir = await safeDir(info.cwd || (await cwdFromFile(id)));
      if (body.app === "code") execFile("code", [dir], () => {});
      else if (body.app === "files") execFile("xdg-open", [dir], () => {});
      else if (body.app === "terminal") execFile("gnome-terminal", [`--working-directory=${dir}`], (err) => {
        if (err) execFile("x-terminal-emulator", [], { cwd: dir }, () => {}); // non-GNOME fallback
      });
      else return json(res, 400, { error: "Bad app." });
    } else {
      return json(res, 404, { error: "Not found" });
    }
    json(res, 200, { ok: true });
  } },
  { method: "POST", match: "/scratch", handle: async (req, res) => {
    let root: string;
    try {
      root = await ensureScratchRoot();
    } catch (err) {
      return json(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
    const d = new Date();
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    for (let i = 0; i < 5; i++) {
      const dir = join(root, `scratch-${date}-${randomBytes(3).toString("hex")}`);
      try {
        await mkdir(dir);
        return json(res, 200, { cwd: dir });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
          return json(res, 500, { error: err instanceof Error ? err.message : String(err) });
        }
      }
    }
    json(res, 500, { error: "Could not create a scratch folder." });
  } },
  { method: "POST", match: "/favorites", handle: async (req, res) => {
    let body: any;
    try {
      body = await readJson(req, 10_000);
    } catch {
      return json(res, 400, { error: "Invalid JSON." });
    }
    if (!body || typeof body !== "object" || typeof body.on !== "boolean") {
      return json(res, 400, { error: "Body must be { cwd: string, on: boolean }." });
    }
    if (typeof body.cwd !== "string" || !body.cwd) return json(res, 400, { error: "Missing folder." });
    const prev = await readFavorites();
    let favorites: string[];
    if (body.on) {
      let cwd: string;
      try {
        cwd = await safeDir(body.cwd);
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
      favorites = prev.includes(cwd) ? prev : [...prev, cwd];
    } else {
      // removing needs no check: the folder may have been deleted or moved since it was starred
      favorites = prev.filter((f) => f !== body.cwd);
    }
    await writeFavorites(favorites);
    json(res, 200, { favorites });
  } },
  { method: "POST", match: "/quick-actions", handle: async (req, res) => {
    const body: any = await readJson(req, 20_000).catch(() => null);
    if (!isTextList(body?.actions)) return json(res, 400, { error: "Body must be { actions: string[] }, 20 KB at most." });
    const quickActions = body.actions.map((t: string) => t.trim()).filter(Boolean);
    const file = quickActionsFile();
    try {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify({ actions: quickActions }, null, 2) + "\n", "utf8");
    } catch {
      return json(res, 500, { error: "Could not save the quick actions." });
    }
    json(res, 200, { quickActions });
  } },
  { method: "POST", match: "/quick-chat/keep", handle: async (req, res) => {
    let body: any;
    try {
      body = await readJson(req, 10_000);
    } catch {
      return json(res, 400, { error: "Invalid JSON." });
    }
    const sid = body?.sid;
    if (typeof sid !== "string" || (!UUID.test(sid) && !isAcpId(sid))) {
      return json(res, 400, { error: "Bad session id." });
    }
    await addQuickChatKept(sid);
    json(res, 200, { ok: true });
  } },
];
