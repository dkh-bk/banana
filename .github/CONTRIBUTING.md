# Contributing

Thanks for helping. Banana is small on purpose: Node standard library plus the Claude Agent SDK, no build step, no front-end framework.

## Before you start

- Read [AGENTS.md](../AGENTS.md): the rules for agents apply to people too (worktrees, checks, machine resources, mockup before a UI plan).
- Read [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md) to see where your change goes.
- Turn on the repo hooks once: `git config core.hooksPath .githooks`.

## Keep private data out

This repo is public. Never commit names, emails, private hostnames, client or project names, real machine paths, tokens or session content. Private values go in gitignored local files (`.env`, `public/instances.json`); the repo only gets a `*.example` file.

The hooks help:

- `pre-commit` scans the staged diff for secrets (keys, tokens, private keys) and for every pattern in your local `.private-patterns` file (gitignored). Create it from [.private-patterns.example](../.private-patterns.example) and list your own names, domains and client names, one regular expression per line.
- `pre-push` refuses commits whose author or committer email is not listed as `# allow-email: you@example.com` in `.private-patterns`, and commits from another history (a different root commit than the remote), so a wrong identity or an old private history never leaves your machine.

## Checks

- `npx tsc --noEmit`
- The specs related to your change: `npx playwright test e2e/<file>.spec.ts`. The full suite takes a while; run it for changes in `lib/`, `routes/` or the agent flow.
- A change to UI: a screenshot from an empty sandbox (see `playwright.shots.config.ts`), never from your real session list.

## Pull requests

One logical change per PR, Conventional Commits (`feat: ...`, `fix: ...`), and say how you tested it.
