// The page, PWA assets and vendored libraries from public/.
import { readFile, readdir, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json, type Route } from "../lib/http.js";
import { AGENT, AGENT_LOGO_FILE, type AgentConfig } from "../lib/agent-config.js";

// Serve a file with an ETag (mtime + size): a revalidating reload gets 304s instead of every byte again.
// Text is gzipped once per file version and kept in memory (the app's own files are small).
const memo = new Map<string, { etag: string; body: Buffer; gz: Buffer | null }>();
export async function serve(req: IncomingMessage, res: ServerResponse, file: URL, type: string, cache: string, extra: Record<string, string> = {}) {
  const path = fileURLToPath(file);
  const st = await stat(path);
  const etag = `W/"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
  const head = { "content-type": type, "cache-control": cache, etag, ...extra };
  if (req.headers["if-none-match"] === etag) return res.writeHead(304, head).end();
  let m = memo.get(path);
  if (m?.etag !== etag) {
    const body = await readFile(path);
    m = { etag, body, gz: /^(text|application)\/|svg/.test(type) && body.length > 1024 ? gzipSync(body) : null };
    memo.set(path, m);
  }
  const gz = m.gz && /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""));
  res.writeHead(200, { ...head, vary: "accept-encoding", ...(gz ? { "content-encoding": "gzip" } : {}) }).end(gz ? m.gz : m.body);
}

const page = new URL("../public/index.html", import.meta.url);
const loginPage = new URL("../public/login.html", import.meta.url);
const LOGO_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".gif": "image/gif",
};

const htmlEsc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// Fill the page's agent name tokens and expose the config to client scripts before they load.
export function renderPage(html: string, agent: AgentConfig = AGENT): string {
  const config = JSON.stringify(agent).replace(/</g, "\\u003c");
  return html
    .replace(/<meta charset="utf-8">/i, (m) => `${m}\n<script>window.AGENT=${config}</script>`)
    .replaceAll("__AGENT_NAME__", () => htmlEsc(agent.name));
}

// The page ETag includes the agent config so a changed env after restart is not answered with 304.
export function pageEtag(v: string, agent: AgentConfig = AGENT): string {
  const key = createHash("sha1").update(JSON.stringify(agent)).digest("hex").slice(0, 8);
  return `W/"page-${v}-${key}"`;
}
const STATIC: Record<string, string> = { // PWA assets in public/
  "/manifest.webmanifest": "application/manifest+json",
  "/sw.js": "text/javascript; charset=utf-8",
  "/icons/icon-192.png": "image/png",
  "/icons/icon-512.png": "image/png",
  "/icons/icon-180.png": "image/png",
  "/icons/favicon-32.png": "image/png",
  "/icons/maskable-512.png": "image/png",
  "/icons/antigravity.svg": "image/svg+xml",
  "/icons/monkey.svg": "image/svg+xml",
};

// Hash of the page's own files: an open tab compares it with the one it loaded with, and offers a
// reload when they differ (after a deploy or `npm run update`, a tab keeps running its old JS).
// Built from names, sizes and mtimes (no need to read every file on each check).
async function version() {
  const pub = new URL("../public/", import.meta.url);
  const files = ["index.html", "app.css", ...(await readdir(new URL("js/", pub))).filter((f) => f.endsWith(".js")).sort().map((f) => "js/" + f)];
  const h = createHash("sha1");
  for (const s of await Promise.all(files.map((f) => stat(new URL(f, pub))))) h.update(`${s.size}:${s.mtimeMs};`);
  return h.update(files.join()).digest("hex").slice(0, 12);
}

export const routes: Route[] = [
  { method: "GET", match: "/version", handle: async (req, res, url) => json(res, 200, { version: await version() }) },
  // The page links its CSS/JS with ?v=<version>, so no cache (browser, Cloudflare) can pair new HTML with old files.
  { method: "GET", match: "/", handle: async (req, res, url) => {
    const v = await version(), etag = pageEtag(v);
    const head = { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", etag };
    if (req.headers["if-none-match"] === etag) return res.writeHead(304, head).end();
    const html = renderPage((await readFile(page, "utf8")).replace(/(href|src)="\/(app\.css|js\/[\w-]+\.js)"/g, `$1="/$2?v=${v}"`));
    res.writeHead(200, head).end(html);
  } },
  { method: "GET", match: "/login.html", handle: async (req, res, url) => {
    await serve(req, res, loginPage, "text/html; charset=utf-8", "no-cache");
  } },
  // Local AGENT_LOGO image, served with an ETag; unsupported extensions and missing files are 404.
  { method: "GET", match: "/agent-logo", handle: async (req, res, url) => {
    const type = AGENT_LOGO_FILE ? LOGO_TYPES[extname(AGENT_LOGO_FILE).toLowerCase()] : undefined;
    if (!AGENT_LOGO_FILE || !type) return json(res, 404, { error: "Not found" });
    try {
      await serve(req, res, pathToFileURL(AGENT_LOGO_FILE), type, "no-cache");
    } catch {
      json(res, 404, { error: "Not found" });
    }
  } },
  // HTML mockups shown to the user before a UI feature is planned (docs/mockups/<name>.html).
  { method: "GET", match: (p) => /^\/mockups\/[a-z0-9-]+\.html$/.test(p), handle: async (req, res, url) => {
    const body = await readFile(new URL("../docs" + url.pathname, import.meta.url)).catch(() => null);
    if (!body) return json(res, 404, { error: "no such mockup" });
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" }).end(body);
  } },
  // Optional local map of hostname -> instance badge (gitignored public/instances.json).
  { method: "GET", match: "/instances.json", handle: async (req, res, url) => {
    try {
      await serve(req, res, new URL("../public/instances.json", import.meta.url), "application/json; charset=utf-8", "no-cache");
    } catch {
      json(res, 404, { error: "Not found" });
    }
  } },
  { method: "GET", match: (p) => !!STATIC[p], handle: async (req, res, url) => {
    await serve(req, res, new URL("../public" + url.pathname, import.meta.url), STATIC[url.pathname], url.pathname === "/sw.js" ? "no-cache" : "max-age=86400");
  } },
  // The app's own CSS/JS: no-cache (revalidate every load) so an edit shows up on the next reload.
  { method: "GET", match: /^\/(app\.css|js\/[\w-]+\.js)$/, handle: async (req, res, url) => {
    const type = url.pathname.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8";
    await serve(req, res, new URL("../public" + url.pathname, import.meta.url), type, "no-cache");
  } },
  { method: "GET", match: /^\/vendor\//, handle: async (req, res, url) => {
    const type = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2" }[extname(url.pathname)];
    if (!type || !/^\/vendor\/[\w.-]+$/.test(url.pathname)) return json(res, 404, { error: "Not found" });
    await serve(req, res, new URL("../public" + url.pathname, import.meta.url), type, "max-age=86400");
  } },
];
