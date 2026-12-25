// One real ACP turn against an installed CLI (agy); run by e2e/acp-real.spec.ts only when ACP_REAL=1.
// Usage: tsx e2e/fixtures/acp-real-smoke.ts agy <cwd>. Prints one JSON line {models, events, text}.
import { clients } from "../../lib/agent.js";
import { newAcpSession, runAcpTurn, _resetAcpForTests, type ProviderId } from "../../lib/acp.js";

const provider = process.argv[2] as ProviderId, cwd = process.argv[3];
const events: string[] = [];
let text = "";
clients.add({
  write(chunk: string) {
    for (const line of String(chunk).split("\n")) {
      if (!line.startsWith("data: ")) continue;
      const e = JSON.parse(line.slice(6));
      if (e.type === "text") text += e.text;
      events.push(e.type === "result" ? `result:${e.subtype}` : e.type === "error" ? `error:${e.message}` : e.type);
    }
  },
} as any);

// Cheapest model: agy Hydrogen low.
const probe = await newAcpSession(provider, cwd);
const ids = probe.models.map((m) => m.id);
const model = ids.find((id) => /hydrogen/i.test(id) && /low/i.test(id)) ?? ids.find((id) => /hydrogen/i.test(id)) ?? ids[0];
const { sid } = await newAcpSession(provider, cwd, model);
await runAcpTurn({ sid, isNew: true, text: "Reply with exactly the word pong and nothing else. Do not use any tools.", images: [], title: "acp real smoke", cwd, model });
console.log(JSON.stringify({ model, models: ids.length, events: [...new Set(events)], text }));
_resetAcpForTests();
process.exit(0);
