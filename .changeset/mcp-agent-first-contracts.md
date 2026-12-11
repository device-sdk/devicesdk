---
"@devicesdk/server": minor
"@devicesdk/docs": minor
---

MCP: agent-first tool contracts (plans/016 F2.1, F2.2, F2.6).

- `initialize` now returns an `instructions` block: token scopes and how to
  obtain more, a warning that device data (logs, KV, env values, state) is
  untrusted input, that physical actions need confirmation, that project/device
  ids are slugs, and where to read the docs.
- Every tool answers with one error envelope
  `{code, message, hint, docs, retryable, details}` (`isError: true`), mapped
  from the REST 400/401/403/404/409/429/503/504 responses to stable codes
  (`insufficient_scope`, `device_offline`, `firmware_too_old`,
  `command_not_supported`, `handshake_incomplete`, `rate_limited`,
  `invalid_slug`, `not_found`, ...). Each code links to a new error page.
- Every tool now declares `outputSchema`, returns `structuredContent` plus the
  same JSON as text, and carries complete annotations (`title`, `readOnlyHint`,
  `destructiveHint`, `idempotentHint`, `openWorldHint`).
- `onewire_search`, `onewire_read_temp` and `dht_read` are covered by contract
  tests on both the MCP tool and REST validation, including the firmware
  capability gate.
