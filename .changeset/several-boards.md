---
"@devicesdk/core": minor
"@devicesdk/cli": minor
"@devicesdk/server": minor
"@devicesdk/dashboard": minor
"@devicesdk/docs": minor
"@devicesdk/website": patch
---

Automations with several boards in the gallery: a wireless light switch, a heater with the sensor in another room, more leak sensors for one valve, and a good night button. The dashboard asks which device does each part; the API and MCP take it in `links`. Scenarios of `devicesdk test` and `devicesdk_simulate` have pretend `devices`, and check or return the `calls` to them.
