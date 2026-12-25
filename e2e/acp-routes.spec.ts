import { test, expect, type APIRequestContext } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const CACHE_ROOT = join(homedir(), ".cache", "claude-sdk-app");
const WORK_DIR = join(CACHE_ROOT, "e2e-acp-work");

type SseEvent = { type: string; sid?: string; [k: string]: any };

async function openSse(baseURL: string) {
  const ac = new AbortController();
  const res = await fetch(`${baseURL}/events`, { signal: ac.signal });
  if (!res.ok || !res.body) throw new Error(`SSE connect failed: ${res.status}`);

  const events: SseEvent[] = [];
  const waiters: { pred: (e: SseEvent) => boolean; resolve: (e: SseEvent) => void }[] = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();

  const pump = (async () => {
    let buf = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let sepIdx: number;
        while ((sepIdx = buf.indexOf("\n\n")) >= 0) {
          const frame = buf.slice(0, sepIdx);
          buf = buf.slice(sepIdx + 2);
          for (const line of frame.split("\n")) {
            if (!line.startsWith("data: ")) continue;
            const parsed = JSON.parse(line.slice(6)) as SseEvent;
            events.push(parsed);
            for (let i = waiters.length - 1; i >= 0; i--) {
              if (waiters[i].pred(parsed)) {
                const w = waiters.splice(i, 1)[0];
                w.resolve(parsed);
              }
            }
          }
        }
      }
    } catch {
      // Aborted on close.
    }
  })();

  const waitFor = (pred: (e: SseEvent) => boolean, timeoutMs = 15_000): Promise<SseEvent> => {
    const existing = events.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.findIndex((w) => w.resolve === onMatch);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for SSE event. Captured: ${JSON.stringify(events.slice(-10))}`));
      }, timeoutMs);
      const onMatch = (e: SseEvent) => {
        clearTimeout(timer);
        resolve(e);
      };
      waiters.push({ pred, resolve: onMatch });
    });
  };

  await waitFor((e) => e.type === "synced");

  return {
    events,
    waitFor,
    async close() {
      ac.abort();
      await reader.cancel().catch(() => {});
      await pump.catch(() => {});
    },
  };
}

async function createAgySession(
  request: APIRequestContext,
  baseURL: string,
  text = "hello",
  clientId?: string,
): Promise<{ sid: string; events: SseEvent[] }> {
  const sse = await openSse(baseURL);
  try {
    const res = await request.post("/prompt", {
      data: { backend: "agy", isNew: true, ...(clientId ? { sessionId: clientId } : {}), text, cwd: WORK_DIR, mode: "default" },
    });
    expect(res.status()).toBe(202);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.sessionId).toMatch(/^agy:/);
    const sid = body.sessionId as string;

    await sse.waitFor((e) => e.sid === sid && e.type === "idle");
    return { sid, events: sse.events.filter((e) => e.sid === sid) };
  } finally {
    await sse.close();
  }
}

test.beforeAll(() => {
  mkdirSync(WORK_DIR, { recursive: true });
});

test.describe("ACP HTTP routes (fake agent)", () => {
  test("1. new agy session returns 202 with agy: sessionId and streams busy -> text -> result", async ({ request, baseURL }) => {
    const clientUuid = "22222222-2222-4222-8222-222222222222";
    const { sid, events } = await createAgySession(request, baseURL!, "hello", clientUuid);
    expect(sid).toMatch(/^agy:/);

    const busyIdx = events.findIndex((e) => e.type === "busy");
    const textIdx = events.findIndex((e) => e.type === "text");
    const resultIdx = events.findIndex((e) => e.type === "result");
    expect(busyIdx).toBeGreaterThanOrEqual(0);
    expect(events[busyIdx].clientId).toBe(clientUuid);
    expect(textIdx).toBeGreaterThan(busyIdx);
    expect(resultIdx).toBeGreaterThan(textIdx);
    expect(events[resultIdx].subtype).toBe("success");
    expect(events[resultIdx].backend).toBe("agy");
  });

  test("2. permission prompt answered y via POST /permission finishes with tool_result and success", async ({ request, baseURL }) => {
    const { sid } = await createAgySession(request, baseURL!, "init session");

    const sse = await openSse(baseURL!);
    try {
      const res = await request.post("/prompt", {
        data: { sessionId: sid, text: "please ask permission", cwd: WORK_DIR, mode: "default" },
      });
      expect(res.status()).toBe(202);

      const permEv = await sse.waitFor((e) => e.sid === sid && e.type === "permission");
      expect(typeof permEv.id).toBe("string");

      const permRes = await request.post("/permission", {
        data: { id: permEv.id, answer: "y" },
      });
      expect(permRes.status()).toBe(200);

      const toolResEv = await sse.waitFor((e) => e.sid === sid && e.type === "tool_result");
      expect(toolResEv.isError).toBe(false);

      const resultEv = await sse.waitFor((e) => e.sid === sid && e.type === "result");
      expect(resultEv.subtype).toBe("success");

      await sse.waitFor((e) => e.sid === sid && e.type === "idle");
    } finally {
      await sse.close();
    }
  });

  test("3. second prompt while slow turn runs is queued; POST /interrupt stops it and emits queue_restore", async ({ request, baseURL }) => {
    const { sid } = await createAgySession(request, baseURL!, "init session");

    const sse = await openSse(baseURL!);
    try {
      const first = await request.post("/prompt", {
        data: { sessionId: sid, text: "slow turn", cwd: WORK_DIR, mode: "default" },
      });
      expect(first.status()).toBe(202);

      // Wait until the slow turn is actively streaming.
      await sse.waitFor((e) => e.sid === sid && e.type === "text");

      const second = await request.post("/prompt", {
        data: { sessionId: sid, text: "queued follow-up", cwd: WORK_DIR, mode: "default" },
      });
      expect(second.status()).toBe(202);
      const secondBody = await second.json();
      expect(secondBody).toEqual({ ok: true, queued: true });

      const intRes = await request.post("/interrupt", { data: { sid } });
      expect(intRes.status()).toBe(200);

      const restoreEv = await sse.waitFor((e) => e.sid === sid && e.type === "queue_restore");
      expect(restoreEv.items).toEqual([{ text: "queued follow-up" }]);

      const stopEv = await sse.waitFor(
        (e) => e.sid === sid && (e.type === "error" || (e.type === "result" && e.subtype !== "success")),
      );
      expect(stopEv).toBeDefined();

      await sse.waitFor((e) => e.sid === sid && e.type === "idle");
    } finally {
      await sse.close();
    }
  });

  test("4. GET /sessions lists agy session + backends metadata; GET /sessions/<id> replays history", async ({ request, baseURL }) => {
    const { sid } = await createAgySession(request, baseURL!, "hello history check");

    const listRes = await request.get("/sessions");
    expect(listRes.status()).toBe(200);
    const listBody = await listRes.json();

    expect(listBody.backends).toBeDefined();
    expect(listBody.backends.agy).toBeDefined();
    expect(listBody.backends.agy.cost).toBe("flat");

    const row = (listBody.sessions as any[]).find((s) => s.id === sid);
    expect(row).toBeDefined();
    expect(row.backend).toBe("agy");
    expect(row.title).toBeTruthy(); // the fake agent lists it untitled; the server falls back to the first prompt
    expect(row.cwd).toBe(WORK_DIR);

    const histRes = await request.get(`/sessions/${encodeURIComponent(sid)}`);
    expect(histRes.status()).toBe(200);
    const histBody = await histRes.json();
    expect(histBody.backend).toBe("agy");
    expect(Array.isArray(histBody.events)).toBe(true);
    expect(histBody.events.some((e: any) => e.type === "user")).toBe(true);
    expect(histBody.events.some((e: any) => e.type === "text")).toBe(true);
  });

  test("6. unsupported ACP actions return 400 and GET /context returns 200 with used", async ({ request, baseURL }) => {
    const { sid } = await createAgySession(request, baseURL!, "hello context");

    const renameRes = await request.post(`/sessions/${encodeURIComponent(sid)}/rename`, {
      data: { title: "New title" },
    });
    expect(renameRes.status()).toBe(400);
    const renameBody = await renameRes.json();
    expect(renameBody.error).toBe("Not supported on this backend.");

    const sideRes = await request.post("/prompt", {
      data: {
        sessionId: "11111111-1111-1111-1111-111111111111",
        isNew: true,
        sideOf: sid,
        text: "quick question",
        cwd: WORK_DIR,
      },
    });
    expect(sideRes.status()).toBe(400);
    const sideBody = await sideRes.json();
    expect(sideBody.error).toBe("Not supported on this backend.");

    const ctxRes = await request.get(`/context?id=${encodeURIComponent(sid)}`);
    expect(ctxRes.status()).toBe(200);
    const ctxBody = await ctxRes.json();
    expect(typeof ctxBody.used).toBe("number");
    expect(ctxBody.used).toBeGreaterThan(0);
    expect(typeof ctxBody.max).toBe("number");

    const cmdRes = await request.get(`/commands?sid=${encodeURIComponent(sid)}`);
    expect(cmdRes.status()).toBe(200);
    const cmdBody = await cmdRes.json();
    expect(cmdBody.commands).toEqual([{ name: "goal", description: "Run until the goal is finished", argumentHint: "" }]);
  });

  test("7. POST /sessions/:id/delete deletes agy sessions", async ({ request, baseURL }) => {
    const { sid: agySid } = await createAgySession(request, baseURL!, "delete me agy");
    const { sid: agySid2 } = await createAgySession(request, baseURL!, "delete me agy 2");

    for (const sid of [agySid, agySid2]) {
      const delRes = await request.post(`/sessions/${encodeURIComponent(sid)}/delete`, { data: {} });
      expect(delRes.status()).toBe(200);
      expect(await delRes.json()).toEqual({ ok: true });

      const listRes = await request.get("/sessions");
      const listBody = await listRes.json();
      expect(listBody.sessions.some((s: any) => s.id === sid)).toBe(false);

      // Deleting again returns 404.
      const delAgain = await request.post(`/sessions/${encodeURIComponent(sid)}/delete`, { data: {} });
      expect(delAgain.status()).toBe(404);
    }
  });
});
