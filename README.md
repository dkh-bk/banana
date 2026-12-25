# Banana

A self-hosted web and mobile UI for Claude Code, built on the Claude Agent SDK.

Everything as easy as eating a banana. 🍌 Each agent session is one banana.

Not affiliated with Anthropic.

## Screenshots

| Desktop (dark) | Desktop (light) | Mobile |
| --- | --- | --- |
| ![Desktop dark](docs/screenshots/desktop-dark.png) | ![Desktop light](docs/screenshots/desktop-light.png) | ![Mobile](docs/screenshots/mobile-dark.png) |

## Features

- Sessions sidebar: all Claude Code sessions grouped by folder, with search, rename, pin, archive, delete, favorite folders, fork, and nesting one session under another.
- Streaming chat with tool cards, markdown, images and file attachments, queued messages, and a context usage meter.
- Permission cards to allow or deny each tool call, with selectable permission modes.
- Side chat (`/btw`) to ask a question without disturbing the main turn, and Quick Chat for a throwaway chat in a scratch folder.
- Rewind to an earlier user message.
- Files panel to browse and preview files in the session folder.
- Web terminal powered by node-pty, with persistent shells across reloads.
- Plugins: client add-ons loaded from `plugins/<id>/`; see [docs/plugins.md](docs/plugins.md).
- Web Push notifications and an installable PWA (manifest and service worker).
- Login with WebAuthn passkeys, TOTP backup codes, and one-time bootstrap registration; optional Cloudflare Access JWT check for remote requests.
- Configurable assistant name and logo: `AGENT_NAME` (default `Monkey`) and `AGENT_LOGO` (URL, data URL or local image path; default the animated monkey).
- Extra agent backends: an ACP backend for Antigravity (`agy`), and a "Go" backend that runs Claude Code against an OpenCode Go gateway.
- Reviewer: runs a read-only reviewer agent on a session; it may only write notes under `.agent-tmp/reviewer/<env>/`.

## Requirements

- Node.js 20 or newer (no `engines` field; developed on Node 24) and npm.
- A Claude Code login on the machine (the SDK reuses the Claude Code settings and credentials), or the credentials the SDK accepts through the environment.
- Optional: the `agy` CLI on `PATH` (or `~/.local/bin`) for the Antigravity backend, and an OpenCode Go key for the Go backend.

## Quick start

```bash
git clone https://github.com/dkh-bk/banana.git
cd banana
npm install
cp .env.example .env
# The app has no dotenv loader: load .env into the shell first.
set -a; . ./.env; set +a
npm run web
```

Open http://127.0.0.1:3000. The first run prints a one-time registration code in the terminal; use it to register a passkey or TOTP in the browser. To reset auth, run `npm run logout` (`npx tsx scripts/auth-reset.ts`).

Environment variables live in `.env.example`, grouped by area, each with its default. The app reads them from the process environment; under systemd use `EnvironmentFile=`.

## Running as a systemd user service

```ini
# ~/.config/systemd/user/banana.service
[Unit]
Description=Banana web UI
After=network.target

[Service]
WorkingDirectory=%h/banana
EnvironmentFile=%h/banana/.env
ExecStart=/usr/bin/env npm run web
Restart=on-failure

[Install]
WantedBy=default.target
```

```bash
systemctl --user daemon-reload
systemctl --user enable --now banana
```

## Security

Banana runs an agent with shell access on your machine, and exposes a web terminal. Treat it as remote shell access to the host:

- The server binds to `127.0.0.1` only. Do not expose the port directly.
- For remote access, put it behind Cloudflare Access (or a comparable auth proxy) and set `PUBLIC_HOST`, `CF_ACCESS_TEAM`, `CF_ACCESS_AUD` and `ALLOWED_EMAILS`; non-local requests are then checked against the Access JWT.
- Enable passkey login (and TOTP as backup). Remote requests without a session are refused.
- Set `TERMINAL=off` to turn the web terminal off through `PUBLIC_HOST` while keeping it on localhost.
- Folders are restricted to your home directory, and the app blocks cross-site requests and DNS rebinding.

## Development

- Type check: `npx tsc --noEmit`
- End to end tests: `npx playwright test` (starts its own server on port 3199; some Agent tests make real Haiku calls). A single spec: `npx playwright test e2e/<file>.spec.ts`.
- Plugins: `plugins/<id>/plugin.json`; guide in [docs/plugins.md](docs/plugins.md).
- Entry points: `server.ts` (HTTP, routes) and `index.ts` (small CLI chat). Routes are modules in `routes/`, shared state in `lib/`, front end in `public/`. See `AGENTS.md` for layout notes.

## License

MIT. See [LICENSE](LICENSE).
