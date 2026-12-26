// Live events, prompts, permission answers, interrupt, plan usage and context fill.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { getSessionInfo, type SDKControlGetContextUsageResponse } from "@anthropic-ai/claude-agent-sdk";
import { HOME, UUID, json, readJson, safeDir, cwdFromFile, type Route } from "../lib/http.js";
import { logTestSession } from "../lib/e2e-log.js";
import { MODES, MODELS, EFFORTS, runs, hosts, clients, pending, external, goSessions, externalSessions, takeOver, sideChats, checkImages, runTurn, enqueue, cancelQueued, interrupt, probe, planUsage, contextOf, commandsOf, CLI_SETTING_SOURCES } from "../lib/agent.js";
import {
  PROVIDERS,
  isAcpId,
  splitAcpId,
  acpRuns,
  newAcpSession,
  runAcpTurn,
  enqueueAcp,
  cancelQueuedAcp,
  interruptAcp,
  acpCommands,
  acpContext,
} from "../lib/acp.js";
import { goKey, goModels, goBlocked, GO_BLOCKED_ERROR } from "../lib/go.js";

const ACP_TOKEN = /^[A-Za-z0-9._\/:-]{1,100}$/;

const execFileAsync = promisify(execFile);

type AgyRow = {
  group: string;
  window: "5h" | "week";
  remaining: number;
  resetsAt: string;
};

let agyCache: { at: number; data: { rows: AgyRow[] } } | null = null;
let agyInFlight: Promise<{ rows: AgyRow[] }> | null = null;

async function executeAgy(): Promise<string> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.SSH_CONNECTION;
  delete env.SSH_CLIENT;
  delete env.SSH_TTY;
  if (!env.DBUS_SESSION_BUS_ADDRESS && typeof process.getuid === "function") {
    env.DBUS_SESSION_BUS_ADDRESS = `unix:path=/run/user/${process.getuid()}/bus`;
  }
  const opts = { timeout: 60_000, env, cwd: HOME };
  try {
    const { stdout } = await execFileAsync("agy", ["-p", "/usage"], opts);
    return stdout;
  } catch (err: any) {
    if (err?.code === "ENOENT") {
      const fallback = join(HOME, ".local/bin/agy");
      const { stdout } = await execFileAsync(fallback, ["-p", "/usage"], opts);
      return stdout;
    }
    throw err;
  }
}

async function fetchAgyUsage(): Promise<{ rows: AgyRow[] }> {
  const stdout = await executeAgy();
  const rows: AgyRow[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const cols = line.split("\t");
    if (cols.length !== 4) continue;
    if (!cols[2].includes("%")) continue;
    const col2 = cols[1];
    let window: "5h" | "week" | null = null;
    if (/five hour/i.test(col2)) window = "5h";
    else if (/weekly/i.test(col2)) window = "week";
    if (!window) continue;
    const remaining = parseInt(cols[2].replace(/%/g, "").trim(), 10);
    if (Number.isNaN(remaining)) continue;
    rows.push({
      group: cols[0].trim(),
      window,
      remaining,
      resetsAt: cols[3].trim(),
    });
  }
  const rank = (g: string) => /argon/i.test(g) ? 2 : /claude|gpt/i.test(g) ? 1 : /gemini/i.test(g) ? 0 : 3;
  rows.sort((a, b) => rank(a.group) - rank(b.group));
  return { rows };
}

// Slash commands per folder; starting a CLI to ask takes a second or two, so keep the answer a while.
const commandCache = new Map<string, { at: number; list: Promise<unknown> }>();

// Context fill cache for idle Claude sessions (avoids spawning CLI probes repeatedly when switching sessions).
const CONTEXT_CACHE_TTL_MS = 60_000;
const CONTEXT_CACHE_MAX = 30;
const contextCache = new Map<string, { at: number; data: unknown }>();
const contextInFlight = new Map<string, Promise<unknown>>();
function invalidateContext(sid: string) {
  const prefix = sid + ":";
  for (const k of [...contextCache.keys()]) if (k.startsWith(prefix)) contextCache.delete(k);
}
function setContextCache(key: string, data: unknown) {
  contextCache.delete(key);
  contextCache.set(key, { at: Date.now(), data });
  while (contextCache.size > CONTEXT_CACHE_MAX) {
    const oldest = contextCache.keys().next().value;
    if (oldest !== undefined) contextCache.delete(oldest);
    else break;
  }
}

