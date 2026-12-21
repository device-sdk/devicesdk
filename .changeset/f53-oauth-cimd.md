---
"@devicesdk/server": minor
"@devicesdk/docs": patch
---

Behaviour change: when `PUBLIC_URL` is an https URL it is now the canonical
OAuth issuer. Every authorization response redirect (success and error, for
both DCR and CIMD) includes `iss` (RFC 9207) and authorization-server metadata
advertises `authorization_response_iss_parameter_supported: true`, plus
`/mcp` discovery headers use the canonical issuer. Installs without an https
`PUBLIC_URL` keep the previous behaviour (no `iss`, no announcement, request
origin as issuer).

OAuth Client ID Metadata Documents (CIMD, draft-ietf-oauth-client-id-metadata-document-03),
opt-in via `OAUTH_CIMD_ENABLED=true` with an https `PUBLIC_URL` and a required
`OAUTH_CIMD_ALLOWED_HOSTS` allowlist:

- SSRF-safe metadata fetcher (`node:https.request` with pinned DNS lookup,
  binary RFC 6890 special-use IP blocking, no redirects, public IPs only, port
  443, 5 s total timeout, 5120-byte cap, strict JSON content-type, no
  compression, injected resolver/connector test seams). Proxy environment
  variables are unsupported: boot fails when `OAUTH_CIMD_ENABLED=true` and any
  non-empty `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` (upper or lower case) is
  present (`NO_PROXY` is not trusted), and the transport fails closed per
  request if one appears; this avoids Bun 1.3.14's `node:https` env-proxy
  routing.
- Raw pre-normalization `client_id` validation (https, non-root path, no
  query/fragment/userinfo/dot segments/literal IP, literal comparison),
  document validation (no `client_secret*`, no private key material, public
  auth methods only, grant/response intersection), strict CIMD redirect URIs
  (https or literal loopback http with RFC 8252 variable port; `localhost`
  rejected for CIMD while DCR keeps its old policy).
- Bounded LRU cache respecting `Cache-Control` (no-store/no-cache never
  cached, TTL clamped 60 s..24 h, errors never cached, no stale fallback),
  in-flight deduplication, concurrency and per-URL/per-host/global/per-IP rate
  limits, and safe error logging (category, hostname, opaque id only).
- Consent page shows the client hostname, marks `client_name` unverified and
  escaped, shows loopback redirect warnings, never renders logos, and requires
  fresh consent when metadata changes between GET and POST. Fetch/validation
  failures render an error page without redirecting to the client.
- Migration `0043` adds `oauth_clients.kind` (`dcr`/`cimd`, default `dcr`).
  Minimal CIMD client rows are created only when issuing an authorization code,
  in the same transaction, never overwriting another kind; metadata documents
  are not persisted; token exchange does not refetch metadata; janitor keeps
  clients with valid authorization codes.
- `client_id_metadata_document_supported: true` is advertised only while CIMD
  is enabled. Dynamic Client Registration remains functional for backwards
  compatibility and is marked deprecated in the docs (MCP 2026-07-28).
- Docs: OAuth, MCP, self-hosting and `.env.example` document CIMD, its tuning
  variables, allowlist syntax and the `iss` behaviour. RFC 8707 `resource`
  remains deferred as documented debt in `plans/024-mcp-v2.md`.
