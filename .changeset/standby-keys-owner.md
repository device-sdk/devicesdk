---
"@devicesdk/server": minor
"@devicesdk/website": patch
"@devicesdk/docs": patch
---

Only the owner of the server, its oldest account, can export the standby keys, with `devicesdk ota export-standby` and `devicesdk tls export-standby`. Other accounts get `403 server_owner_only`. Every account can still sign firmware releases, to update its devices.
