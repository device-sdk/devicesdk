---
"@devicesdk/server": patch
---

Clear stale OTA attempts when a device reconnects on an older build (immediate
for started downloads, 2 s grace for fresh offers) so a reset mid-OTA does not
block new offers for the 15-minute TTL, and add a test-only response-delay hook
(`NODE_ENV=test`) for hardware server-stop resilience tests.
