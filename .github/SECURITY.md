# Security policy

Banana runs coding agents with shell access on the host and exposes a web terminal, so a flaw can mean remote code execution.

## Reporting

Please report vulnerabilities privately through GitHub: **Security > Report a vulnerability** on this repository. Do not open a public issue. Include the version (commit), how to reproduce, and the impact.

## Scope

In scope: authentication (passkeys, TOTP, sessions, Cloudflare Access check), the folder sandbox, cross-site and DNS rebinding protection, the terminal WebSocket, plugin loading, and anything that lets a remote request run code or read files.

Out of scope: an instance exposed without an auth layer against the README's advice, and what an agent you approved does on your machine.
