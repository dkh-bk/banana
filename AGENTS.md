# Banana

Banana is a self-hosted workspace where coding agents work together, with Claude Code as the lead: chat with Claude from the browser or phone, bring in other agents (Antigravity over ACP, an OpenCode Go gateway) as backends or reviewers, hand a session from one agent to another, and watch background runs live.

This file holds the rules for agents working on this repo. How the code is laid out, and where new code goes: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Public repo: no private data

This repository is public. Every commit is published, and history cannot be taken back.

- Never commit personal or client data: names, emails, private hostnames or IPs, client or project names, real paths from your machine, tokens, keys, session content.
- Private values live in local files that git ignores (`.env`, `public/instances.json`, `.private-patterns`, `docs/plan-*.md`, `docs/mockups/`, `docs/specs/`). The repo only holds a `*.example` file or a short guide so each person can create their own.
- Tests, mockups, screenshots and docs use fake data (`example.com`, `/home/user/project`, `Acme`). Screenshots come from an empty sandbox, never from a real session list.
- New configuration is read from the environment and documented in `.env.example`; never hardcode a value that only fits one machine.
- Before each commit, read your own diff for the items above. The `pre-commit` and `pre-push` hooks in `.githooks/` check it too; never bypass them with `--no-verify`.

## The app you are running inside

Banana usually runs as a systemd user service on 127.0.0.1:3000 (unit `banana`), often behind Cloudflare Access. If you are an agent working through that web UI, **killing that server kills your own turn**:

- NEVER run `pkill -f tsx`, `pkill -f "tsx server.ts"`, `killall node`, `fuser -k 3000/tcp`, `npm run update`, or `systemctl --user restart/stop banana`.
- To test, run `npx playwright test`: it starts its own server on port 3199 and stops it afterwards. Only kill by that port (`fuser -k 3199/tcp`) if a test server is stuck.
- `routes/*.ts` hot-reloads (no restart; a syntax error keeps the old version, see the service log). After editing `server.ts`, `lib/` or `routes/terminal.ts`, ask the user to restart the service themselves (`npm run update`). `public/` changes need only a page reload.

## Always work in a git worktree

Several agent sessions may work on this repo at the same time. The main checkout (the one the live service runs from) stays on `main` and is used only to merge; never edit files or do feature work there:

- Start each task in its own worktree on a new branch: from the main checkout `git worktree add ../banana-wt/<branch> -b <branch> main`, then `ln -s "$PWD/node_modules" ../banana-wt/<branch>/node_modules` (no install needed). Do all edits, checks and commits there.
- Pick a branch name not already in `git worktree list` / `git branch`; never touch another session's worktree or branch.
- `npx playwright test` uses fixed port 3199: if it is busy, another session is testing, so wait and retry instead of killing it.
- When done: commit in the worktree, then in the main checkout `git merge <branch>` and `git push`, then `git worktree remove ../banana-wt/<branch>` and `git branch -d <branch>`, then `git worktree prune`. Leave nothing behind, also when a task is abandoned.

## Checks

- Do not run the full e2e suite by default (it can take over 10 minutes). Small change: `tsc`, plus at most the few related tests (`npx playwright test e2e/<file>.spec.ts -g "<title>"`). Bigger or risky change (`lib/`, `routes/`, SSE/agent flow, many files): ask the user first whether to run the full suite or only the related specs.
- `npx tsc --noEmit` (type check)
- `npx playwright test` (e2e; the "Agent" tests make real Haiku calls). Sessions the tests create (logged by the test server, e2e-sandbox folders, test-only titles) are deleted before and after the suite by `e2e/cleanup.ts`; a test that leaves a new kind of session behind should log it via `logTestSession` (`lib/e2e-log.ts`).
- ACP tests run offline against `e2e/fixtures/fake-acp.mjs` (the test server sets `ACP_FAKE=1`). `ACP_REAL=1 npx playwright test e2e/acp-real.spec.ts` makes one real agy + opencode call on the cheapest models.

## Light, smooth, useful first

The first rule for every change: the app must be light and smooth, and each part must be useful.

- No decoration: no 3D scenes, seasonal effects, animated mascots, glows, sound effects by default, or entrance animations.
- Something may move only to say that work is in progress, as one small spinner; states are told with text and color. No infinite animation while the app is idle.
- When a feature is only nice to look at, leave it out; do not add a setting for it.

## Machine resources (every feature)

Banana and its plugin tools run all day on a developer laptop next to the IDE, browsers and other agents. Every new feature, plugin or tool must keep RAM, CPU and app performance in mind:

- Plan and design docs state the cost: extra processes, expected RAM, background work (polling, timers, watchers) and its interval.
- Prefer no new long-running process; when a tool needs one, it must be optional, start only when enabled, and stay idle (no busy loops, no tight polling; back off when nothing changes).
- Load lazily: plugin code, data and heavy views are fetched only when opened; nothing hidden keeps rendering or polling. Stop timers and streams when a view or tab is closed or hidden.
- Bound everything that grows: caches, logs, in-memory lists, child processes (cap concurrency, kill on exit).
- Keep the UI fast: no full re-render on every event, paginate or virtualise long lists, no new heavy front-end dependency without asking.
- Before merging a feature that adds a process or background work, measure it (RSS and CPU at idle, e.g. `ps -o rss,pcpu`) and put the numbers in the plan or the commit message.

## Mockup before planning

Before writing a plan for any feature that changes the UI, first build a static HTML mockup in `docs/mockups/<feature>.html`, viewable at `/mockups/<feature>.html` on the running app (link `/app.css` and the `/vendor/` fonts, fake data, CSS/SVG animations shown as they would run). Show it to the user and get approval; only then write or finalize `docs/plan-<feature>.md`. `docs/plan-*.md`, `docs/mockups/` and `docs/specs/` are local-only (gitignored).
