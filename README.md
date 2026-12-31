<h1 align="center">
  <img src="public/icons/icon-192.png" alt="Banana" width="64" valign="middle" /> Banana
</h1>

<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-f5c518?style=flat" alt="License: MIT" />
  <img src="https://img.shields.io/badge/node-%E2%89%A520-f5c518?style=flat" alt="Node 20 or newer" />
  <img src="https://img.shields.io/badge/built%20on-Claude%20Agent%20SDK-d97757?style=flat" alt="Built on the Claude Agent SDK" />
  <img src="https://img.shields.io/badge/desktop%20%7C%20mobile%20PWA-4493F8?style=flat" alt="Desktop and mobile PWA" />
</p>

<h2 align="center">Where your agents work together</h2>

<p align="center">
  A self-hosted workspace for coding agents, with Claude Code as the lead. Bring in other agents as backends or reviewers, hand work from one to another, and follow every run from your browser or phone. Everything as easy as eating a banana: each agent session is one banana. 🍌
</p>

https://github.com/user-attachments/assets/4825e495-6dcc-4745-9fdc-60241c4e5f3a

<p align="center"><sub>Open source, MIT. Not affiliated with Anthropic.</sub></p>

## Features

<table>
<tr>
<td width="50%" valign="top">

### Claude Code as the lead

Your own Claude Code, with its settings, plugins, skills and MCP servers, driven through the Claude Agent SDK. Streaming chat, tool cards, permission prompts and modes, context meter, rewind.

</td>
<td width="50%" valign="top">

### More agents, one UI

Antigravity (`agy`) over ACP and Claude Code on an OpenCode Go gateway run in the same chat, with the same events and cards. Switch backend per session.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Reviewers and meetings

Call another agent into a session to review the lead's work. Its answers sit next to the lead's turns like a meeting, read-only except its own notes. Switch an agent to **Full access** when you want it to do the work itself.

</td>
<td width="50%" valign="top">

### Hand off between agents

Continue a session in another backend from a markdown export, fork it, or nest helper sessions under the main one.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Watch background runs

Sessions running in a terminal or a headless worker show up live. Take over a session that is still open in a CLI with one click.

</td>
<td width="50%" valign="top">

### Side chat and Quick Chat

Ask about the current session in a side chat (`/btw`) while the lead keeps working, or open a throwaway chat in an empty folder (Quick Chat, turned on in Settings).

</td>
</tr>
<tr>
<td width="50%" valign="top">

### On your phone

Installable PWA with Web Push when a turn finishes. Voice input, mobile layout.

</td>
<td width="50%" valign="top">

### Terminal and files

A web terminal (`node-pty`) that survives reloads, and a Files panel to browse, preview and edit files in the session folder (Markdown and HTML pages open rendered, so a mockup an agent made can be viewed from your phone), with the file's git history and a branch switch in the header.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Your agent, your name

Name the assistant and give it a logo: `AGENT_NAME` (default `Monkey`) and `AGENT_LOGO`. The app stays Banana.

</td>
<td width="50%" valign="top">

### Plugins

Optional client add-ons in `plugins/<id>/`, toggled in Settings and loaded only when on. See [docs/plugins.md](docs/plugins.md).

</td>
</tr>
</table>

| Desktop (light) | Mobile |
| --- | --- |
| ![Desktop light](docs/screenshots/desktop-light.png) | ![Mobile](docs/screenshots/mobile-dark.png) |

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
- How the code is laid out: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Rules for agents and contributors: [AGENTS.md](AGENTS.md) and [CONTRIBUTING.md](.github/CONTRIBUTING.md).

## Security reports

See [SECURITY.md](.github/SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
