---
"@devicesdk/server": patch
---

Harden the MCP in-process loopback: tool path parameters are validated against the slug/env-key charsets and every path segment is encoded individually, with a normalization check that refuses dot segments. Values outside the allowed charsets are rejected before any request is routed.
