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
  the 10 latest error and 10 latest warning lines and metrics in one call (5
  REST reads, charged as 5 read units); firmware telemetry (heap, RSSI, uptime,
  reset reason, queue depth) is null with a note until F4, and `current_script`
  is null on a device with no deployed script.
- `devicesdk_get_script_version` caps script source at 64,000 characters with
  `characters`/`offset`/`truncated`, and returns a successful
  `{version_id: null, script: null}` when nothing is deployed instead of a 404.
- Device-derived payloads (logs, entities, script source, diagnostics errors and
  warnings) are marked `content_trust: "untrusted"` with `untrusted_fields`.
- `deploy_batch` is bounded (max 100 devices and 4 MB of script per call,
  validated before parsing) and its entrypoint uses the same JS identifier rule
  as the REST route; neither it nor token rotation is idempotent, and rotation
  gets its own low `admin` rate-limit bucket (`MCP_RATE_LIMIT_ADMIN_PER_MIN`).
- Delete/rotate plans verify the resource exists when the token can read and
  spell out the cascade, including best-effort blob cleanup.
- Every new tool has an outputSchema, complete annotations, a declared scope
  and rate-limit class; argument-dependent branches (delete, metrics, script
  read, diagnostics' extra reads) are covered by the route-scope parity test.
  `openWorldHint` remains true only for `send_command`.
