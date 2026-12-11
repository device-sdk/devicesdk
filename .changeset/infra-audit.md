---
---

Infra cleanup: use a named Docker volume for `/data`, document that
`SECURE_COOKIES` must be true behind TLS, make the server build cache the docs
index and invalidate on docs changes, make the docker workflow gate match merge
commits and avoid concurrent builds, and remove the orphaned
`apps/api/openapi.json` (the website consumes `apps/server/openapi.json`).
