---
"@devicesdk/core": minor
"@devicesdk/server": minor
"@devicesdk/cli": minor
"@devicesdk/docs": patch
---

Crons can run in local time: prefix an expression with `CRON_TZ=<IANA zone>`, e.g. `CRON_TZ=Europe/Lisbon 0 8 * * *`. Daylight saving changes are handled; expressions without the prefix stay in UTC.