function trimFullContext(c: SDKControlGetContextUsageResponse) {
  return {
    pct: c.percentage,
    used: c.totalTokens,
    max: c.rawMaxTokens,
    model: c.model,
    // Sent by the CLI but missing from the SDK types: "model-default" means auto, anything else is an explicit window.
    compactAuto: (c as { autocompactSource?: string }).autocompactSource === "model-default",
    categories: (c.categories ?? []).map(({ id, name, tokens, kind }) => ({ id, name, tokens, kind })),
    memoryFiles: (c.memoryFiles ?? []).map(({ path, type, tokens }) => ({ path, type, tokens })),
    mcpTools: (c.mcpTools ?? []).map(({ name, serverName, tokens, isLoaded }) => ({ name, serverName, tokens, isLoaded })),
    agents: (c.agents ?? []).map(({ agentType, source, tokens }) => ({ name: agentType, source, tokens })),
    skills: (c.skills?.skillFrontmatter ?? []).map(({ name, source, tokens }) => ({ name, source, tokens })),
  };
}

export const routes: Route[] = [
  { method: "GET", match: "/events", handle: async (req, res, url) => {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    // hello → every running turn so far (incl. open permission prompts) → synced, then live events.
    const lines = [
      { type: "hello" },
      ...[...runs.entries()].filter(([sid]) => !sideChats.has(sid)).flatMap(([, r]) => r.events),
      ...[...acpRuns.values()].flatMap((r) => r.events),
      { type: "external", sessions: externalSessions(), go: Object.fromEntries(goSessions) },
      { type: "synced" },
    ];
    res.write(lines.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""));
    clients.add(res);
    // Keepalive: proxies (Cloudflare) drop a silent stream after ~100 s; the client also uses it as a
    // heartbeat to spot a half-open connection and reconnect.
    const ping = setInterval(() => res.write(`data: {"type":"ping"}\n\n`), 25_000);
    req.on("close", () => { clearInterval(ping); clients.delete(res); });
  } },
  { method: "POST", match: "/prompt", handle: async (req, res, url) => {
    const { text = "", images: rawImages, sessionId, isNew, cwd, model, effort, mode, backend = "claude", sideOf } = await readJson(req, 80_000_000);
    const images = checkImages(rawImages);
    if (typeof text !== "string" || (!text.trim() && !images.length)) return json(res, 400, { error: "Empty prompt." });

    const existingAcp = typeof sessionId === "string" && isAcpId(sessionId);
    const newAcp = !!isNew && backend === "agy";
    if (!existingAcp && backend !== "claude" && backend !== "agy" && backend !== "go") {
      return json(res, 400, { error: "Bad backend." });
    }
    if (sideOf !== undefined) {
      if (existingAcp || newAcp || (typeof sideOf === "string" && /^agy:/.test(sideOf))) {
        return json(res, 400, { error: "Not supported on this backend." });
      }
      if (typeof sideOf !== "string" || !UUID.test(sideOf)) return json(res, 400, { error: "Bad session id." });
    }

    if (existingAcp || newAcp) {
      if (mode !== undefined && mode !== "" && (typeof mode !== "string" || !ACP_TOKEN.test(mode))) {
        return json(res, 400, { error: "Bad permission mode." });
      }
      if (model !== undefined && model !== "" && (typeof model !== "string" || !ACP_TOKEN.test(model))) {
        return json(res, 400, { error: "Bad model." });
      }
      const dir = await safeDir(cwd);
      const trimmed = text.trim();
      const title = trimmed.slice(0, 80) || "(image)";
      const acpModel = model || undefined;
      const acpMode = mode || undefined;

      if (existingAcp) {
        const { provider } = splitAcpId(sessionId);
        if (acpRuns.has(sessionId)) {
          enqueueAcp(sessionId, trimmed, images);
          return json(res, 202, { ok: true, queued: true });
        }
        runAcpTurn({
          sid: sessionId,
          isNew: false,
          text: trimmed,
          images,
          title,
          cwd: dir,
          model: acpModel,
          mode: acpMode,
        });
        return json(res, 202, { ok: true });
      }

      const provider = backend as "agy";
      try {
        const created = await newAcpSession(provider, dir, acpModel, acpMode);
        json(res, 202, { ok: true, sessionId: created.sid });
        const clientId = typeof sessionId === "string" && UUID.test(sessionId) ? sessionId : undefined;
        setImmediate(() => {
          runAcpTurn({
            sid: created.sid,
            isNew: true,
            text: trimmed,
            images,
            title,
            cwd: dir,
            model: acpModel ?? created.currentModel,
            mode: acpMode ?? created.currentMode,
            clientId,
          });
        });
        return;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const cfg = PROVIDERS[provider];
        // Not 502: Cloudflare swaps an origin 502 for its own HTML page and the error text is lost.
        return json(res, 500, { error: `${cfg.label}: ${msg}` });
      }
    }

    const isGo = backend === "go";
    if (isGo) {
      const dir = await safeDir(cwd);
      if (goBlocked(dir)) return json(res, 403, { error: GO_BLOCKED_ERROR });
      if (!(await goKey())) return json(res, 400, { error: "Go is not set up." });
    }
    if (!MODES.includes(mode)) return json(res, 400, { error: "Bad permission mode." });
    if (model && (isGo ? !(await goModels()).includes(model) : !MODELS.includes(model))) return json(res, 400, { error: "Bad model." });
    if (effort && !EFFORTS.includes(effort)) return json(res, 400, { error: "Bad effort." });
    const dir = await safeDir(cwd);
    if (typeof sessionId !== "string" || !UUID.test(sessionId)) return json(res, 400, { error: "Bad session id." });
    if (sideOf !== undefined) {
      if (!isNew) {
        const sc = sideChats.get(sessionId);
        if (!sc || sc.closed || sc.ended || sc.from !== sideOf || !hosts.has(sessionId)) {
          return json(res, 410, { error: "This side chat has ended." });
        }
      }
      if (runs.has(sessionId)) {
        enqueue(sessionId, text.trim(), images);
        return json(res, 202, { ok: true, queued: true });
      }
      invalidateContext(sessionId);
      const title = text.trim().slice(0, 40) || "(image)";
      if (isNew) sideChats.set(sessionId, { sid: sessionId, from: sideOf, cwd: dir, title, log: [], seq: 0, closed: false });
      runTurn({
        sid: sessionId,
        isNew: !!isNew,
        text: text.trim(),
        images,
        title,
        cwd: sideChats.get(sessionId)!.cwd,
        backend: isGo ? "go" : undefined,
        model: model || undefined,
        effort: effort || undefined,
        mode,
        side: { from: sideOf },
      });
      return json(res, 202, { ok: true });
    }
    if (runs.has(sessionId)) {
      enqueue(sessionId, text.trim(), images);
      return json(res, 202, { ok: true, queued: true });
    }
    if (external.has(sessionId)) return json(res, 409, { error: "This session is open elsewhere (CLI / another app). Take it over or close it there first." });
    if (!isNew && !(await getSessionInfo(sessionId))) return json(res, 404, { error: "Session not found." });
    if (isNew) logTestSession(sessionId);
    invalidateContext(sessionId);
    runTurn({
      sid: sessionId,
      isNew: !!isNew,
      text: text.trim(),
      images,
      title: text.trim().slice(0, 80) || "(image)",
      cwd: dir,
      backend: isGo ? "go" : undefined,
      model: model || undefined,
      effort: effort || undefined,
      mode,
    });
    json(res, 202, { ok: true });
  } },
  { method: "POST", match: "/permission", handle: async (req, res, url) => {
    const { id, answer } = await readJson(req);
    pending.get(id)?.answer(answer);
    json(res, 200, { ok: true });
  } },
  { method: "POST", match: "/interrupt", handle: async (req, res, url) => {
    const { sid } = await readJson(req);
    const acp = typeof sid === "string" && isAcpId(sid);
    // running: false tells a client that missed the turn's end (dropped stream) to drop its stale busy state.
    const running = acp ? acpRuns.has(sid) : runs.has(sid);
    if (acp) interruptAcp(sid);
    else interrupt(sid);
    json(res, 200, { ok: true, running });
  } },
  { method: "POST", match: "/takeover", handle: async (req, res, url) => {
    const { sid } = await readJson(req);
    if (typeof sid !== "string") return json(res, 400, { error: "Bad session id." });
    const r = await takeOver(sid);
    if ("ok" in r) return json(res, 200, r);
    json(res, r.status, { error: r.error });
  } },
  { method: "POST", match: "/queue/cancel", handle: async (req, res, url) => {
    const { sid, id } = await readJson(req);
    const ok = typeof sid === "string" && isAcpId(sid) ? cancelQueuedAcp(sid, id) : cancelQueued(sid, id);
    json(res, 200, { ok });
  } },
  { method: "GET", match: "/usage/agy", handle: async (req, res, url) => {
    const now = Date.now();
    if (agyCache && now - agyCache.at < 60_000) {
      return json(res, 200, agyCache.data);
    }
    if (!agyInFlight) {
      agyInFlight = fetchAgyUsage()
        .then((data) => {
          agyCache = { at: Date.now(), data };
          return data;
        })
        .finally(() => {
          agyInFlight = null;
        });
    }
    try {
      const data = await agyInFlight;
      json(res, 200, data);
    } catch (err: any) {
      json(res, 502, { error: err?.message || String(err) });
    }
  } },
  { method: "GET", match: "/usage", handle: async (req, res, url) => {
    json(res, 200, await planUsage());
  } },
  { method: "GET", match: "/context", handle: async (req, res, url) => {
    const id = url.searchParams.get("id") ?? "", model = url.searchParams.get("model") || undefined;
    if (isAcpId(id)) {
      const ctx = acpContext(id);
      return json(res, 200, { used: ctx?.used ?? 0, max: ctx?.size ?? 0 });
    }
    if (!/^[0-9a-f-]{36}$/.test(id)) return json(res, 400, { error: "Bad session id." });
    if (model && !MODELS.includes(model)) return json(res, 400, { error: "Bad model." });
    if (runs.has(id)) { invalidateContext(id); return json(res, 409, { error: "This session is running a turn." }); }
    if (url.searchParams.get("detail") === "full") {
      const host = hosts.get(id);
      if (host) {
        return json(res, 200, trimFullContext(await host.q.getContextUsage({ detail: "full" })));
      }
      const info = await getSessionInfo(id);
      if (!info) return json(res, 404, { error: "Session not found." });
      const raw = await probe(
        { cwd: await safeDir(info.cwd || (await cwdFromFile(id))), resume: id, model, settingSources: CLI_SETTING_SOURCES },
        (q) => q.getContextUsage({ detail: "full" }),
      );
      return json(res, 200, trimFullContext(raw));
    }
    const key = `${id}:${model ?? ""}`;
    const host = hosts.get(id);
    if (host) {
      const data = await contextOf(host.q);
      setContextCache(key, data);
      return json(res, 200, data);
    }
    const cached = contextCache.get(key);
    if (cached && Date.now() - cached.at < CONTEXT_CACHE_TTL_MS) {
      return json(res, 200, cached.data);
    }
    let job = contextInFlight.get(key);
    if (!job) {
      job = (async () => {
        const info = await getSessionInfo(id);
        if (!info) return null;
        const data = await probe({ cwd: await safeDir(info.cwd || (await cwdFromFile(id))), resume: id, model, settingSources: CLI_SETTING_SOURCES }, contextOf);
        setContextCache(key, data);
        return data;
      })().finally(() => {
        if (contextInFlight.get(key) === job) contextInFlight.delete(key);
      });
      contextInFlight.set(key, job);
    }
    const data = await job;
    if (data === null) return json(res, 404, { error: "Session not found." });
    json(res, 200, data);
  } },
  { method: "GET", match: "/commands", handle: async (req, res, url) => {
    const sid = url.searchParams.get("sid") ?? "";
    if (sid && isAcpId(sid)) {
      return json(res, 200, {
        commands: acpCommands(sid).map(({ name, description }) => ({ name, description, argumentHint: "" })),
      });
    }
    const cwd = await safeDir(url.searchParams.get("cwd") || HOME);
    let c = commandCache.get(cwd);
    if (!c || Date.now() - c.at > 5 * 60_000) {
      c = { at: Date.now(), list: probe({ cwd, settingSources: CLI_SETTING_SOURCES }, commandsOf) };
      commandCache.set(cwd, c);
      c.list.catch(() => commandCache.delete(cwd));
    }
    json(res, 200, { commands: await c.list });
  } },
];
