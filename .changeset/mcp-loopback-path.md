---
"@devicesdk/server": patch
---

Harden the MCP in-process loopback: tool path parameters are validated against the slug/env-key charsets and every path segment is encoded individually, with a normalization check that refuses dot segments. Traversal values (`.`, `..`, `/`, `%2e%2e`, backslashes, NUL) are rejected before any request is routed, so an invalid env key can no longer resolve to a different REST route.
