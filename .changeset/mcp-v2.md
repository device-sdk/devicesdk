---
"@devicesdk/server": minor
"@devicesdk/docs": minor
---

Migrate the bundled `/mcp` server to `@modelcontextprotocol/server` 2.x and
serve MCP protocol 2026-07-28 next to 2025-era clients (plans/024, F5.2):

- `createMcpHandler` now serves modern 2026-07-28 requests (`server/discover`,
  per-request `_meta` envelope, `MCP-Protocol-Version`, `Mcp-Method`/`Mcp-Name`
  headers, `resultType`, cache hints) and, by default, the existing stateless
  2025-era fallback from the same per-request tool/resource/prompt factory.
  Tool names, scopes, input/output schemas, annotations, rate limits,
  Bearer/OAuth auth and GET/DELETE `405` are unchanged.
- New `MCP_LEGACY_CLIENTS=stateless|reject` (default `stateless`): `reject`
  makes `/mcp` modern-only and refuses legacy `initialize`/envelope-less
  requests with HTTP 400 and `-32022` naming the supported version.
- `/mcp` validates `Host` and `Origin` (DNS-rebinding/cross-origin guard) with
  a default allowlist of loopback, `<MDNS_HOSTNAME>.local`, the OS hostname
  and local interface addresses; `MCP_ALLOWED_HOSTS` extends it with
  comma-separated hostnames for reverse proxies/custom DNS.
- Replaced `@modelcontextprotocol/sdk` + `@hono/mcp` with
  `@modelcontextprotocol/server` 2.6.0; legacy POSTs still answer with single
  JSON bodies (SSE fallback output is converted) and all tools' real-response
  output-schema validation now runs in both legacy and modern eras.
- Docs updated for protocol versions, legacy posture, Host/Origin validation
  and the new environment variables.
