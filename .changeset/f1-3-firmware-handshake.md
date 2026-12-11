---
"@devicesdk/firmware-esp32": minor
"@devicesdk/firmware-pico": minor
---

Announce capabilities in the `device_connected` handshake: protocol version,
firmware/device identity, the command types the firmware implements and its
frame limits. Each firmware derives the list from its own dispatch table and
refuses commands outside it, so the server can gate unsupported commands
before the 5 second timeout. Requires a server that speaks protocol 1;
firmware older than this handshake is rejected.
