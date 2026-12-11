---
"@devicesdk/firmware-pico": patch
---

Harden the Pico client: verify the TLS server hostname/SNI and the WebSocket
handshake (random key plus `Sec-WebSocket-Accept`), add protocol-level
PING/PONG keepalive with a dead-socket timeout, move JSON parsing and command
dispatch off the lwIP callback onto the main loop, and parse hex addresses and
data strictly.
