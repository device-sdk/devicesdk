---
"@devicesdk/server": patch
"@devicesdk/docs": patch
---

Report ignored `confirm` and ignored `plan_token` controls on MCP write calls where confirmation is not a gate (non-disruptive `send_command`, known-offline `upload_script`/`deploy_version`): the executed `result` gains an optional additive `notices` array (`confirm_ignored`, `plan_token_ignored`) and never echoes the token. Output schemas, the legacy tools/list snapshot, MCP docs and plan 025 are updated.
