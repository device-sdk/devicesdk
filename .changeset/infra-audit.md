---
"@devicesdk/docs": patch
---

Infra cleanup: keep the `./data` bind mount and document the uid 1000
ownership, document that `SECURE_COOKIES` must be true behind TLS, make the
server build cache the docs index and invalidate on docs changes, gate the
docker workflow on the squash-merged release commit with concurrency on the
build job, and remove the orphaned `apps/api/openapi.json` (the website consumes
`apps/server/openapi.json`).
