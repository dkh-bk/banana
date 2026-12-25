// Side chats: list the ones forked from a main session, close a tab, reopen the last closed one.
import { UUID, json, readJson, type Route } from "../lib/http.js";
import { sideChats, runs, hosts, dropSideChat } from "../lib/agent.js";

export const routes: Route[] = [
  { method: "GET", match: "/side-chats", handle: async (req, res, url) => {
    const from = url.searchParams.get("from") ?? "";
    if (!UUID.test(from)) return json(res, 400, { error: "Bad session id." });
    json(res, 200, [...sideChats.values()].filter((s) => s.from === from).map((s) => ({
      sid: s.sid, from: s.from, title: s.title, closed: s.closed, ended: !!s.ended, busy: runs.has(s.sid), log: s.log, seq: s.seq,
    })));
  } },
  { method: "POST", match: "/side-chat/close", handle: async (req, res) => {
    const { sid } = await readJson(req);
    if (typeof sid !== "string" || !UUID.test(sid)) return json(res, 400, { error: "Bad session id." });
    const sc = sideChats.get(sid);
    if (sc) {
      sc.closed = true;
      for (const other of [...sideChats.values()])
        if (other !== sc && other.from === sc.from && other.closed) dropSideChat(other.sid);
    }
    json(res, 200, { ok: true });
  } },
  { method: "POST", match: "/side-chat/reopen", handle: async (req, res) => {
    const { sid } = await readJson(req);
    if (typeof sid !== "string" || !UUID.test(sid)) return json(res, 400, { error: "Bad session id." });
    const sc = sideChats.get(sid);
    if (!sc || !sc.closed || sc.ended || !hosts.has(sid)) return json(res, 404, { error: "Gone." });
    sc.closed = false;
    json(res, 200, { ok: true });
  } },
];
