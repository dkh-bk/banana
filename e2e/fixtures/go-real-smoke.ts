// One real Go turn on the OpenCode Go gateway; run by e2e/go-real.spec.ts only when GO_REAL=1.
// Usage: tsx e2e/fixtures/go-real-smoke.ts <cwd>. Prints one JSON line {models, events, text}.
import { randomUUID } from "node:crypto";
import { clients, runTurn } from "../../lib/agent.js";
import { goModels } from "../../lib/go.js";
import { logTestSession } from "../../lib/e2e-log.js";

const cwd = process.argv[2] || process.cwd();
const events: string[] = [];
let text = "";
let finish: () => void;
const done = new Promise<void>((r) => { finish = r; });
clients.add({
  write(chunk: string) {
    for (const line of String(chunk).split("\n")) {
      if (!line.startsWith("data: ")) continue;
      const e = JSON.parse(line.slice(6));
      if (e.type === "text") text += e.text;
      events.push(e.type === "result" ? `result:${e.subtype}` : e.type === "error" ? `error:${e.message}` : e.type);
      if (e.type === "idle") finish?.();
    }
  },
} as any);

const models = await goModels();
const sid = randomUUID();
logTestSession(sid);
runTurn({ sid, isNew: true, text: "Reply with exactly the word pong and nothing else. Do not use any tools.", images: [], title: "go real smoke", cwd, backend: "go", model: "deepseek-v4.1-flash", mode: "default" });
await Promise.race([done, new Promise((r) => setTimeout(r, 120_000))]);
console.log(JSON.stringify({ models: models.length, events: [...new Set(events)], text }));
process.exit(0);
