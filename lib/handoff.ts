// Session handoff export: a compact markdown transcript of one session, to continue it in another env.
export type Env = "claude" | "agy";
export type Item = { role: "user" | "assistant"; text: string } | { summary: string } | { tool: string; arg: string; error: boolean };

const ENV_LABEL: Record<Env, string> = {
  claude: "Claude",
  agy: "Antigravity (agy)",
};

// Same tags the transcript view hides: text meant only for the model.
const MODEL_ONLY = /<(system-reminder|ide_opened_file|ide_selection|ide_diagnostics|artifact-view-context)\b[^>]*>[\s\S]*?<\/\1>|<artifact-content-authored-by-others\/>/g;
const ARG_KEYS = ["command", "file_path", "path", "pattern", "url", "query", "description"];

function mainArg(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  for (const k of ARG_KEYS) {
    const v = (input as Record<string, unknown>)[k];
    if (typeof v === "string" && v) return v.replace(/\s+/g, " ").trim().slice(0, 120);
  }
  return "";
}

function stripModelOnly(s: string): string {
  return s.replace(MODEL_ONLY, "").trim();
}

export function itemsFromClaude(msgs: any[]): Item[] {
  const items: Item[] = [];
  const tools = new Map<string, { tool: string; arg: string; error: boolean }>();
  for (const m of msgs) {
    if (!m || m.parent_tool_use_id) continue;
    const c = m.message?.content;
    if (m.type === "user") {
      if (m.isMeta || m.is_meta) continue;
      if (m.isCompactSummary) {
        // the SDK returns only what follows the compaction: this summary is all that is left of the rest
        const summary = stripModelOnly(typeof c === "string" ? c : (Array.isArray(c) ? c : []).map((b: any) => b?.text ?? "").join("\n"));
        if (summary) items.push({ summary });
        continue;
      }
      if (typeof c === "string") {
        const text = stripModelOnly(c);
        if (text) items.push({ role: "user", text });
        continue;
      }
      if (!Array.isArray(c)) continue;
      const parts: string[] = [];
      for (const b of c) {
        if (!b) continue;
        if (b.type === "text" && typeof b.text === "string") parts.push(b.text);
        else if (b.type === "image") parts.push("[image]");
        else if (b.type === "tool_result") {
          const item = typeof b.tool_use_id === "string" ? tools.get(b.tool_use_id) : undefined;
          if (item) item.error = !!b.is_error;
        }
      }
      const text = stripModelOnly(parts.join("\n"));
      if (text) items.push({ role: "user", text });
    } else if (m.type === "assistant") {
      if (m.isMeta || m.is_meta || m.isCompactSummary) continue;
      if (typeof c === "string") {
        const text = c.trim();
        if (text) items.push({ role: "assistant", text });
        continue;
      }
      if (!Array.isArray(c)) continue;
      let parts: string[] = [];
      const flush = () => {
        const text = parts.join("\n").trim();
        parts = [];
        if (text) items.push({ role: "assistant", text });
      };
      for (const b of c) {
        if (!b) continue;
        if (b.type === "text" && typeof b.text === "string") parts.push(b.text);
        else if (b.type === "image") parts.push("[image]");
        else if (b.type === "tool_use") {
          flush();
          const item = { tool: String(b.name || "tool"), arg: mainArg(b.input), error: false };
          items.push(item);
          if (typeof b.id === "string") tools.set(b.id, item);
        }
      }
      flush();
    }
  }
  return items;
}

export function itemsFromAcp(events: any[]): Item[] {
  const items: Item[] = [];
  const tools = new Map<string, { tool: string; arg: string; error: boolean }>();
  let lastWasText = false;
  for (const ev of events) {
    if (!ev) continue;
    if (ev.type === "user") {
      lastWasText = false;
      const text = typeof ev.text === "string" ? ev.text : "";
      const imgs = Array.isArray(ev.images) ? ev.images.length : 0;
      const full = [text, ...Array(imgs).fill("[image]")].filter(Boolean).join("\n").trim();
      if (full) items.push({ role: "user", text: full });
    } else if (ev.type === "text") {
      const text = typeof ev.text === "string" ? ev.text : "";
      if (!text) continue;
      const last = items[items.length - 1];
      if (lastWasText && last && "role" in last && last.role === "assistant") last.text += text;
      else {
        items.push({ role: "assistant", text });
        lastWasText = true;
      }
    } else if (ev.type === "tool") {
      lastWasText = false;
      const item = { tool: String(ev.name || "tool"), arg: mainArg(ev.input), error: false };
      items.push(item);
      if (ev.id != null) tools.set(String(ev.id), item);
    } else if (ev.type === "tool_result") {
      lastWasText = false;
      const item = ev.id != null ? tools.get(String(ev.id)) : undefined;
      if (item) item.error = !!ev.isError;
    } else {
      lastWasText = false;
    }
  }
  return items;
}

const pad2 = (n: number) => String(n).padStart(2, "0");
const stamp = (d: Date) =>
  `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

export function handoffMarkdown(
  meta: { title: string; env: Env; id: string; cwd: string; at: Date },
  items: Item[],
): string {
  const count = items.filter((i) => "role" in i).length;
  const out = [
    `# Handoff: ${meta.title}`,
    `Source: ${ENV_LABEL[meta.env]} session ${meta.id} · folder ${meta.cwd}`,
    `Exported: ${stamp(meta.at)} · ${count} messages`,
  ];
  let section: "user" | "assistant" | null = null;
  let inTools = false;
  for (const item of items) {
    if ("summary" in item) {
      out.push("", "## Summary of the earlier conversation", item.summary);
      section = null;
      inTools = false;
    } else if ("role" in item) {
      out.push("", item.role === "user" ? "## User" : "## Assistant", item.text);
      section = item.role;
      inTools = false;
    } else {
      if (section !== "assistant") {
        out.push("", "## Assistant");
        section = "assistant";
      } else if (!inTools) {
        out.push("");
      }
      out.push(`- Tool: ${item.tool}${item.arg ? ` ${item.arg}` : ""}${item.error ? " → error" : ""}`);
      inTools = true;
    }
  }
  return out.join("\n") + "\n";
}

export function handoffPrompt(file: string, env: Env): string {
  return `Read \`${file}\`: it is the transcript of a previous session in this folder (${ENV_LABEL[env]}). Continue the work from where it stopped. Start with a short summary of the state and the next step.`;
}
