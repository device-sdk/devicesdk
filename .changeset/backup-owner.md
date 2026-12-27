---
"@devicesdk/server": minor
"@devicesdk/dashboard": patch
"@devicesdk/docs": patch
---

Only the owner of the server, its oldest account, can create, list and download backups. Before, every account could download one, with the data of all accounts. Other accounts now get `403 server_owner_only`, and the dashboard does not show them the backup card.
