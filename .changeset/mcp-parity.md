---
"@devicesdk/server": minor
"@devicesdk/docs": minor
"@devicesdk/cli": patch
---

MCP agents can now do almost everything that the dashboard and the REST API do. New tools: call a script method, check a script, set Home Assistant entities, read the Wi-Fi setup network, manage webhooks and account tokens, revoke a device credential, update the firmware of a whole project, and send a test alert. `devicesdk_update_device` can mute alerts and `devicesdk_device_state` can downsample a history.

An error thrown by the script reaches the agent as `script_error` with its message, instead of `internal_error`.

Fixed: seven admin and OTA tools (OTA keys, releases, trust and signing, TLS status, and device OTA status) failed with an output schema error instead of returning their result. `GET /v1/admin/tls` now answers 404 instead of 500 on a server without TLS.
