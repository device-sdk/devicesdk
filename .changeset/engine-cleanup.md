---
"@devicesdk/core": patch
"@devicesdk/docs": patch
---

Clean up the shared engine surface: one `assertRpcCallDepth` helper for the
server/harness/CLI bridges, test adapters moved to
`@devicesdk/core/engine/testing`, unused exports removed from the engine index,
and the duplicated server KV limits deleted. Documentation for the engine,
ports, internal seams and the `stripInternal` decision is in
`packages/core/docs/engine.md`.
