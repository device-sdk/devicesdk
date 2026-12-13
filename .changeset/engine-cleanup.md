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

Breaking internal surface: the public `@devicesdk/core/engine` index no longer re-exports `MemoryKv`, `MemoryStorage`, `MemorySink`, `FakeClock`, `createEngine`, `createWorker`, `makeDevicesProxy`, `currentRpcDepth`, `runWithRpcDepth`, `BLOCKED_METHODS` or `asLogSink`. Test adapters moved to `@devicesdk/core/engine/testing`; the other helpers remain available from their source modules to in-repo adapters. User scripts are unaffected (they import from `@devicesdk/core` / `@devicesdk/core/harness`).
