// Scripted ACP (Agent Client Protocol) agent for offline tests.
// Speaks newline-delimited JSON-RPC 2.0 over stdin/stdout with no external dependencies.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, isAbsolute, resolve } from "node:path";

const argIdx = process.argv.indexOf("--provider");
const provider = argIdx >= 0 && process.argv[argIdx + 1] ? process.argv[argIdx + 1] : "agy";

const STATE_FILE = join(tmpdir(), `fake-acp-${provider}-${process.ppid}.json`);
const EXIT_FLAG = join(tmpdir(), `fake-acp-exit-${provider}.flag`);

const MODELS = [
  { modelId: "fake-neon", name: "Fake Neon" },
  { modelId: "fake-hydrogen", name: "Fake Hydrogen" },
];

const MODES = [
  { id: "default", name: "Default", description: "Ask before running commands" },
  { id: "accept-edits", name: "Accept Edits", description: "Auto-accept file edits" },
  { id: "auto", name: "Auto", description: "Auto mode" },
  { id: "plan", name: "Plan", description: "Plan only" },
];

function genSessionId() {
  return randomUUID();
}

/** @type {Map<string, { sessionId: string, cwd: string, title: string, updatedAt: string, model: string, mode: string, history: object[] }>} */
const sessions = new Map();

function loadState() {
  try {
    const raw = JSON.parse(readFileSync(STATE_FILE, "utf8"));
    for (const s of raw) sessions.set(s.sessionId, s);
  } catch { /* first run */ }
}

function saveState() {
  try {
    writeFileSync(STATE_FILE, JSON.stringify([...sessions.values()]));
  } catch { /* ignore tmp write errors */ }
}

loadState();

function writeMsg(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function respond(id, result) {
  writeMsg({ jsonrpc: "2.0", id, result });
}

function respondError(id, code, message) {
  writeMsg({ jsonrpc: "2.0", id, error: { code, message } });
}

let reqSeq = 1;
const clientPending = new Map();

function sendRequest(method, params) {
  const id = reqSeq++;
  return new Promise((resolve, reject) => {
    clientPending.set(id, { resolve, reject });
    writeMsg({ jsonrpc: "2.0", id, method, params });
  });
}

function emitUpdate(session, update) {
  session.history.push(update);
  session.updatedAt = new Date().toISOString();
  saveState();
  writeMsg({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: session.sessionId, update },
  });
}

const activeCancels = new Map();
let toolSeq = 1;

