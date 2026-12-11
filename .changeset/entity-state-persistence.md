---
"@devicesdk/server": minor
"@devicesdk/cli": minor
---

Persist entity state (plans/014): `DEVICE.emitState(entityId, value)` now stores
a last-known value per entity plus a bounded history (7 days / 10k rows per
device, 1 s coalescing, repeated-value dedupe with a 5 minute heartbeat, 4 KB
value cap, 50 writes/s budget, 256 persisted entities per device - beyond the
cap live watchers still receive the value but it is not stored) in
`device_entity_states` and
`device_entity_state_latest`. Attached watchers receive the last-known values as
`state` frames with `replay: true`; new REST routes `GET .../state` and
`GET .../state/:entity` (since/until/limit/cursor/downsample, `read` scope) and a
`devicesdk_device_state` MCP tool expose them. Deleting a device/project/account
removes the rows; the janitor prunes history by retention. New
`devicesdk state [device] [entity]` CLI command (latest values, history, live
tail, `--json`).
