---
"@devicesdk/firmware-esp32": patch
---

Harden the ESP32 WebSocket client and command handling: reassemble frames
larger than the client rx buffer instead of parsing truncated JSON, answer
validation failures with `command_error` instead of leaving the server to time
out, parse hex addresses and data strictly, include the bus/port in SPI and
UART read responses, cap SPI/UART read requests at the response buffer size,
acknowledge `configure_gpio_input_monitoring` disable requests, bound the send
timeout, and stop reconnecting after repeated HTTP 401 handshake rejections.
