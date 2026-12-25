// Account shown in the sidebar, and Web Push subscriptions for "turn finished" notifications.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { HOME, json, readJson, type Route } from "../lib/http.js";
import * as push from "../lib/push.js";

export const routes: Route[] = [
  { method: "GET", match: "/account", handle: async (req, res, url) => {
    const a = await readFile(join(HOME, ".claude.json"), "utf8").then((t) => JSON.parse(t).oauthAccount ?? {}, () => ({}));
    const pub = !!process.env.PUBLIC_HOST && req.headers.host === process.env.PUBLIC_HOST;
    json(res, 200, { name: a.displayName || a.fullName || null, email: a.emailAddress || null, org: a.organizationName || null, plan: a.organizationType || null,
      access: req.headers["cf-access-authenticated-user-email"] || null, logout: pub ? "/cdn-cgi/access/logout" : null });
  } },
  { method: "GET", match: "/push/key", handle: async (req, res, url) => {
    json(res, 200, { key: await push.publicKey() });
  } },
  { method: "POST", match: "/push/subscribe", handle: async (req, res, url) => {
    const { sub } = await readJson(req, 10_000);
    if (!push.validSub(sub)) return json(res, 400, { error: "Bad subscription." });
    await push.subscribe(sub);
    json(res, 200, { ok: true });
  } },
  { method: "POST", match: "/push/unsubscribe", handle: async (req, res, url) => {
    const { endpoint } = await readJson(req, 10_000);
    if (typeof endpoint === "string") await push.unsubscribe(endpoint);
    json(res, 200, { ok: true });
  } },
];