async function handlePrompt(id, params) {
  const session = sessions.get(params?.sessionId);
  if (!session) return respondError(id, -32001, `Unknown session: ${params?.sessionId}`);

  const parts = Array.isArray(params?.prompt) ? params.prompt : [];
  const text = parts.filter((p) => p?.type === "text" && typeof p.text === "string").map((p) => p.text).join("\n");

  session.history.push({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
  session.updatedAt = new Date().toISOString();
  saveState();

  if (text.includes("crash")) {
    process.exit(3);
  }

  if (text.includes("quota")) {
    return respondError(id, -32000, "RESOURCE_EXHAUSTED: quota exceeded");
  }

  if (text.includes("ignorecancel")) return; // never answers, not even a cancel

  if (text.includes("whoami")) {
    emitUpdate(session, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `model=${session.model} mode=${session.mode}` } });
    return respond(id, { stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } });
  }

  if (text.includes("slow")) {
    const slowToolId = `tc-${toolSeq++}`;
    emitUpdate(session, {
      sessionUpdate: "tool_call",
      toolCallId: slowToolId,
      kind: "read",
      title: "read_file plan.md",
      rawInput: { path: "plan.md" },
      status: "in_progress",
    });
    emitUpdate(session, { sessionUpdate: "tool_call_update", toolCallId: slowToolId, status: "completed", rawOutput: { output: "ok" } });
    let cancelled = false;
    let timer = null;
    let wake = null;
    activeCancels.set(session.sessionId, () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      wake?.();
    });
    try {
      for (let i = 0; i < 50; i++) {
        if (cancelled) break;
        emitUpdate(session, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "tick " } });
        await new Promise((r) => {
          wake = r;
          timer = setTimeout(r, 100);
        });
      }
      if (cancelled) {
        return respond(id, { stopReason: "cancelled" });
      }
      return respond(id, { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 50, totalTokens: 60 } });
    } finally {
      activeCancels.delete(session.sessionId);
    }
  }

  // "writeto <path> ..." asks to edit each path, then writes it through the client when allowed. An absolute
  // path is only reported (the real agent writes it itself). "hook <rule>": a guard hook forced the question.
  const rules = text.match(/hook (\S+)/)?.[1];
  const writeTargets = [...text.matchAll(/writeto (\S+)/g)].map((m) => m[1]);
  if (writeTargets.length) {
    const out = [];
    for (const path of writeTargets) {
      const res = await sendRequest("session/request_permission", {
        sessionId: session.sessionId,
        toolCall: { toolCallId: `tc-${toolSeq++}`, title: `write_file ${path}`, kind: "edit", locations: [{ path: resolve(session.cwd, path) }], rawInput: { path } },
        ...(rules && { _meta: { antigravity: { autoReview: { trigger: { type: "force_ask_hook", detail: rules.split("+").map((r) => `${r} :: ${path}`).join("; ") } } } } }),
        options: [{ optionId: "once", kind: "allow_once", name: "Allow once" }, { optionId: "reject", kind: "reject_once", name: "Reject" }],
      }).catch(() => ({ outcome: { outcome: "cancelled" } }));
      const allowed = res?.outcome?.outcome === "selected" && res.outcome.optionId === "once";
      let wrote = false;
      if (allowed && isAbsolute(path)) wrote = true;
      else if (allowed) wrote = await sendRequest("fs/write_text_file", { sessionId: session.sessionId, path: join(session.cwd, path), content: "# note\n" }).then(() => true, () => false);
      out.push(`${path}:${wrote ? "wrote" : "refused"}`);
    }
    emitUpdate(session, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: out.join(" ") } });
    return respond(id, { stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } });
  }

  // "asks read|execute": like the real agy, a refused permission ends the turn normally, with no answer.
  const asks = text.match(/asks (read|execute)/)?.[1];
  if (asks) {
    if (text.includes("preface")) emitUpdate(session, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Let me look." } });
    const res = await sendRequest("session/request_permission", {
      sessionId: session.sessionId,
      toolCall: { toolCallId: `tc-${toolSeq++}`, title: asks === "read" ? "File ../other/note.txt" : "npm test", kind: asks, rawInput: {} },
      options: [{ optionId: "allow", kind: "allow_once", name: "Allow" }, { optionId: "deny", kind: "reject_once", name: "Deny" }],
    }).catch(() => null);
    if (res?.outcome?.optionId === "allow") emitUpdate(session, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "It says PAPAYA." } });
    return respond(id, { stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 0, totalTokens: 1 } });
  }

  if (text.includes("permission")) {
    const toolCallId = `tc-${toolSeq++}`;
    let res;
    try {
      res = await sendRequest("session/request_permission", {
        sessionId: session.sessionId,
        toolCall: {
          toolCallId,
          title: "run_command npm test",
          kind: "execute",
          rawInput: { command: "npm test" },
        },
        options: [
          { optionId: "once", kind: "allow_once", name: "Allow once" },
          { optionId: "always", kind: "allow_always", name: "Allow always" },
          { optionId: "reject", kind: "reject_once", name: "Reject" },
        ],
      });
    } catch {
      res = { outcome: { outcome: "cancelled" } };
    }

    emitUpdate(session, {
      sessionUpdate: "tool_call",
      toolCallId,
      kind: "execute",
      title: "run_command npm test",
      rawInput: { command: "npm test" },
      status: "in_progress",
    });

    const outcome = res?.outcome;
    const allowed = outcome?.outcome === "selected" && (outcome.optionId === "once" || outcome.optionId === "always");
    if (text.includes("writefile")) {
      const wId = `tc-${toolSeq++}`;
      let wErr = null;
      try {
        await sendRequest("fs/write_text_file", { sessionId: session.sessionId, path: join(session.cwd, "written.txt"), content: "hi" });
      } catch (e) {
        wErr = e;
      }
      emitUpdate(session, { sessionUpdate: "tool_call", toolCallId: wId, kind: "edit", title: "write_file written.txt", rawInput: { path: "written.txt" }, status: "in_progress" });
      emitUpdate(session, {
        sessionUpdate: "tool_call_update",
        toolCallId: wId,
        status: wErr ? "failed" : "completed",
        rawOutput: { output: wErr ? String(wErr.message || wErr) : "ok" },
      });
    }
    if (allowed) {
      emitUpdate(session, {
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
        rawOutput: { output: "tests passed" },
      });
      emitUpdate(session, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Allowed." } });
    } else {
      emitUpdate(session, {
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "failed",
        rawOutput: { output: "Permission denied" },
      });
      emitUpdate(session, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Denied." } });
    }
    return respond(id, { stopReason: "end_turn", usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 } });
  }

  // Default scripted turn.
  const toolCallId = `tc-${toolSeq++}`;
  const title = text.slice(0, 30);
  session.title = title;
  emitUpdate(session, {
    sessionUpdate: "available_commands_update",
    availableCommands: [{ name: "goal", description: "Run until the goal is finished" }],
  });
  emitUpdate(session, { sessionUpdate: "session_info_update", title });
  emitUpdate(session, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Thinking about it." } });
  emitUpdate(session, {
    sessionUpdate: "tool_call",
    toolCallId,
    kind: "edit",
    title: "write_file hello.txt",
    rawInput: { path: "hello.txt" },
    status: "in_progress",
  });
  emitUpdate(session, {
    sessionUpdate: "tool_call_update",
    toolCallId,
    status: "completed",
    rawOutput: { output: "ok" },
  });
  emitUpdate(session, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello " } });
  emitUpdate(session, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "from fake ACP." } });
  emitUpdate(session, { sessionUpdate: "usage_update", used: 1234, size: 1048576 });

  respond(id, { stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } });
}

