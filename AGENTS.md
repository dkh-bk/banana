# claude-sdk-app

Mini Claude Code web UI on the Claude Agent SDK (Node stdlib + SDK, no build step).

- `server.ts`: tiny entry, dispatches to route modules. Rarely needs editing.
- `routes/<feature>.ts`: each exports `routes: Route[]` (`{ method, match, handle }`). New feature = new file + one line in `server.ts`.
- `lib/http.ts` (helpers, `safeDir`, `trusted`), `lib/agent.ts` (SDK runs, SSE events, permissions), `lib/push.ts` (Web Push).
- `lib/acp.ts`: ACP agent backend besides Claude (`agy` = Antigravity), one shared stdio process, events mapped onto the same SSE types. Session id `agy:<id>`; bare UUID = Claude. Plan: `docs/plan-acp-backends.md`.
- `public/index.html`: markup only. Styles in `public/app.css`; scripts in `public/js/*.js` (classic scripts sharing globals, loaded in order at the end of index.html: core → plugins → sidebar → account → search → composer → slash → events → files → terminal → main). A new file needs a `<script>` tag there.
- `plugins/<id>/`: optional client add-ons with `plugin.json` manifest; server routes in `routes/plugins.ts`, client loader/API in `public/js/plugins.js`, guide in `docs/plugins.md`.

## The app you are running inside

This app is served by the systemd user service `claude-sdk-web` on 127.0.0.1:3000 (typically public at a public hostname behind Cloudflare Access). If you are an agent working through that web UI, **killing that server kills your own turn**:

- NEVER run `pkill -f tsx`, `pkill -f "tsx server.ts"`, `killall node`, `fuser -k 3000/tcp`, `npm run update`, or `systemctl --user restart/stop claude-sdk-web`.
- To test, run `npx playwright test`: it starts its own server on port 3199 and stops it afterwards. Only kill by that port (`fuser -k 3199/tcp`) if a test server is stuck.
- `routes/*.ts` hot-reloads (no restart; a syntax error keeps the old version, see the service log). After editing `server.ts`, `lib/` or `routes/terminal.ts`, ask the user to restart the service themselves (`npm run update`). `public/` changes need only a page reload.

## Always work in a git worktree

Several agent sessions may work on this repo at the same time. The main checkout (`~/claude-sdk-app`, which the live service runs from) stays on `main` and is used only to merge; never edit files or do feature work there:

- Start each task in its own worktree on a new branch: `git worktree add ../claude-sdk-app-wt/<branch> -b <branch> main`, then `ln -s ~/claude-sdk-app/node_modules ../claude-sdk-app-wt/<branch>/node_modules` (no install needed). Do all edits, checks and commits there.
- Pick a branch name not already in `git worktree list` / `git branch`; never touch another session's worktree or branch.
- `npx playwright test` uses fixed port 3199: if it is busy, another session is testing, so wait and retry instead of killing it.
- When done: commit in the worktree, then in the main checkout `git merge <branch>` and `git push`, then `git worktree remove ../claude-sdk-app-wt/<branch>` and `git branch -d <branch>`, then `git worktree prune`. Leave nothing behind, also when a task is abandoned.

## Checks

- Do not run the full e2e suite by default (it can take over 10 minutes). Small change: `tsc`, plus at most the few related tests (`npx playwright test e2e/<file>.spec.ts -g "<title>"`). Bigger or risky change (`lib/`, `routes/`, SSE/agent flow, many files): ask the user first whether to run the full suite or only the related specs.
- `npx tsc --noEmit` (type check)
- `npx playwright test` (e2e; the "Agent" tests make real Haiku calls). Sessions the tests create (logged by the test server, e2e-sandbox folders, test-only titles) are deleted before and after the suite by `e2e/cleanup.ts`; a test that leaves a new kind of session behind should log it via `logTestSession` (`lib/e2e-log.ts`).
- ACP tests run offline against `e2e/fixtures/fake-acp.mjs` (the test server sets `ACP_FAKE=1`). `ACP_REAL=1 npx playwright test e2e/acp-real.spec.ts` makes one real agy + opencode call on the cheapest models.

## Machine resources (every feature)

This app and its plugin tools run all day on the owner's laptop next to the IDE, browsers and other agents. Every new feature, plugin or tool must keep RAM, CPU and app performance in mind:

- Plan and design docs state the cost: extra processes, expected RAM, background work (polling, timers, watchers) and its interval.
- Prefer no new long-running process; when a tool needs one, it must be optional, start only when enabled, and stay idle (no busy loops, no tight polling; back off when nothing changes).
- Load lazily: plugin code, data and heavy views are fetched only when opened; nothing hidden keeps rendering or polling. Stop timers and streams when a view or tab is closed or hidden.
- Bound everything that grows: caches, logs, in-memory lists, child processes (cap concurrency, kill on exit).
- Keep the UI fast: no full re-render on every event, paginate or virtualise long lists, no new heavy front-end dependency without asking.
- Before merging a feature that adds a process or background work, measure it (RSS and CPU at idle, e.g. `ps -o rss,pcpu`) and put the numbers in the plan or the commit message.

## Mockup before planning

Before writing a plan for any feature that changes the UI, first build a static HTML mockup in `docs/mockups/<feature>.html`, viewable at `/mockups/<feature>.html` on the running app (link `/app.css` and the `/vendor/` fonts, fake data, CSS/SVG animations shown as they would run). Show it to the user and get approval; only then write or finalize `docs/plan-<feature>.md`. `docs/plan-*.md`, `docs/mockups/` and `docs/specs/` are local-only (gitignored).
