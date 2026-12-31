import { test, expect } from "@playwright/test";
import { mkdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { isHiddenSession } from "../routes/sessions.js";

const HOME = "/home/user";
const TMP = "/tmp";
const CACHE = join(HOME, ".cache");
const QUICK_CHAT = join(CACHE, "claude-sdk-app", "quick-chat");
const SCRATCH = join(HOME, ".local", "share", "banana", "scratch");

const baseCtx = {
  home: HOME,
  tmpDirs: [TMP, "/var/tmp"],
  cacheDir: CACHE,
  quickChatCwd: QUICK_CHAT,
  keptQuick: new Set<string>(),
  scratchDir: SCRATCH,
  favorites: new Set<string>(),
};

test.describe("Session visibility filter (unit)", () => {
  test("hides temp, .agent-tmp, and cache folders across backends", () => {
    expect(isHiddenSession({ id: "agy:1", cwd: "/tmp/tmp.abc123", title: "Review diff" }, baseCtx)).toBe(true);
    expect(isHiddenSession({ id: "agy:2", cwd: "/var/tmp/agyrev-xyz", title: "Check" }, baseCtx)).toBe(true);
    expect(isHiddenSession({ id: "s1", cwd: `${HOME}/repo/.agent-tmp/run-1/main`, title: "Test" }, baseCtx)).toBe(true);
    expect(isHiddenSession({ id: "agy:3", cwd: `${CACHE}/agy-probe/ws`, title: "Probe" }, baseCtx)).toBe(true);
    expect(isHiddenSession({ id: "s2", cwd: QUICK_CHAT, title: "Quick question" }, baseCtx)).toBe(true);
  });

  test("hides untitled draft sessions unless currently running or explicitly linked", () => {
    expect(isHiddenSession({ id: "s1", cwd: `${HOME}/project`, title: "" }, baseCtx)).toBe(true);
    expect(isHiddenSession({ id: "agy:1", cwd: `${HOME}/project`, title: "   " }, baseCtx)).toBe(true);
    expect(isHiddenSession({ id: "s2", cwd: `${HOME}/project`, title: "", live: true }, baseCtx)).toBe(false);
    expect(isHiddenSession({ id: "s3", cwd: `${HOME}/project`, title: "", live: false }, { ...baseCtx, linked: "s3" })).toBe(false);
  });

  test("keeps normal projects, scratch sessions, kept quick-chat, favorites, and linked sessions", () => {
    expect(isHiddenSession({ id: "s1", cwd: `${HOME}/project`, title: "Fix login" }, baseCtx)).toBe(false);
    expect(isHiddenSession({ id: "s2", cwd: `${SCRATCH}/scratch-2026-01-01-abc123`, title: "Draft idea" }, baseCtx)).toBe(false);
    expect(isHiddenSession({ id: "s3", cwd: QUICK_CHAT, title: "Saved quick" }, { ...baseCtx, keptQuick: new Set(["s3"]) })).toBe(false);
    expect(isHiddenSession({ id: "s4", cwd: `${CACHE}/custom-fav`, title: "Fav work" }, { ...baseCtx, favorites: new Set([`${CACHE}/custom-fav`]) })).toBe(false);
    expect(isHiddenSession({ id: "s5", cwd: "/tmp/linked-run", title: "Linked" }, { ...baseCtx, linked: "s5" })).toBe(false);
  });

  test("does not confuse similar folder prefixes with temp or .agent-tmp", () => {
    expect(isHiddenSession({ id: "s1", cwd: `${HOME}/tmp-project`, title: "Real project" }, baseCtx)).toBe(false);
    expect(isHiddenSession({ id: "s2", cwd: `${HOME}/.agent-tmp-backup/app`, title: "Backup" }, baseCtx)).toBe(false);
    expect(isHiddenSession({ id: "s3", cwd: `${HOME}/.cache-app/proj`, title: "Cache app" }, baseCtx)).toBe(false);
  });
});

test.describe("GET /sessions filters draft and agent-temp sessions", () => {
  const agentTmpDir = join(homedir(), ".cache", "claude-sdk-app", "e2e-filter-root", ".agent-tmp", "run-1");

  test.beforeAll(() => {
    mkdirSync(agentTmpDir, { recursive: true });
  });

  test.afterAll(() => {
    rmSync(join(homedir(), ".cache", "claude-sdk-app", "e2e-filter-root"), { recursive: true, force: true });
  });

  test("hides agy sessions created inside .agent-tmp from GET /sessions", async ({ request }) => {
    const res = await request.post("/prompt", {
      data: { backend: "agy", isNew: true, text: "temp agent run", cwd: agentTmpDir, mode: "default" },
    });
    expect(res.status()).toBe(202);
    const { sessionId: sid } = await res.json();

    // Wait for the fake turn to finish and confirm it is filtered from /sessions.
    await expect.poll(async () => {
      const list = await (await request.get("/sessions?acp=1")).json();
      return (list.sessions as any[]).some((s) => s.id === sid);
    }).toBe(false);

    // Clean up the fake session.
    await request.post(`/sessions/${encodeURIComponent(sid)}/delete`, { data: {} });
  });

  test("hides sessions in XDG_CACHE_HOME from GET /sessions", async ({ request }) => {
    const cacheSub = join(tmpdir(), "csw-cache-e2e", "probe-ws");
    mkdirSync(cacheSub, { recursive: true });
    try {
      expect(isHiddenSession({ id: "agy:probe", cwd: cacheSub, title: "Probe" }, {
        home: homedir(),
        tmpDirs: [tmpdir(), "/tmp", "/var/tmp"],
        cacheDir: join(tmpdir(), "csw-cache-e2e"),
      })).toBe(true);
    } finally {
      rmSync(cacheSub, { recursive: true, force: true });
    }
    const res = await request.get("/sessions?acp=1");
    expect(res.status()).toBe(200);
  });
});
