// Reviewers ("meeting"): call another agent (notes only in .agent-tmp/reviewer/<env>/, or full access when asked) on a host session, read its context counts, list/stop reviews.
import { randomUUID } from "node:crypto";
import { getSessionMessages, getSessionInfo } from "@anthropic-ai/claude-agent-sdk";
import { UUID, json, readJson, safeDir, cwdFromFile, type Route } from "../lib/http.js";
import { MODELS, hosts, pending, runs, external, runTurn, interrupt } from "../lib/agent.js";
import { isAcpId, splitAcpId, acpRuns, acpSessionCwd, loadAcpHistory, listAcpSessions, interruptAcp, newAcpSession, runAcpTurn } from "../lib/acp.js";
import { goKey, goModels, goBlocked, GO_BLOCKED_ERROR, GO_DEFAULT_MODEL } from "../lib/go.js";
import { itemsFromClaude, itemsFromAcp, type Item } from "../lib/handoff.js";
import {
  diffStat,
  reviewFile,
  reviewPrompt,
  loadReviews,
  reviewAnchor,
  saveReview,
  deleteReviews,
  reviewRuns,
  type Review,
  type ReviewerEnv,
} from "../lib/review.js";

const ACP_TOKEN = /^[A-Za-z0-9._\/:-]{1,100}$/;
const WAIT_PERM = "The host is waiting for a permission answer. Answer it first, then call a reviewer.";
const NO_MSG = "This session has no messages yet: start with the host, then call a reviewer.";
const ENV_LABEL: Record<ReviewerEnv, string> = { claude: "Claude", agy: "Antigravity (agy)", go: "claude-go" };

const unavailable = (label: string) => `${label} is not available (agent exited). Nothing was sent.`;

type HostCtx = { items: Item[]; cwd: string; title: string; hostLabel: string; raw: any[]; toItems: (raw: any[]) => Item[] };

async function hostContext(host: string, cwdParam?: string): Promise<HostCtx | null> {
  if (isAcpId(host)) {
    const raw = splitAcpId(host);
    const rawCwd = acpSessionCwd(host) ?? cwdParam;
    if (!rawCwd) return null;
    const cwd = await safeDir(rawCwd);
    let events: any[];
    const live = acpRuns.get(host);
    if (live) events = live.events;
    else {
      try {
        events = (await loadAcpHistory(host, cwd)) as any[];
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/not found|unknown session/i.test(msg)) return null;
        throw err;
      }
    }
    return { items: itemsFromAcp(events), cwd, title: `agy ${raw.native.slice(0, 8)}`, hostLabel: "Antigravity (agy)", raw: events, toItems: itemsFromAcp };
  }
  if (!UUID.test(host)) return null;
  const info = await getSessionInfo(host);
  if (!info) {
    // A brand-new session whose first turn has only just started: no transcript yet.
    const live = hosts.get(host);
    if (!live) return null;
    const cwd = await safeDir(cwdParam || live.cwd);
    return { items: [], cwd, title: live.title || "(untitled)", hostLabel: live.backend === "go" ? "Go" : "Claude", raw: [], toItems: itemsFromClaude };
  }
  const rawCwd = info.cwd || cwdParam || (await cwdFromFile(host));
  if (!rawCwd) return null;
  const cwd = await safeDir(rawCwd);
  const msgs = await getSessionMessages(host);
  const m = msgs.find((x: any) => x?.type === "assistant" && typeof x.message?.model === "string" && x.message.model !== "<synthetic>") as any;
  const isGo = !!m && !String(m.message.model).startsWith("claude-");
  return {
    items: itemsFromClaude(msgs),
    cwd,
    title: info.customTitle || info.summary || "(untitled)",
    hostLabel: isGo ? "Go" : "Claude",
    raw: msgs,
    toItems: itemsFromClaude,
  };
}

async function reviewerLive(sid: string): Promise<boolean> {
  if (isAcpId(sid)) {
    const { provider } = splitAcpId(sid);
    return (await listAcpSessions(provider)).some((r) => r.sid === sid);
  }
  const h = hosts.get(sid);
  return !!h && !h.abort.signal.aborted;
}

