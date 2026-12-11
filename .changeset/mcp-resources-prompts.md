---
"@devicesdk/server": minor
"@devicesdk/docs": minor
---

MCP: project/device resources, firmware target matrix and agent playbooks
(plans/016 F2.7, section 5.2).

- New resources: `devicesdk://projects/{slug}` (summary + devices),
  `devicesdk://projects/{slug}/devices/{slug}` (state, firmware, capabilities,
  deployed version metadata, entities; no env values, tokens or script body)
  and `devicesdk://firmware/targets` (targets, pinned image assets and the
  platform command vocabulary, generated from FIRMWARE_FAMILIES,
  DEVICE_TYPES and DEVICE_COMMAND_TYPES).
- Resources check the `read` scope in list and read, spend the read rate-limit
  bucket, cap output (32k chars, entity list truncation), mark device text as
  untrusted and read through the caller's own credential, so a URI cannot
  expose another account.
- New prompts `debug-device`, `deploy-script` and `onboard-device`: slug-
  validated arguments, free text embedded as JSON-quoted data, and only tools
  that exist in the catalogue (unit-tested against it).
- Instructions and the MCP docs cover the new resources and prompts.
