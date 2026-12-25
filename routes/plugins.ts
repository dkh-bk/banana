// Optional client plugins in plugins/<id>/, toggled in Settings and persisted server-side.
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { HOME, json, readJson, type Route } from "../lib/http.js";
import { serve } from "./static.js";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const ID_RE = /^[a-z0-9-]+$/;

type PluginManifest = {
  id: string;
  name: string;
  description: string;
  version: string;
  scripts: string[];
  styles: string[];
  media: string[];
  defaultEnabled: boolean;
  dir: string;
};

function pluginDirs(): string[] {
  const raw = process.env.PLUGINS_DIR || "plugins";
  return raw
    .split(":")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((d) => (isAbsolute(d) ? d : resolve(REPO_ROOT, d)));
}

function pluginsFile(): string {
  return process.env.PLUGINS_FILE || join(HOME, ".config", "claude-sdk-web", "plugins.json");
}

function validFileList(list: unknown, ext: string): string[] | null {
  if (list === undefined) return [];
  if (!Array.isArray(list)) return null;
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== "string" || !item.endsWith(ext)) return null;
    if (basename(item) !== item || item === "." || item === ".." || item.includes("/") || item.includes("\\")) return null;
    out.push(item);
  }
  return out;
}

async function readManifests(): Promise<PluginManifest[]> {
  const found: PluginManifest[] = [];
  const seen = new Set<string>();
  for (const root of pluginDirs()) {
    const entries = await readdir(root, { withFileTypes: true }).catch(() => null);
    if (!entries) continue;
    for (const ent of entries) {
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      const folder = ent.name;
      if (!ID_RE.test(folder)) continue;
      const dir = join(root, folder);
      const mPath = join(dir, "plugin.json");
      let raw: string;
      try {
        raw = await readFile(mPath, "utf8");
      } catch {
        continue; // not a plugin folder
      }
      let data: any;
      try {
        data = JSON.parse(raw);
      } catch (err) {
        console.warn(`plugins: invalid JSON in ${mPath}:`, err);
        continue;
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        console.warn(`plugins: invalid manifest object in ${mPath}`);
        continue;
      }
      const { id, name, description = "", version = "", scripts, styles, media, defaultEnabled = false } = data;
      const sc = validFileList(scripts, ".js");
      const st = validFileList(styles, ".css");
      const md = validFileList(media, ".mp3");
      if (
        typeof id !== "string" ||
        !ID_RE.test(id) ||
        id !== folder ||
        typeof name !== "string" ||
        !name.trim() ||
        typeof description !== "string" ||
        typeof version !== "string" ||
        typeof defaultEnabled !== "boolean" ||
        !sc ||
        !st ||
        !md
      ) {
        console.warn(`plugins: invalid manifest fields in ${mPath}`);
        continue;
      }
      if (seen.has(id)) {
        console.warn(`plugins: duplicate plugin id "${id}" in ${mPath}, skipping`);
        continue;
      }
      seen.add(id);
      found.push({ id, name, description, version, scripts: sc, styles: st, media: md, defaultEnabled, dir });
    }
  }
  return found;
}

async function readEnabledMap(): Promise<Record<string, boolean>> {
  try {
    const data = JSON.parse(await readFile(pluginsFile(), "utf8"));
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {}
  return {};
}

async function writeEnabledMap(map: Record<string, boolean>): Promise<void> {
  const file = pluginsFile();
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(map, null, 2) + "\n", "utf8");
}

export const routes: Route[] = [
  {
    method: "GET",
    match: "/api/plugins",
    handle: async (_req, res) => {
      const [manifests, saved] = await Promise.all([readManifests(), readEnabledMap()]);
      json(
        res,
        200,
        manifests.map((m) => ({
          id: m.id,
          name: m.name,
          description: m.description,
          version: m.version,
          enabled: typeof saved[m.id] === "boolean" ? saved[m.id] : m.defaultEnabled,
          scripts: m.scripts,
          styles: m.styles,
        })),
      );
    },
  },
  {
    method: "PUT",
    match: /^\/api\/plugins\/([^/]+)$/,
    handle: async (req, res, url) => {
      const id = url.pathname.slice("/api/plugins/".length);
      let body: any;
      try {
        body = await readJson(req, 10_000);
      } catch {
        return json(res, 400, { error: "Invalid JSON." });
      }
      if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.enabled !== "boolean" || Object.keys(body).length !== 1) {
        return json(res, 400, { error: "Body must be { enabled: boolean }." });
      }
      if (!ID_RE.test(id)) return json(res, 404, { error: "Unknown plugin." });
      const manifests = await readManifests();
      if (!manifests.some((m) => m.id === id)) return json(res, 404, { error: "Unknown plugin." });
      const saved = await readEnabledMap();
      saved[id] = body.enabled;
      await writeEnabledMap(saved);
      json(res, 200, { id, enabled: body.enabled });
    },
  },
  {
    method: "GET",
    match: /^\/plugins\/([^/]+)\/(.+)$/,
    handle: async (req, res, url) => {
      const m = /^\/plugins\/([^/]+)\/(.+)$/.exec(url.pathname);
      if (!m) return json(res, 404, { error: "Not found" });
      const [, id, file] = m;
      if (!ID_RE.test(id)) return json(res, 404, { error: "Not found" });
      const manifests = await readManifests();
      const plugin = manifests.find((p) => p.id === id);
      if (!plugin) return json(res, 404, { error: "Not found" });
      let type = "";
      if (plugin.scripts.includes(file)) type = "text/javascript; charset=utf-8";
      else if (plugin.styles.includes(file)) type = "text/css; charset=utf-8";
      else if (plugin.media.includes(file)) type = "audio/mpeg";
      else return json(res, 404, { error: "Not found" });
      try {
        await serve(req, res, pathToFileURL(join(plugin.dir, file)), type, "no-cache");
      } catch {
        if (!res.headersSent) json(res, 404, { error: "Not found" });
      }
    },
  },
];
