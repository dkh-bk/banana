// Assistant character settings, read once from the environment at startup.
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export type AgentConfig = { name: string; logo: string | null };

const trimmed = (process.env.AGENT_NAME ?? "").trim().slice(0, 40);
const rawLogo = (process.env.AGENT_LOGO ?? "").trim();
const logoIsUrl = /^(https?:\/\/|data:)/i.test(rawLogo);

// A local path (absolute or ~) is served by GET /agent-logo; URLs are used by the browser as-is.
export const AGENT_LOGO_FILE = rawLogo && !logoIsUrl
  ? resolve(rawLogo.startsWith("~") ? join(homedir(), rawLogo.slice(1)) : rawLogo)
  : null;

export const AGENT: AgentConfig = {
  name: trimmed || "Monkey",
  logo: rawLogo ? (logoIsUrl ? rawLogo : "/agent-logo") : null,
};
