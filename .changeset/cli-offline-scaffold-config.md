---
"@devicesdk/cli": patch
---

Allow `devicesdk build`, `devicesdk test` and `devicesdk dev` to accept the
scaffold `YOUR_WIFI_*` placeholders so a freshly created project can be built
and tested offline before real WiFi credentials are filled in. `deploy` and
`flash` still reject the placeholders.
