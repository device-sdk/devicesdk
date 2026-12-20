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
- `/mcp` validates `Host` and `Origin` (DNS-rebinding/cross-origin guard) in
  both eras. The startup allowlist covers loopback, `<MDNS_HOSTNAME>.local`,
  the OS hostname, local interface addresses, the `PUBLIC_URL` hostname and
  `MCP_ALLOWED_HOSTS`; literal IP Hosts are accepted. Bearer-authenticated
  requests on unlisted Hosts are accepted with a one-time hostname-only
  warning; cookie/session auth stays strict; a present Origin must be
  allowlisted or match Host.
- `/mcp` request bodies are capped at 16 MiB (declared `Content-Length` over
  the cap gets an early `413`; streamed bodies are cut at the cap), and legacy
  SSE-to-JSON response buffering is capped at 8 MiB.
- Replaced `@modelcontextprotocol/sdk` + `@hono/mcp` with
  `@modelcontextprotocol/server` 2.6.0; legacy POSTs still answer with single
  JSON bodies (SSE fallback output is converted) and all tools' real-response
  output-schema validation now runs in both legacy and modern eras. A legacy
  `initialize`/`tools/list` equivalence test compares against an `origin/main`
  snapshot.
- Docs updated for protocol versions, legacy posture, Host/Origin policy,
  `PUBLIC_URL`, body limits and the new environment variables.

> **Behaviour change:** `/mcp` now validates `Host` and `Origin` in all eras.
> Cookie/session-authenticated requests must use an allowlisted Host (403
> otherwise); Bearer token/OAuth/CLI requests on unlisted Hosts are accepted
> with a one-time hostname-only warning; a present Origin must be allowlisted
> or match Host. Configure `PUBLIC_URL` and/or `MCP_ALLOWED_HOSTS` for custom
> proxy/DNS hostnames. Request bodies over 16 MiB now receive HTTP 413.
