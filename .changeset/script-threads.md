---
"@devicesdk/server": minor
"@devicesdk/docs": patch
---

Each device script runs in its own thread. A script that loops forever or calls `process.exit()` no longer stops the server and the other devices: after 10 seconds (`SCRIPT_BLOCK_TIMEOUT_MS`) it is stopped, the error goes to the device log and the script starts again. Commands from the dashboard, the API and MCP keep reaching the device while its script is blocked.

Also fixed: a new version now replaces an `onDeviceConnect` that never ends, and a rejected promise that nobody awaits reaches the device log.

Arguments and results of calls between devices are now copied, so they cannot contain functions, and scripts of different devices no longer share global variables.
