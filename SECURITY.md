# Security

## Reporting a vulnerability

Please report security problems privately, not in a public issue or pull request.

- Email: **yashvanth@yashvanth.com** (subject starting with `[security]`)
- Or use GitHub's private vulnerability reporting on this repository, if it is enabled.

Include what you found, how to reproduce it, and what an attacker could do with it. We aim to reply within 2 working
days and to keep you updated until it is fixed. Please give us a reasonable time to fix it before you publish
anything.

## Scope

- This repository: the API, the MCP server, the web app, the worker, the deploy scripts and `jadectl`.
- The hosted service at https://jade.yup.fyi. Test only against accounts and workspaces you own. Do not run denial of
  service tests, do not access other people's data, and do not use automated scanners that send large volumes of
  requests.

Out of scope: problems that need a compromised device or server, reports from automated tools without a working
proof, missing security headers with no real impact, and rate limits on endpoints that hold no secrets.

## Supported versions

Only the latest commit on the default branch is supported. Self-hosters should deploy from it.

## How Jade protects secrets

See [ARCHITECTURE.md](ARCHITECTURE.md) and the public security page (`apps/web/content/trust/security.md`): agent keys
are stored as HMAC-SHA256 with a server pepper, AI provider keys and webhook secrets are encrypted with AES-256-GCM, and
sign-in codes and invite tokens are stored only as HMACs.
