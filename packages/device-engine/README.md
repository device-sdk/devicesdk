# @devicesdk/device-engine

Private, unpublished boundary for the DeviceSDK device runtime.

- Implementation: `@devicesdk/core/engine` (published as a subpath of
  `@devicesdk/core`, which is AGPL-3.0-only).
- Harness: `@devicesdk/core/harness` now delegates to the engine.
- Consumers: `apps/server` (adapters for SQLite/WebSocket/logger) and the CLI
  test/simulate paths through the published core harness.
- This package is `private: true`. Changesets does not publish it, and no
  release is cut from it.

Why the code lives in core: the harness is published and the published CLI
imports it at runtime, so core cannot depend on a private package. Keeping the
engine under `@devicesdk/core/engine` avoids a broken npm graph; this private
package exists as the server-only seam and a future publication boundary.
