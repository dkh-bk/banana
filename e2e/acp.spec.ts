import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

process.env.ACP_FAKE = "1";

type SseEvent = { type: string; sid?: string; [k: string]: any };

let acp: typeof import("../lib/acp.js");
let agent: typeof import("../lib/agent.js");

test.beforeAll(async () => {
  acp = await import("../lib/acp.js");
  agent = await import("../lib/agent.js");
});

test.afterAll(() => {
  acp?._resetAcpForTests();
});

function captureSse(onEvent?: (e: SseEvent) => void) {
  const events: SseEvent[] = [];
  const fakeRes = {
    write(chunk: string) {
      for (const line of String(chunk).split("\n")) {
        if (!line.startsWith("data: ")) continue;
        const parsed = JSON.parse(line.slice(6)) as SseEvent;
        events.push(parsed);
        onEvent?.(parsed);
      }
      return true;
    },
  } as unknown as ServerResponse;
  agent.clients.add(fakeRes);
  return {
    events,
    stop() {
      agent.clients.delete(fakeRes);
    },
  };
}

test.describe("ACP core (fake agent, node-level)", () => {
  test("new agy session + default turn streams expected events and merges run log", async () => {
    const cwd = tmpdir();
    const { sid, models, modes } = await acp.newAcpSession("agy", cwd);
    expect(acp.ACP_ID.test(sid)).toBe(true);
    expect(models.map((m) => m.id)).toEqual(["fake-neon", "fake-hydrogen"]);
    expect(modes.map((m) => m.id)).toContain("default");

    let runLogSnapshot: any[] = [];
    const cap = captureSse((e) => {
      if (e.sid === sid && e.type === "result") {
        runLogSnapshot = [...(acp.acpRuns.get(sid)?.events ?? [])];
      }
    });

    try {
      await acp.runAcpTurn({
        sid,
        isNew: true,
        text: "Say hello",
        images: [],
        title: "Say hello",
        cwd,
        model: "fake-neon",
        mode: "default",
      });
    } finally {
      cap.stop();
    }

    const mine = cap.events.filter((e) => e.sid === sid);
    // Collapse consecutive text chunks to check event ordering.
    const types: string[] = [];
    for (const e of mine) {
      if (e.type === "text" && types[types.length - 1] === "text") continue;
      types.push(e.type);
    }
    expect(types).toEqual([
      "busy",
      "user",
      "thinking",
      "tool",
      "tool_result",
      "text",
      "context",
      "result",
      "idle",
    ]);

    const resultEv = mine.find((e) => e.type === "result");
    expect(resultEv?.subtype).toBe("success");
    expect(resultEv?.backend).toBe("agy");

    const mergedTextInRunLog = runLogSnapshot.filter((e) => e.type === "text");
    expect(mergedTextInRunLog).toHaveLength(1);
    expect(mergedTextInRunLog[0].text).toBe("Hello from fake ACP.");

    expect(acp.acpCommands(sid).some((c) => c.name === "goal")).toBe(true);
    expect(acp.acpContext(sid)).toEqual({ used: 1234, size: 1048576 });
  });

  test("permission allow (y) and deny (n) via pending map", async () => {
    const cwd = tmpdir();
    const { sid } = await acp.newAcpSession("agy", cwd);

    // Allow ("y")
    const capAllow = captureSse((e) => {
      if (e.sid === sid && e.type === "permission") {
        const entry = agent.pending.get(e.id);
        expect(entry).toBeDefined();
        entry!.answer("y");
      }
    });
    try {
      await acp.runAcpTurn({ sid, isNew: true, text: "test permission allow", images: [], title: "perm", cwd });
    } finally {
      capAllow.stop();
    }

    const allowEvs = capAllow.events.filter((e) => e.sid === sid);
    expect(allowEvs.some((e) => e.type === "permission" && e.name === "run_command npm test")).toBe(true);
    expect(allowEvs.some((e) => e.type === "permission_done")).toBe(true);
    expect(allowEvs.find((e) => e.type === "tool_result")?.isError).toBe(false);
    expect(allowEvs.filter((e) => e.type === "text").map((e) => e.text).join("")).toBe("Allowed.");

    // Deny ("n")
    const capDeny = captureSse((e) => {
      if (e.sid === sid && e.type === "permission") {
        agent.pending.get(e.id)?.answer("n");
      }
    });
    try {
      await acp.runAcpTurn({ sid, isNew: false, text: "test permission deny", images: [], title: "perm", cwd });
    } finally {
      capDeny.stop();
    }

    const denyEvs = capDeny.events.filter((e) => e.sid === sid);
    expect(denyEvs.some((e) => e.type === "permission")).toBe(true);
    expect(denyEvs.some((e) => e.type === "permission_done")).toBe(true);
    expect(denyEvs.find((e) => e.type === "tool_result")?.isError).toBe(true);
    expect(denyEvs.filter((e) => e.type === "text").map((e) => e.text).join("")).toBe("Denied.");
  });

  test("interrupt during slow turn cancels cleanly and process remains usable", async () => {
    const cwd = tmpdir();
    const { sid } = await acp.newAcpSession("agy", cwd);

    let interrupted = false;
    const cap = captureSse((e) => {
      if (e.sid === sid && e.type === "text" && !interrupted) {
        interrupted = true;
        acp.interruptAcp(sid);
      }
    });
    try {
      await acp.runAcpTurn({ sid, isNew: true, text: "slow stream", images: [], title: "slow", cwd });
    } finally {
      cap.stop();
    }

    const mine = cap.events.filter((e) => e.sid === sid);
    const errEv = mine.find((e) => e.type === "error");
    expect(errEv?.message).toMatch(/interrupted/i);
    expect(mine[mine.length - 1]?.type).toBe("idle");

    // Process is still usable for a subsequent turn.
    const capNext = captureSse();
    try {
      await acp.runAcpTurn({ sid, isNew: false, text: "after cancel", images: [], title: "after", cwd });
    } finally {
      capNext.stop();
    }
    const nextMine = capNext.events.filter((e) => e.sid === sid);
    expect(nextMine.find((e) => e.type === "result")?.subtype).toBe("success");
    expect(nextMine[nextMine.length - 1]?.type).toBe("idle");
  });

  test.describe("edits outside the session folder", () => {
    let root: string, repo: string, wt: string;
    test.beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), "acp-wt-"));
      repo = join(root, "repo"); wt = join(root, "wt");
      await mkdir(repo); await mkdir(join(root, "other"));
      const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { stdio: "ignore" });
      git("init"); git("commit", "--allow-empty", "--no-verify", "-m", "init"); git("worktree", "add", wt, "-b", "wt");
      await symlink(join(root, "other"), join(wt, "link"));
      await symlink(join(root, "missing.txt"), join(wt, "dangling"));
    });
    test.afterAll(() => rm(root, { recursive: true, force: true }));

    // Runs one turn, answers each question with `reply`, returns how many were asked and the agent's report.
    async function edit(sid: string, text: string, mode: string, reply = "n") {
      const cap = captureSse((e) => { if (e.sid === sid && e.type === "permission") agent.pending.get(e.id)?.answer(reply); });
      try { await acp.runAcpTurn({ sid, isNew: false, text, images: [], title: "edit", cwd: repo, mode }); } finally { cap.stop(); }
      const mine = cap.events.filter((e) => e.sid === sid);
      return { asked: mine.filter((e) => e.type === "permission").length, out: mine.filter((e) => e.type === "text").map((e) => e.text).join("") };
    }
    const session = async () => (await acp.newAcpSession("agy", repo)).sid;

    test("Auto and Accept edits answer for another worktree of the same repo", async () => {
      const sid = await session(), file = join(wt, "new", "a.ts");
      for (const mode of ["auto", "accept-edits"]) for (const hook of ["", " hook write-outside"]) {
        expect(await edit(sid, `writeto ${file}${hook}`, mode), mode + hook).toEqual({ asked: 0, out: `${file}:wrote` });
      }
    });

    test("everything else still asks", async () => {
      const sid = await session(), file = join(wt, "a.ts");
      for (const [why, text, mode] of [
        ["another folder", `writeto ${join(root, "other", "a.ts")}`, "auto"],
        ["a sibling with the same prefix", `writeto ${wt}-2/a.ts`, "auto"],
        ["a link out of the worktree", `writeto ${join(wt, "link", "a.ts")}`, "auto"],
        ["a dangling link", `writeto ${join(wt, "dangling")}`, "auto"],
        ["git internals", `writeto ${join(repo, ".git", "hooks", "pre-commit")}`, "auto"],
        ["another guard rule", `writeto ${file} hook read-secret+write-outside`, "auto"],
        ["manual mode", `writeto ${file}`, "default"],
      ]) expect((await edit(sid, text, mode)).asked, why).toBe(1);
    });

    test("Always for this session is remembered for edits, in that session only", async () => {
      const sid = await session(), file = join(root, "other", "a.ts");
      expect(await edit(sid, `writeto ${file} writeto ${file}`, "default", "a")).toEqual({ asked: 1, out: `${file}:wrote ${file}:wrote` });
      expect((await edit(sid, `writeto ${file}`, "auto")).asked).toBe(0);
      expect((await edit(sid, `writeto ${file} hook read-secret+write-outside`, "auto")).asked).toBe(1);
      expect((await edit(await session(), `writeto ${file}`, "auto")).asked).toBe(1);
    });
  });

  test("model and mode switch between turns reach the agent", async () => {
    const cwd = tmpdir();
    const { sid } = await acp.newAcpSession("agy", cwd, "fake-neon", "default");
    const cap = captureSse();
    try {
      await acp.runAcpTurn({ sid, isNew: false, text: "whoami", images: [], title: "w", cwd, model: "fake-hydrogen", mode: "plan" });
    } finally {
      cap.stop();
    }
    const text = cap.events.filter((e) => e.sid === sid && e.type === "text").map((e) => e.text).join("");
    expect(text).toBe("model=fake-hydrogen mode=plan");
  });

  test("resume across new process loads history via session/load and runs next turn", async () => {
    const cwd = tmpdir();
    const { sid } = await acp.newAcpSession("agy", cwd);
    await acp.runAcpTurn({ sid, isNew: true, text: "first turn", images: [], title: "first", cwd });

    // Kill all processes and clear loaded-session memory.
    acp._resetAcpForTests();

    // loadAcpHistory should replay from the new process without emitting to SSE.
    const capHistory = captureSse();
    let history: any[];
    try {
      history = await acp.loadAcpHistory(sid, cwd);
    } finally {
      capHistory.stop();
    }

    expect(capHistory.events.filter((e) => e.sid === sid)).toHaveLength(0);
    expect(history.some((e) => e.type === "user" && e.text === "first turn")).toBe(true);
    expect(history.some((e) => e.type === "text" && e.text === "Hello from fake ACP.")).toBe(true);

    // A second turn with isNew: false works on the new process.
    const capTurn2 = captureSse();
    try {
      await acp.runAcpTurn({ sid, isNew: false, text: "second turn", images: [], title: "second", cwd });
    } finally {
      capTurn2.stop();
    }
    const turn2Evs = capTurn2.events.filter((e) => e.sid === sid);
    expect(turn2Evs.find((e) => e.type === "result")?.subtype).toBe("success");
    expect(turn2Evs[turn2Evs.length - 1]?.type).toBe("idle");
  });

  test("crash mid-turn emits error and idle, and next call respawns", async () => {
    const cwd = tmpdir();
    const { sid } = await acp.newAcpSession("agy", cwd);

    const capCrash = captureSse();
    try {
      await acp.runAcpTurn({ sid, isNew: true, text: "please crash now", images: [], title: "crash", cwd });
    } finally {
      capCrash.stop();
    }

    const crashEvs = capCrash.events.filter((e) => e.sid === sid);
    const errEv = crashEvs.find((e) => e.type === "error");
    expect(errEv?.message).toMatch(/exited/i);
    expect(crashEvs[crashEvs.length - 1]?.type).toBe("idle");

    // Next call respawns cleanly.
    const { sid: sid2 } = await acp.newAcpSession("agy", cwd);
    const capRespawn = captureSse();
    try {
      await acp.runAcpTurn({ sid: sid2, isNew: true, text: "back online", images: [], title: "ok", cwd });
    } finally {
      capRespawn.stop();
    }
    const respawnEvs = capRespawn.events.filter((e) => e.sid === sid2);
    expect(respawnEvs.find((e) => e.type === "result")?.subtype).toBe("success");
    expect(respawnEvs[respawnEvs.length - 1]?.type).toBe("idle");
  });

  test("listing sessions does not start the agent unless asked, and keeps the last rows across a restart", async () => {
    const prev = process.env.ACP_CACHE_FILE;
    const dir = await mkdtemp(join(tmpdir(), "acp-cache-"));
    process.env.ACP_CACHE_FILE = join(dir, "acp.json");
    try {
      acp._resetAcpForTests();
      expect(await acp.listAllAcpSessions(false)).toEqual([]);
      expect(acp._acpRunning("agy")).toBe(false);

      const { sid } = await acp.newAcpSession("agy", tmpdir());
      await expect.poll(async () => (await acp.listAllAcpSessions(true)).map((r) => r.sid)).toContain(sid);

      acp._resetAcpForTests(); // server restart
      const rows = await acp.listAllAcpSessions(false);
      expect(rows.map((r) => r.sid)).toContain(sid);
      expect(acp.acpSessionCwd(sid)).toBe(rows.find((r) => r.sid === sid)!.cwd);
      await acp.acpBackends(); // models are cached: no probe either
      expect(acp._acpRunning("agy")).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.ACP_CACHE_FILE; else process.env.ACP_CACHE_FILE = prev;
      acp._resetAcpForTests();
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("ACP_FAKE without ACP_CACHE_FILE never writes fake models to the live cache", async () => {
    const prev = process.env.ACP_CACHE_FILE;
    delete process.env.ACP_CACHE_FILE;
    try {
      await acp.newAcpSession("agy", tmpdir());
      const liveCache = join(homedir(), ".cache", "claude-sdk-app", "acp-backends.json");
      let raw = "";
      try {
        raw = await readFile(liveCache, "utf8");
      } catch { /* missing is expected */ }
      expect(raw).not.toContain("fake-neon");
    } finally {
      if (prev !== undefined) process.env.ACP_CACHE_FILE = prev;
    }
  });
});