function handleMessage(msg) {
  // Response from client to one of our requests (e.g. session/request_permission).
  if (msg.id !== undefined && msg.method === undefined) {
    const p = clientPending.get(msg.id);
    if (!p) return;
    clientPending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
    else p.resolve(msg.result);
    return;
  }

  const { id, method, params } = msg;

  // Notifications (no id).
  if (id === undefined) {
    if (method === "session/cancel") {
      const cancel = activeCancels.get(params?.sessionId);
      cancel?.();
    }
    return;
  }

  if (method === "initialize") {
    return respond(id, {
      protocolVersion: 1,
      agentCapabilities: { loadSession: true },
      agentInfo: { name: `fake-${provider}`, version: "1.0.0" },
    });
  }

  if (method === "session/new") {
    if (existsSync(EXIT_FLAG)) process.exit(1);
    const sessionId = genSessionId();
    const session = {
      sessionId,
      cwd: params?.cwd || process.cwd(),
      title: "",
      updatedAt: new Date().toISOString(),
      model: MODELS[0].modelId,
      mode: MODES[0].id,
      history: [],
    };
    sessions.set(sessionId, session);
    saveState();
    return respond(id, {
      sessionId,
      models: { currentModelId: session.model, availableModels: MODELS },
      modes: { currentModeId: session.mode, availableModes: MODES },
      configOptions: [],
    });
  }

  if (method === "session/set_model") {
    const session = sessions.get(params?.sessionId);
    if (!session) return respondError(id, -32001, `Unknown session: ${params?.sessionId}`);
    session.model = params.modelId;
    saveState();
    return respond(id, {});
  }

  if (method === "session/set_mode") {
    const session = sessions.get(params?.sessionId);
    if (!session) return respondError(id, -32001, `Unknown session: ${params?.sessionId}`);
    session.mode = params.modeId;
    saveState();
    return respond(id, {});
  }

  if (method === "session/list") {
    const cwd = params?.cwd;
    const list = [...sessions.values()]
      .filter((s) => !cwd || s.cwd === cwd)
      .map(({ sessionId, cwd: c, title, updatedAt }) => ({ sessionId, cwd: c, title, updatedAt }));
    return respond(id, { sessions: list });
  }

  if (method === "session/delete") {
    const session = sessions.get(params?.sessionId);
    if (!session) return respondError(id, -32001, `Unknown session: ${params?.sessionId}`);
    sessions.delete(params.sessionId);
    saveState();
    return respond(id, { ok: true });
  }

  if (method === "session/load") {
    const session = sessions.get(params?.sessionId);
    if (!session) return respondError(id, -32001, `Unknown session: ${params?.sessionId}`);
    for (const update of session.history) {
      writeMsg({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: session.sessionId, update },
      });
    }
    return respond(id, {});
  }

  if (method === "session/prompt") {
    handlePrompt(id, params).catch((err) => respondError(id, -32000, err instanceof Error ? err.message : String(err)));
    return;
  }

  respondError(id, -32601, `Method not found: ${method}`);
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    try {
      handleMessage(JSON.parse(line));
    } catch { /* ignore malformed input */ }
  }
});
process.stdin.on("end", () => process.exit(0));
