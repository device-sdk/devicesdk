---
"@devicesdk/core": patch
---

Stop `DeviceEngine.dispose()` from leaking writes after disposal: console
output captured by an in-flight handler, sink logs/errors/state, KV writes and
cron schedule updates now respect the disposed guard for every adapter.
