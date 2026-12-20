---
"@devicesdk/cli": minor
---

Add `devicesdk rollback <device> [--version <id>] [--json]`, which activates a
previously uploaded script version through the existing deploy-version API.
Without `--version` it returns to the version created before the currently
deployed one and fails with an actionable hint when there is no earlier
version; `--json` uses the standard `{ok, command, data/error}` envelope.
Note: enabling positional options means the root `--version`/`-V` flag must come
before the subcommand, so `devicesdk deploy --version` no longer prints the CLI
version - use `devicesdk --version` instead.
