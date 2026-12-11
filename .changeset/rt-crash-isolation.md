---
"@devicesdk/server": patch
---

Isolate user-script crashes: an uncaught error raised from a script's async context (for example a timer callback) is written to the device log as an error and no longer terminates the server process. Unattributable exceptions still exit to avoid running on corrupted state.
