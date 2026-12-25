import { query, type CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import * as readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

const rl = readline.createInterface({ input, output });
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
let sessionId: string | undefined;

// Ask y/n/a before each tool call the SDK doesn't auto-allow (Edit, Write, Bash...).
const canUseTool: CanUseTool = async (toolName, toolInput, { suggestions }) => {
  console.log(`\n\x1b[33m? ${toolName}\x1b[0m ${dim(JSON.stringify(toolInput).slice(0, 300))}`);
  const ans = (await rl.question("  Allow? [y]es / [n]o / [a]lways: ")).trim().toLowerCase();
  if (ans === "a") return { behavior: "allow", updatedInput: toolInput, updatedPermissions: suggestions };
  if (ans === "y") return { behavior: "allow", updatedInput: toolInput };
  return { behavior: "deny", message: "User denied this tool call." };
};

async function runTurn(prompt: string) {
  for await (const msg of query({
    prompt,
    options: {
      resume: sessionId,
      cwd: process.cwd(),
      canUseTool,
      permissionMode: "default", // else the SDK starts in "auto" and a classifier skips our prompt
      settingSources: ["user", "project", "local"], // same settings as the claude CLI (plugins, MCP, permissions, CLAUDE.md)
      systemPrompt: { type: "preset", preset: "claude_code" },
      includePartialMessages: true,
    },
  })) {
    if (msg.type === "stream_event") {
      const e = msg.event;
      if (e.type === "content_block_delta" && e.delta.type === "text_delta") output.write(e.delta.text);
    } else if (msg.type === "assistant") {
      for (const block of msg.message.content) {
        if (block.type === "tool_use") console.log(dim(`\n⏺ ${block.name}`));
      }
    } else if (msg.type === "result") {
      sessionId = msg.session_id;
      console.log(dim(`\n\n[${msg.subtype} · ${msg.num_turns} turns · $${msg.total_cost_usd.toFixed(4)}]`));
    }
  }
}

console.log("Mini Claude Code — /clear to reset, /exit to quit\n");
while (true) {
  const line = (await rl.question("\x1b[36m> \x1b[0m").catch(() => "/exit")).trim(); // Ctrl+D / EOF
  if (!line) continue;
  if (line === "/exit") break;
  if (line === "/clear") { sessionId = undefined; console.log(dim("Session cleared.")); continue; }
  try {
    await runTurn(line);
  } catch (err) {
    console.error("\x1b[31mError:\x1b[0m", err instanceof Error ? err.message : err);
  }
}
rl.close();
