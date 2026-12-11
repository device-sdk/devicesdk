---
"@devicesdk/cli": minor
"@devicesdk/docs": patch
"@devicesdk/website": patch
---

Make the CLI agent-friendly end to end: `--json` on every command with a stable
`{ok, command, data}` / `{ok, command, error}` stdout envelope, NDJSON events for
long-running commands, actionable `hint` fields, non-interactive `login` and
`inspect`, and a strict `init --json --yes`. `init` also writes a richer
`AGENTS.md` plus an `opencode.json` MCP config, and the docs/website llms files
now point at `/mcp`, static tokens, and the CLI JSON contract.
