---
"@devicesdk/firmware-esp32": patch
"@devicesdk/core": patch
---

Harden the ESP32 client against server restarts, malformed frames and
half-open links: reconnect after a server-initiated close, back off with
jitter, suspend a rejected token instead of hammering it, reject deeply nested
JSON before parsing, accept frames of exactly the announced 4608 bytes, handle
fragmented WebSocket messages, answer malformed commands with `command_error`,
never drive flash/console pins, and add an opt-in diagnostic heartbeat.

Behaviour changes worth noting: SPI/UART payloads with more than 1024 entries
are now rejected with `command_error` instead of being silently truncated, and
`uart_read.timeout_ms` above 10 s is rejected by both the firmware and the
core-side `uartRead()` helper (previously accepted up to 60 s), and SPI,
OneWire and DHT commands on a reserved flash/console pin now fail with
`command_error` instead of being configured. The REST command endpoint now
validates the body with the shared core validator and answers `400
invalid_argument` (with a hint) instead of forwarding invalid fields to the
device, and hex byte arrays are capped at 1024 entries. The reassembly state
machine moved to `main/ws_rx_state.c` and the reconnect policy to
`main/ws_reconnect.c`, so both are host-tested.
