---
"@devicesdk/cli": patch
"@devicesdk/docs": patch
"@devicesdk/website": patch
---

Align the generated project AGENTS.md and the agent-facing docs with the real
24-tool MCP catalog: per-tool scopes, `confirm`/`dry_run`, diagnostics, prompts
and `devicesdk://` resources, the structured error envelope, and the OpenCode V2
`mcp.servers` shape. A CLI test now fails if the generated AGENTS.md cites a tool
that does not exist in the server catalog.
