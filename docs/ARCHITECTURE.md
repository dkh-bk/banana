# Architecture

Banana is one Node process that serves a static web app and drives coding agents. There is no build step: the server runs TypeScript with `tsx`, the browser loads plain scripts.

```
browser / phone (PWA)
   │  HTTPS (Cloudflare Access or localhost) · SSE for live events · WebSocket for the terminal
   ▼
server.ts ── auth gate (passkey / TOTP session, optional Access JWT)
   │
   ├── routes/*.ts        one file per feature, hot-reloaded
   └── lib/*.ts           shared state: agent runs, auth, push, ACP, reviews
          │
          ├── Claude Agent SDK ──► Claude Code (lead agent; sessions in ~/.claude/projects)
          ├── Claude Agent SDK ──► Claude Code on an OpenCode Go gateway ("Go")
          └── ACP over stdio   ──► Antigravity (`agy`) and other ACP agents
```

## Server

- `server.ts`: the HTTP entry. Checks auth, then dispatches to the route modules listed in `MODULES`. Editing a `routes/*.ts` file swaps in its routes without a restart, so running turns and terminals survive; `lib/`, `server.ts` and `routes/terminal.ts` need a restart (`HOT_RELOAD=off` disables it).
- `routes/<feature>.ts`: each exports `routes: Route[]` (`{ method, match, handle }`). A new feature is a new file plus one line in `server.ts`.

| Route module | What it serves |
|---|---|
| `static.ts` | The page (agent name and logo injected), PWA assets, vendored libraries, `/agent-logo`, local mockups |
| `sessions.ts` | Session list for the sidebar, transcripts, rename, fork, pin, archive, delete, nest, open in another app |
| `agent.ts` | Live events (SSE), prompts, permission answers, interrupt, plan usage, context fill |
| `side-chat.ts` | Side chats forked from a main session |
| `review.ts` | Meeting: another agent is called into a session, reads it, and does what is asked with full access |
| `files.ts` | Folder picker and the Files panel (tree, fuzzy file list, viewer, sandboxed HTML preview, saving edits) |
| `git.ts` | File history (log, diff) and switching the local branch from the header |
| `terminal.ts` | Web terminal: `node-pty` shells over a WebSocket |
| `account.ts` | Account card and Web Push subscriptions |
| `auth.ts` | Passkey and TOTP registration, login, session management |
| `plugins.ts` | Optional client plugins, toggled in Settings |

| Library | Role |
|---|---|
| `lib/agent.ts` | One SDK run per session, the live event stream, permission prompts, the system prompt (agent name) |
| `lib/acp.ts` | ACP client: one shared JSON-RPC stdio process per provider, events mapped onto the same SSE types. Session id `agy:<id>`; a bare UUID is Claude |
| `lib/worktree-edits.ts` | Tells whether an edit outside the session folder is in another worktree of the same repo; ACP sessions in Auto or Accept edits then skip the question |
| `lib/go.ts` | The Go backend: Claude Code with `ANTHROPIC_BASE_URL` pointed at an OpenCode Go gateway, live model list, blocked folders |
| `lib/review.ts` | Review store: each reviewer's answers per host session and the context file it reads |
| `lib/handoff.ts` | Exports a session as compact markdown so another agent can continue it |
| `lib/session-parents.ts` | Which session is nested under which (display only, one level) |
| `lib/auth.ts`, `lib/cfaccess.ts` | WebAuthn passkeys, TOTP, 7-day sliding sessions; Cloudflare Access JWT check for remote requests |
| `lib/push.ts` | Web Push with the Node standard library only (VAPID, aes128gcm) |
| `lib/http.ts` | Shared helpers, `safeDir` (every folder must be inside your home), `trusted` |
| `lib/agent-config.ts` | `AGENT_NAME` and `AGENT_LOGO`, read once at startup |

## Client

- `public/index.html`: markup only. Styles in `public/app.css`.
- `public/js/*.js`: classic scripts sharing globals, loaded in order at the end of `index.html` (core, steps, plugins, sidebar, account, search, composer, slash, events, files, git, terminal, main, and the feature files). A new file needs a `<script>` tag there. The page links them with `?v=<hash>` so no cache can mix old and new files.
- `public/js/monkey.js`: the mascot (a static image, or the `AGENT_LOGO` image) and the turn status labels.
- `plugins/<id>/`: optional client add-ons with a `plugin.json` manifest; see [plugins.md](plugins.md).

## Data on disk

Banana keeps no database. Agent sessions stay where each agent writes them (`~/.claude/projects` for Claude Code). Banana's own state is a few small JSON files under `~/.config`, `~/.cache` and `~/.local/share` (auth, push subscriptions, plugins, favorites, quick actions, reviews, quick chats, session nesting, scratch folders); each path can be moved with an env variable listed in `.env.example`.

## Agents working together

- **Lead:** Claude Code through the Claude Agent SDK, with your own settings, plugins, skills and MCP servers.
- **Other backends:** Antigravity over ACP and Claude Code on an OpenCode Go gateway use the same chat UI and event types.
- **Meeting:** call another agent into a session; it reads the transcript, does what is asked and answers next to the lead's turns. It edits files and runs commands without asking, inside or outside the folder, also while the lead works (the UI warns). The code calls these runs "reviews".
- **Handoff:** continue a session in another backend from a markdown export of it.
- **Background runs:** sessions running in a terminal or a headless worker show up live; a session open in a CLI can be taken over.
- **Side chat and Quick Chat:** fork the current session to ask on the side, or open a throwaway chat in an empty folder (Quick Chat is off until turned on in Settings).

## Cost on the machine

Banana runs all day next to the IDE and other agents. The server (tsx, node, esbuild) takes about 370 MB RSS and under 1% CPU at idle (measured 2026-12-25 on Linux, Node 24). Each active agent adds its own process: a Claude Code run was about 340 MB, an `agy` ACP process about 290 MB. ACP processes start on first use and stop after `ACP_IDLE_MINUTES` of idle. Nothing polls in the background while no view needs it. See the "Machine resources" rules in [AGENTS.md](../AGENTS.md).
