---
title: Error reference
description: Stable error codes returned by the DeviceSDK API and CLI
sidebar:
  order: 0
---


DeviceSDK API responses use a `{ success: false, error, code, docs }` shape on every error path. The `code` is a stable identifier suitable for `===` comparison; the `docs` URL points to a page on this site explaining the error and the most common fix.

The CLI surfaces the same fields on `DeviceSDKApiError` instances:

```typescript
import { DeviceSDKApiError } from "@devicesdk/cli";
try { /* ... */ }
catch (err) {
  if (err instanceof DeviceSDKApiError) {
    console.error(err.message);
    if (err.code === "invalid_token") await login();
    if (err.docs) console.error(`See ${err.docs}`);
  }
}
```

## Error codes

- [`missing_credentials`](./missing_credentials/) - no Bearer token, session cookie, or CLI token on the request
- [`invalid_token`](./invalid_token/) - token does not match any active session/API/legacy entry
- [`invalid_cli_token`](./invalid_cli_token/) - CLI token (`dsdk_*`) is missing, expired, or revoked
- [`token_scope_missing`](./token_scope_missing/) - the credential predates token scopes
- [`insufficient_scope`](./insufficient_scope/) - valid credential, missing the scope the route needs
- [`device_token_scope`](./device_token_scope/) - a device credential used outside its own WebSocket
- [`oauth_requires_https`](./oauth_requires_https/) - OAuth discovery over plain HTTP
- [`invalid_request`](./invalid_request/) - arguments failed validation; nothing changed
- [`invalid_slug`](./invalid_slug/) - an internal UUID where a project/device slug was expected
- [`not_found`](./not_found/) - the project, device, version or env key does not exist
- [`anchor_not_found`](./anchor_not_found/) - the docs page exists, but that heading anchor does not
- [`conflict`](./conflict/) - the resource changed mid-request; re-read and retry
- [`device_offline`](./device_offline/) - the device is not connected
- [`unavailable`](./unavailable/) - a backend/device-service failure (retryable, not a device statement)
- [`device_timeout`](./device_timeout/) - the device did not answer within 5 seconds
- [`script_error`](./script_error/) - a method of the device script threw or returned a value that is not JSON
- [`action_timeout`](./action_timeout/) - a method of the device script gave no result in 30 seconds
- [`handshake_incomplete`](./handshake_incomplete/) - socket open, firmware never announced capabilities
- [`firmware_too_old`](./firmware_too_old/) - firmware predates the capabilities handshake; reflash
- [`command_not_supported`](./command_not_supported/) - the connected firmware does not implement the command
- [`rate_limited`](./rate_limited/) - too many MCP tool calls per token and class
- [`simulation_disabled`](./simulation_disabled/) - the operator turned off `devicesdk_simulate`
- [`simulation_inline_disabled`](./simulation_inline_disabled/) - inline simulation scripts are not allowed without a sandbox
- [`simulation_timeout`](./simulation_timeout/) - the simulated script hit the hard timeout and was killed
- [`simulation_failed`](./simulation_failed/) - the simulation process crashed or could not complete
- [`docs_index_missing`](./docs_index_missing/) - the server has no local docs search index
- [`missing_query`](./missing_query/) - `devicesdk_docs_search` was called with an empty query
- [`plan_token_required`](./plan_token_required/) - MCP `confirm: true` without the `plan_token` from its plan
- [`plan_token_invalid`](./plan_token_invalid/) - unknown plan token, or issued to another user, credential or tool
- [`plan_token_expired`](./plan_token_expired/) - plan token older than 5 minutes; plan again
- [`plan_token_used`](./plan_token_used/) - single-use plan token already consumed
- [`plan_mismatch`](./plan_mismatch/) - confirmed tool/arguments differ from the approved plan
- [`plan_state_changed`](./plan_state_changed/) - target state changed between plan and confirm; plan again
- [`internal_error`](./internal_error/) - the server failed after validation

MCP tool calls wrap these in one envelope (`{success: false, error: {code, message, hint, docs, retryable, details}}`); see the [MCP guide](/mcp/#errors) for the exact shape.

If you hit an error code that isn't listed here, please [open an issue](https://github.com/device-sdk/devicesdk/issues) so we can document it.
