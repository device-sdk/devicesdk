/**
 * `@devicesdk/device-engine` - private boundary for the shared device runtime.
 *
 * The implementation lives in `@devicesdk/core/engine` because `@devicesdk/core`
 * is the published package and its harness (`@devicesdk/core/harness`) must run
 * on the engine. A published package cannot depend on a private one, and the
 * published CLI imports the harness at runtime.
 *
 * This package is the private seam the server uses and the place for
 * server-only adapters (SQLite storage, WebSocket transport, logger sink) that
 * must never be published. It is `private: true`, so changesets never publish
 * it and no release is created from it.
 */
export * from "@devicesdk/core/engine";
