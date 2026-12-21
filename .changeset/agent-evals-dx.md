---
"@devicesdk/cli": patch
"@devicesdk/docs": patch
---

Add an offline agent evaluation harness and fix the DX issues it surfaced:
`devicesdk init --no-git` now actually skips `git init` when passed through
Commander, `init` gains `--no-install` for offline/CI scaffolding, and the
`devicesdk logs --json` help and docs now describe the standard
`{ ok, command, data }` envelope.
