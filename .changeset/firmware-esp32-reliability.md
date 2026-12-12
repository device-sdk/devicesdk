---
"@devicesdk/firmware-esp32": patch
---

Harden the ESP32 client against server restarts, malformed frames and
half-open links: reconnect after a server-initiated close, back off with
jitter, suspend a rejected token instead of hammering it, reject deeply nested
JSON before parsing, accept frames of exactly the announced 4608 bytes, handle
fragmented WebSocket messages, answer malformed commands with `command_error`,
never drive flash/console pins, and add an opt-in diagnostic heartbeat.
