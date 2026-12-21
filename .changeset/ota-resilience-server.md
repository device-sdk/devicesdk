---
"@devicesdk/server": patch
---

Clear stale OTA attempts when a device reconnects on an older build (10 s
quiet window for started downloads, 2 s grace for fresh offers) so a spurious
handshake does not lose an OTA and a reset mid-OTA does not block new offers
for the 15-minute TTL. Revive an inferred `rolled_back` attempt to `verifying`
when the target build reconnects within the TTL, and let a real `ota_result`
override the inference. Add a test-only response-delay hook (`NODE_ENV=test`,
120 s ceiling) for hardware server-stop resilience tests.
