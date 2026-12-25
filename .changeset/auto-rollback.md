---
"@devicesdk/server": minor
"@devicesdk/cli": minor
"@devicesdk/dashboard": minor
"@devicesdk/docs": patch
---

Automatic rollback: when a new script version fails in its first minute (it does not load, `onDeviceConnect` throws, it blocks its thread, or it throws three times), the server goes back to the last version that worked, restarts the device and sends an alert. `devicesdk status`, the dashboard and MCP say which version failed and why. Turn it off per device with `auto_rollback`.
