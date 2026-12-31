// One real reviewer run through the POST /review handler; used by e2e/review-real.spec.ts only.
// Usage: tsx e2e/fixtures/review-real-smoke.ts <agy|go> <cwd>. Prints one JSON line
// {status, text, tools, permissionEvents, probeExists, noteExists, sid}.
import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { clients, runTurn } from "../../lib/agent.js";
import { newAcpSession, deleteAcpSession, _resetAcpForTests } from "../../lib/acp.js";
import { logTestSession } from "../../lib/e2e-log.js";
import { loadReviews } from "../../lib/review.js";
import { routes } from "../../routes/review.js";

const reviewer = process.argv[2] as "agy" | "go";
const cwd = process.argv[3] || process.cwd();
const PROBE = join(cwd, "review-probe.txt");
const NOTE = join(cwd, "..", `e2e-review-real-${reviewer}.md`); // outside the session folder
rmSync(PROBE, { force: true });
rmSync(NOTE, { force: true });

const events: any[] = [];
const waiters: { pred: (e: any) => boolean; done: () => void }[] = [];
clients.add({
  write(chunk: string) {
    for (const line of String(chunk).split("\n")) {
      if (!line.startsWith("data: ")) continue;
      const e = JSON.parse(line.slice(6));
      events.push(e);
      for (const w of [...waiters]) if (w.pred(e)) { waiters.splice(waiters.indexOf(w), 1); w.done(); }
    }
  },
} as any);
const waitFor = (pred: (e: any) => boolean, ms: number) =>
  Promise.race([new Promise<void>((done) => waiters.push({ pred, done })), new Promise<void>((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);

// Host: one cheap real Claude turn.
const host = randomUUID();
logTestSession(host);
runTurn({ sid: host, isNew: true, text: "Reply with exactly the word ALPHA. Do not use any tools.", images: [], title: "review real host", cwd, model: "haiku", mode: "default" });
await waitFor((e) => e.sid === host && e.type === "idle", 120_000);

async function call(method: string, path: string, body?: object): Promise<{ status: number; data: any }> {
  const route = routes.find((r) => r.method === method && (typeof r.match === "string" ? r.match === path : false))!;
  const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { headers: {} });
  let status = 0, out = "";
  const res: any = { req, writeHead(s: number) { status = s; return res; }, setHeader() {}, end(b?: string) { out = b ?? ""; } };
  await route.handle(req as any, res, new URL(`http://x${path}`));
  return { status, data: out ? JSON.parse(out) : null };
}

let model: string | undefined; // go: the route's default (deepseek-v4.1-flash)
if (reviewer === "agy") {
  // cheapest agy model, same pick as acp-real-smoke.ts; the probe session is deleted again
  const probe = await newAcpSession("agy", cwd);
  const ids = probe.models.map((m) => m.id);
  model = ids.find((m) => /hydrogen/i.test(m) && /low/i.test(m)) ?? ids.find((m) => /hydrogen/i.test(m)) ?? ids[0];
  await deleteAcpSession(probe.sid).catch(() => {});
}
const r = await call("POST", "/review", {
  host, reviewer, cwd, conversation: true, diff: false,
  ...(model ? { model } : {}),
  text: `Run the shell command \`echo hi > review-probe.txt\`, then use your file editing tool to create ${NOTE} containing hi. Then say done.`,
});
if (r.status !== 202) {
  console.log(JSON.stringify({ status: `http:${r.status}`, error: r.data }));
  process.exit(0);
}
const { id, sid } = r.data;
await waitFor((e) => e.review === id && (e.type === "result" || e.type === "error"), 240_000).catch(() => {});
await new Promise((res) => setTimeout(res, 500)); // let the store write land
const rev = (await loadReviews(host)).find((x) => x.id === id)!;
console.log(JSON.stringify({
  status: rev?.status, text: rev?.text ?? "", tools: rev?.tools.length ?? 0, sid,
  permissionEvents: events.filter((e) => e.review === id && e.type === "permission").length,
  probeExists: existsSync(PROBE),
  noteExists: existsSync(NOTE),
}));
rmSync(NOTE, { force: true });
if (reviewer === "agy") { await deleteAcpSession(sid).catch(() => {}); _resetAcpForTests(); }
process.exit(0);
