// Minimal stdio MCP server keeping a key/value map in RAM (e2e fixture).
import readline from "node:readline";
const store = new Map();
const out = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const tools = [
  { name: "put", description: "Store value under key (in memory)", inputSchema: { type: "object", properties: { key: { type: "string" }, value: { type: "string" } }, required: ["key", "value"] } },
  { name: "get", description: "Read value of key (in memory)", inputSchema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] } },
];
readline.createInterface({ input: process.stdin }).on("line", (l) => {
  let m; try { m = JSON.parse(l); } catch { return; }
  if (m.id === undefined) return;
  if (m.method === "initialize") return out({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "state", version: "0" } } });
  if (m.method === "tools/list") return out({ jsonrpc: "2.0", id: m.id, result: { tools } });
  if (m.method === "tools/call") {
    const { name, arguments: a } = m.params;
    if (name === "put") store.set(a.key, a.value);
    const text = name === "put" ? `stored (mcp pid ${process.pid})` : `value=${store.get(a.key) ?? "MISSING"} (mcp pid ${process.pid})`;
    return out({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text }] } });
  }
  out({ jsonrpc: "2.0", id: m.id, result: {} });
});
