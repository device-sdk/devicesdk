---
"@devicesdk/firmware-pico": minor
---

Harden the Pico W / Pico 2 W client after the F1.3 capability handshake work:

- Verify the TLS server hostname/SNI (fail closed) and the WebSocket upgrade
  (random `Sec-WebSocket-Key`, strict 101 + `Sec-WebSocket-Accept` check).
- Parse WebSocket frames with FIN/fragmentation/continuation support, reject
  binary/oversized/unknown opcodes, cap reassembled messages at the announced
  16 KB, reply to PING with PONG, send protocol PINGs and close a dead socket
  after 180 s without traffic.
- Queue raw frames from the lwIP callback and parse/dispatch them on the main
  loop; reject deep/truncated JSON with a pre-scan (max depth 16) and answer
  oversize, queue-full or unparseable commands with `command_error`.
- Reconnect with exponential backoff + jitter (1 s..30 s), time out stuck
  DNS/TCP/TLS handshakes after 15 s, retry a failed boot Wi-Fi association
  instead of halting, and suspend probes for 30 min..6 h after repeated HTTP
  401 token rejections.
- Validate command bounds: reserved CYW43 pins (GP23-25, GP29), PWM frequency
  and duty range, display segment count, I2C batch size and strict hex
  addresses/bytes (no silent truncation).
- Enable the hardware watchdog by default (8 s) and report optional
  `telemetry` (uptime, free heap, RSSI, reset reason) in the handshake.
