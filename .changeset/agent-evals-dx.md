---
"@devicesdk/cli": patch
"@devicesdk/docs": patch
---

Add an offline agent evaluation harness and fix the DX issues it surfaced:
`devicesdk init --no-git` now actually skips `git init` when passed through
Commander, `init` gains `--no-install` for offline/CI scaffolding,
`devicesdk logs --json` help and docs now describe the standard
`{ ok, command, data }` envelope, and `devicesdk backup create --json` returns
`passphrase_required` as a structured JSON error with a hint. The CLI also
propagates the per-command `--json` flag to the global error boundary so
unhandled command errors emit JSON instead of human stderr when `--json` was
used without `DEVICESDK_OUTPUT=json`.
