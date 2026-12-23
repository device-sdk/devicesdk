---
"@devicesdk/server": patch
---

Fix the Docker image `HEALTHCHECK` to probe loopback `/health` over HTTPS (with certificate verification disabled only for this local loopback probe, never via `NODE_TLS_REJECT_UNAUTHORIZED`) and fall back to plaintext HTTP, giving each attempt the remaining budget inside Docker's 3 s timeout and clearing proxy environment variables before the loopback request so TLS-by-default containers no longer report `unhealthy`. Redirects on `/health` are not followed and count as failures.
