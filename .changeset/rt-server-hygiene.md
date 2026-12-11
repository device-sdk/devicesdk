---
"@devicesdk/server": patch
---

Assorted server and docs fixes: FTS search tokenizes Unicode terms (including combining marks), metrics series align to storage buckets and exclude usage from deleted devices (default window 1h), the log writer survives DB errors, PORT validation rejects invalid values and treats an empty PORT as the default, install paths use `fileURLToPath`, mDNS announcement failures are logged, firmware checksum bounds are validated, device command error bodies are capped, and the dead `onAlarm` surface is removed.