// Host archived or deleted: stop its running reviewers and drop the stored reviews.
export async function dropReviewsOf(host: string): Promise<void> {
  const list = await loadReviews(host);
  for (const r of list) {
    if (!reviewRuns.has(r.sid)) continue;
    reviewRuns.delete(r.sid);
    if (r.status === "running") {
      r.status = "stopped";
      r.endedAt = Date.now();
    }
    if (isAcpId(r.sid)) interruptAcp(r.sid);
    else interrupt(r.sid);
  }
  await deleteReviews(host);
}

export const routes: Route[] = [
  { method: "GET", match: "/review/context", handle: async (req, res, url) => {
    const host = url.searchParams.get("host") ?? "";
    const reviewer = url.searchParams.get("reviewer") ?? "";
    const cwdParam = url.searchParams.get("cwd") || undefined;
    let messages = 0;
    let cwd: string | undefined;
    try {
      const h = host ? await hostContext(host, cwdParam) : null;
      if (h) {
        messages = h.items.filter((i) => "role" in i).length;
        cwd = h.cwd;
      }
    } catch { /* unknown or unreadable host: still report the folder diff */ }
    if (cwdParam) cwd = await safeDir(cwdParam).catch(() => undefined);
    const diff = cwd ? await diffStat(cwd).catch(() => null) : null;
    let newMessages: number | null = null;
    if (host && (reviewer === "claude" || reviewer === "agy" || reviewer === "go")) {
      const last = (await loadReviews(host)).filter((r) => r.reviewer === reviewer).at(-1);
      if (last && (await reviewerLive(last.sid).catch(() => false))) newMessages = Math.max(0, messages - last.upto);
    }
    json(res, 200, {
      messages,
      newMessages,
      diff: diff ? { files: diff.files, add: diff.add, del: diff.del } : null,
    });
  } },
  { method: "POST", match: "/review", handle: async (req, res, url) => {
    const body = await readJson(req);
    const { host, reviewer, text, model, cwd: rawCwd, conversation, diff: wantDiff, access } = body ?? {};
    if (reviewer !== "claude" && reviewer !== "agy" && reviewer !== "go") return json(res, 400, { error: "Bad reviewer." });
    if (access !== undefined && access !== "review" && access !== "full") return json(res, 400, { error: "Bad access." });
    const full = access === "full";
    if (typeof text !== "string" || !text.trim()) return json(res, 400, { error: "Empty prompt." });
    if (typeof host !== "string" || !host) return json(res, 404, { error: "Session not found." });
    const cwdParam = typeof rawCwd === "string" && rawCwd ? rawCwd : undefined;
    let h: HostCtx | null;
    try {
      h = await hostContext(host, cwdParam);
    } catch (err) {
      return json(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    if (!h) return json(res, 404, { error: "Session not found." });
    const count = h.items.filter((i) => "role" in i).length;
    if (!count) return json(res, 422, { error: NO_MSG });
    if ([...pending.values()].some((p) => p.sid === host)) return json(res, 409, { error: WAIT_PERM });
    if (full) {
      // two agents editing one folder overwrite each other
      if (runs.has(host) || acpRuns.has(host) || external.get(host)?.status === "busy")
        return json(res, 409, { error: "The host is working. Wait or stop it before giving another agent full access." });
      if ((await loadReviews(host)).some((r) => r.full && r.status === "running"))
        return json(res, 409, { error: "Another agent is already working with full access." });
    }
    let cwd = h.cwd;
    if (cwdParam) {
      try {
        cwd = await safeDir(cwdParam);
      } catch (err) {
        return json(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
    }
    if (reviewer === "go") {
      if (goBlocked(cwd)) return json(res, 403, { error: GO_BLOCKED_ERROR });
      if (!(await goKey())) return json(res, 400, { error: "Go is not set up." });
    }
    if (model !== undefined && model !== null && model !== "") {
      if (typeof model !== "string") return json(res, 400, { error: "Bad model." });
      if (reviewer === "claude" && !MODELS.includes(model)) return json(res, 400, { error: "Bad model." });
      if (reviewer === "go" && !(await goModels()).includes(model)) return json(res, 400, { error: "Bad model." });
      if (reviewer === "agy" && !ACP_TOKEN.test(model)) return json(res, 400, { error: "Bad model." });
    }
    const prior = (await loadReviews(host)).filter((r) => r.reviewer === reviewer).at(-1);
    const priorLive = !!prior && (await reviewerLive(prior.sid));
    // reviewRuns keeps every reviewer sid (for tagging and hiding); only a running review blocks a follow-up
    if (priorLive && prior!.status === "running" && reviewRuns.has(prior!.sid)) return json(res, 409, { error: "A review is already running." });
    const followUp = priorLive;
    const from = followUp ? prior!.upto : 0;
    let rModel: string | undefined = typeof model === "string" && model ? model : undefined;
    if (!rModel && followUp) rModel = prior!.model;
    let sid: string;
    if (reviewer === "agy") {
      if (followUp) sid = prior!.sid;
      else {
        try {
          const created = await newAcpSession("agy", cwd, rModel, "plan");
          sid = created.sid;
          rModel = created.currentModel ?? rModel;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/exited|closed|initialize|spawn|ENOENT/i.test(msg)) return json(res, 500, { error: unavailable("Antigravity (agy)") });
          return json(res, 500, { error: msg });
        }
      }
    } else {
      if (reviewer === "go") rModel = rModel ?? GO_DEFAULT_MODEL;
      sid = followUp ? prior!.sid : randomUUID();
    }

    const items = conversation === false ? [] : h.items;
    const ds = wantDiff === false ? null : await diffStat(cwd);
    let file: string;
    try {
      file = await reviewFile({ cwd, host, hostLabel: h.hostLabel, items, from, diff: ds?.patch ?? null });
    } catch (err) {
      return json(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
    const prompt = reviewPrompt({ file, ask: text.trim(), hostLabel: h.hostLabel, followUp, reviewer: reviewer as ReviewerEnv, full });
    const id = randomUUID();
    const review: Review = {
      id,
      host,
      reviewer,
      sid,
      ...(rModel ? { model: rModel } : {}),
      ask: text.trim(),
      text: "",
      tools: [],
      status: "running",
      startedAt: Date.now(),
      upto: count,
      ...(full ? { full } : {}),
    };
    await loadReviews(host);
    await saveReview(review);
    reviewRuns.set(sid, { host, id, reviewer: reviewer as ReviewerEnv, cwd, full });
    const title = `${full ? "Work" : "Review"} from ${ENV_LABEL[reviewer as ReviewerEnv]}`;
    if (reviewer === "agy") {
      runAcpTurn({ sid, isNew: !followUp, text: prompt, images: [], title, cwd, model: rModel, mode: "default" }).catch(() => {});
    } else {
      runTurn({
        sid,
        isNew: !followUp,
        text: prompt,
        images: [],
        title,
        cwd,
        backend: reviewer === "go" ? "go" : undefined,
        model: rModel,
        mode: "default",
        review: true,
      }).catch(() => {});
    }
    json(res, 202, { id, sid });
  } },
  { method: "GET", match: "/reviews", handle: async (req, res, url) => {
    const host = url.searchParams.get("host") ?? "";
    if (!host) return json(res, 400, { error: "Bad session id." });
    const reviews = await loadReviews(host);
    const h = reviews.length ? await hostContext(host, url.searchParams.get("cwd") || undefined).catch(() => null) : null;
    json(res, 200, { reviews: h ? reviews.map((r) => ({ ...r, at: reviewAnchor(h.raw, h.toItems, r.upto) })) : reviews });
  } },
  { method: "POST", match: "/review/stop", handle: async (req, res, url) => {
    const { id } = await readJson(req);
    if (typeof id !== "string" || !id) return json(res, 400, { error: "Bad review id." });
    for (const [sid, info] of reviewRuns) {
      if (info.id !== id) continue;
      const list = await loadReviews(info.host);
      const r = list.find((x) => x.id === id);
      if (r && r.status === "running") {
        r.status = "stopped";
        r.endedAt = Date.now();
        await saveReview(r);
      }
      if (isAcpId(sid)) interruptAcp(sid);
      else interrupt(sid);
      break;
    }
    json(res, 200, { ok: true });
  } },
];
