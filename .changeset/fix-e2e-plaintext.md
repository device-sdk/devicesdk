---
"@devicesdk/dashboard": patch
---

Fix the dashboard Playwright E2E harness: the Bun API server is now started
with `DEVICESDK_ALLOW_PLAINTEXT=1` so the local HTTP test setup still boots
after the TLS P4 plaintext guard.
