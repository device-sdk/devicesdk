---
"@devicesdk/docs": patch
"@devicesdk/website": patch
---

Deploy documentation and marketing website automatically on pushes to `main`
(path-filtered, concurrency-cancelled, least-privilege `contents: read`), with
build before deploy and manual `workflow_dispatch` still available.
