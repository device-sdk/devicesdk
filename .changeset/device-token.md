---
"@devicesdk/server": minor
"@devicesdk/docs": patch
---

Device-bound firmware tokens. A device no longer carries an account-wide credential: every firmware download (and the new admin `POST /v1/projects/:project/devices/:device/token`) mints a token bound to that `(project, device)` with a dedicated `device` scope. It authenticates only that device's WebSocket; any other route, another device or another project returns `403 device_token_scope`, and it can never download firmware, rotate tokens, use MCP or approve CLI/OAuth credentials. Rotation and revocation (`POST`/`DELETE .../token`) revoke the previous token and close the live WebSocket immediately; deleting the device/project/account also revokes. The `device` scope is never grantable to API tokens or OAuth clients. Breaking: the migration deletes pre-existing account-wide firmware tokens, so firmware flashed before this change must be reflashed (or have its token rotated) to reconnect.
