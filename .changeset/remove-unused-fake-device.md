---
"@devicesdk/core": major
---

Remove the unused `FakeDevice` class from `@devicesdk/core/harness`; the
package is at 1.6.0, so removing a public export is a semver-major change.

Migration: use `createHarness` and the `DeviceHarness` API for headless device
tests. The harness keeps `defaultResponse` and `ALL_HARNESS_COMMANDS` for
scenario defaults and capability discovery.
