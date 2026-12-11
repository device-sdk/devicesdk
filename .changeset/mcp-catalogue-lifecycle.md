---
"@devicesdk/server": minor
"@devicesdk/docs": minor
---

MCP: complete the tool catalogue with the REST-backed lifecycle tools
(plans/016 F2.4, catalogue 5.1).

- New: `devicesdk_create_project`, `devicesdk_update_project`,
  `devicesdk_create_device` (result carries the flash instructions),
  `devicesdk_update_device`, `devicesdk_get_script_version` (a version or the
  current script), `devicesdk_get_entities`, `devicesdk_deploy_batch`,
  `devicesdk_device_token_rotate` and `devicesdk_diagnostics`.
- Renamed/merged, no aliases: `devicesdk_device_metrics` +
  `devicesdk_project_metrics` -> `devicesdk_metrics` (deviceId optional);
  `devicesdk_list_script_versions` -> `devicesdk_list_versions`.
- Delete branches (`action: "delete"` on update_project/update_device) and
  token rotation need the `admin` scope and `confirm: true`; without confirm
  they return a plan. `deploy_batch` always needs confirm (connected devices
  restart) and validates every script on `dry_run`.
- `devicesdk_diagnostics` aggregates status, capabilities, deployed version,
  recent errors and metrics in one call; firmware telemetry (heap, RSSI,
  uptime, reset reason, queue depth) is null with a note until F4.
- Every new tool has an outputSchema, complete annotations, a declared scope
  and rate-limit class; argument-dependent branches (delete, metrics, script
  read, diagnostics' extra reads) are covered by the route-scope parity test.
  `openWorldHint` remains true only for `send_command`.
