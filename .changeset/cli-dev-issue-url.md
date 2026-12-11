---
"@devicesdk/cli": patch
---

Fix the issue URL printed by `devicesdk dev` when it crashes: it pointed at
`device-sdk/devicekit` instead of `device-sdk/devicesdk`.
