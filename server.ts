// Mini Claude Code web: an HTTP server that dispatches to route modules. Add a feature as routes/<name>.ts
// exporting `routes: Route[]` and list it in MODULES; shared state lives in lib/ (agent runs in lib/agent.ts).
//
// Hot reload: editing a routes/*.ts file swaps in its new routes without restarting, so running turns and
// terminals survive. lib/*.ts, this file and routes/terminal.ts (it owns live shells) still need a restart.
// HOT_RELOAD=off disables it.
import { createServer, type IncomingMessage } from "node:http";
import { watch } from "node:fs";
import { PORT, json, trusted, type Route } from "./lib/http.js";
import * as terminal from "./routes/terminal.js";
import { isLocal, verifyAccess } from "./lib/cfaccess.js";
import { checkSession, ensureBootstrapCode, gate, getRefreshedCookie } from "./lib/auth.js";

const HOST = "127.0.0.1"; // never expose: this server can run Bash on your machine
const MODULES = ["auth", "static", "plugins", "agent", "review", "side-chat", "sessions", "files", "terminal", "account"]; // match order
const COLD = new Set(["terminal"]); // stateful: never hot-reloaded

ensureBootstrapCode();

const dir = new URL("./routes/", import.meta.url);
const table = new Map<string, Route[]>();
let all: Route[] = []; // every route in MODULES order, rebuilt when a module (re)loads
const load = async (name: string, bust = "") => {
  table.set(name, (name === "terminal" ? terminal : await import(new URL(`${name}.ts${bust}`, dir).href)).routes);
  all = MODULES.flatMap((m) => table.get(m) ?? []);
};
for (const m of MODULES) await load(m);

if (process.env.HOT_RELOAD !== "off") {
  const timers = new Map<string, NodeJS.Timeout>();
  watch(dir, (_e, file) => {
    const name = String(file ?? "").replace(/\.ts$/, "");
    if (!MODULES.includes(name) || COLD.has(name)) return;
    clearTimeout(timers.get(name));
    timers.set(name, setTimeout(() => load(name, `?v=${Date.now()}`)
      .then(() => console.log(`hot reload: routes/${name}.ts`))
      .catch((err) => console.error(`hot reload failed, keeping the old routes/${name}.ts:`, err)), 150));
  });
}

const hit = (m: Route["match"], path: string) => (typeof m === "string" ? m === path : m instanceof RegExp ? m.test(path) : m(path));

const badUrl = (req: IncomingMessage) => !URL.canParse(req.url ?? "/", "http://x"); // e.g. "//"

const server = createServer(async (req, res) => {
  if (badUrl(req)) return json(res, 400, { error: "Bad request." });
  if (!trusted(req)) return json(res, 403, { error: "Forbidden" });
  if (!isLocal(req) && !(await verifyAccess(req))) return json(res, 403, { error: "Forbidden" });
  const url = new URL(req.url ?? "/", "http://x");
  if (!gate(req, url.pathname)) {
    if (req.method === "GET" && (req.headers.accept ?? "").includes("text/html")) {
      res.writeHead(302, { location: "/login.html" + url.search }).end();
      return;
    }
    return json(res, 401, { error: "Login required" });
  }
  const refreshed = getRefreshedCookie(req);
  if (refreshed) res.setHeader("set-cookie", refreshed);
  const route = all.find((r) => r.method === req.method && hit(r.match, url.pathname));
  try {
    if (route) await route.handle(req, res, url);
    else json(res, 404, { error: "Not found" });
  } catch (err) {
    if (!res.headersSent) json(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
});
server.on("upgrade", async (req, socket, head) => {
  socket.on("error", () => {}); // a reset during the JWT check must not crash the server
  if (badUrl(req)) return void socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
  if (!isLocal(req) && !(await verifyAccess(req))) {
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    return;
  }
  if (!isLocal(req) && !checkSession(req)) {
    socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
    return;
  }
  terminal.upgrade(req, socket, head);
});
server.listen(PORT, HOST, () => console.log(`Mini Claude Code web → http://localhost:${PORT}  (default folder: ${process.cwd()})`));
