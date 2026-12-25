// Assistant character settings, read once from the environment at startup.
export type AgentConfig = { name: string; logo: string | null };

const trimmed = (process.env.AGENT_NAME ?? "").trim().slice(0, 40);

export const AGENT: AgentConfig = {
  name: trimmed || "Monkey",
  logo: null,
};
