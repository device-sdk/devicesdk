---
"@devicesdk/core": minor
---

Add the shared device engine (`@devicesdk/core/engine`) and run the headless harness on it: FIFO dispatch, console capture, cron parsing, KV rules, inter-device RPC depth and validated command sending now have one implementation. The private `@devicesdk/device-engine` package re-exports it as the server-only boundary; nothing is published from that package.
