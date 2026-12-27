---
title: Error reference
description: All error codes of the DeviceSDK REST API, MCP tools and CLI - HTTP status, meaning, whether a retry helps, and a link to the fix
sidebar:
  order: 0
---

Find the `code` of your error on this page. Each code links to the page that
says how to fix it. **Retry** says if the same request can work later without a
change.

## What an error looks like

The same codes appear in three formats:

| Where | Format |
| --- | --- |
| REST API | `{ "success": false, "error": "<message>", "code": "...", "hint": "...", "docs": "..." }` |
| MCP tools | `{ "success": false, "error": { "code", "message", "hint", "docs", "retryable", "details" } }`, see [MCP errors](/mcp/#errors) |
| CLI with `--json` | `{ "ok": false, "command": "...", "error": { "code", "message", "hint", "docs" } }`, see [CLI output](/cli/#machine-readable-output) |

In the REST API, `code`, `hint` and `docs` are not always present. Without a
`code`, use the HTTP status:

| HTTP status | Meaning | Same as |
| --- | --- | --- |
| `400` | A value is not valid | [`invalid_request`](/errors/invalid_request/) |
| `404` | It does not exist | [`not_found`](/errors/not_found/) |
| `409` | It already exists, or is busy | [`conflict`](/errors/conflict/) |
| `413` | The request is too large | `body_too_large` |
| `429` | Too many requests | [`rate_limited`](/errors/rate_limited/) |
| `500` | Failure in the server | [`internal_error`](/errors/internal_error/) |
| `503` | Temporary failure | [`unavailable`](/errors/unavailable/) |
| `504` | The device gave no answer | [`device_timeout`](/errors/device_timeout/) |

## Login and permissions

| Code | HTTP | Meaning | Retry |
| --- | --- | --- | --- |
| [`missing_credentials`](/errors/missing_credentials/) | 401 | No token and no login | No |
| [`invalid_token`](/errors/invalid_token/) (`token_invalid` in MCP) | 401 | Unknown, expired or revoked token | No |
| [`invalid_cli_token`](/errors/invalid_cli_token/) | 401 | The CLI login ended | No |
| [`token_scope_missing`](/errors/token_scope_missing/) | 401 | Old token without scopes | No |
| [`insufficient_scope`](/errors/insufficient_scope/) | 403 | The token does not have the scope | No |
| [`insufficient_role`](/errors/insufficient_scope/#insufficient_role) | 403 | You can only view this shared project, or only its owner can do this | No |
| [`session_required`](/errors/insufficient_scope/#session_required) | 403 | Only a dashboard login can approve this | No |
| [`device_token_scope`](/errors/device_token_scope/) | 403 | The token of a device used for something else | No |
| [`invalid_device_token`](/errors/device_token_scope/) | 401 | The token belongs to no device, or to another one | No |
| [`oauth_requires_https`](/errors/oauth_requires_https/) | 403 | MCP browser login over plain HTTP | No |
| [`invalid_signature`](/guides/actions/#signing-requests) | 401 | The signature of a webhook call is wrong or too old | No |
| [`tls_required`](/guides/self-hosting/#tls-with-a-pinned-ca) | 426 | The server accepts only HTTPS | No |

The CLI login itself can also answer `authorization_expired` or
`invalid_device_code` (400): the code on the screen is too old. Run
[`devicesdk login`](/cli/login/) again.

## Requests

| Code | HTTP | Meaning | Retry |
| --- | --- | --- | --- |
| [`invalid_request`](/errors/invalid_request/) | 400 | A value is not valid. The REST API also uses `invalid_argument` and `invalid_cursor`. | No |
| [`invalid_slug`](/errors/invalid_slug/) | 404 | An internal id where a slug belongs | No |
| [`not_found`](/errors/not_found/) | 404 | Nothing has that name | No |
| [`conflict`](/errors/conflict/) | 409 | It already exists, or changed meanwhile | After you check |
| [`rate_limited`](/errors/rate_limited/) | 429 | Too many requests | After the wait time |
| [`body_too_large`](/concepts/rate-limits/) | 413 | The request is too large | No |
| [`internal_error`](/errors/internal_error/) | 500 | Failure in the server | After you check |
| [`unavailable`](/errors/unavailable/) | 503 | Temporary failure in the server | Yes |

## Devices and scripts

| Code | HTTP | Meaning | Retry |
| --- | --- | --- | --- |
| [`device_offline`](/errors/device_offline/) | 503 | The device is not connected, or sleeps | When it is connected |
| [`handshake_incomplete`](/errors/handshake_incomplete/) | 503 | The device is still connecting | Yes |
| [`device_timeout`](/errors/device_timeout/) | 504 | No answer in 5 seconds | If a repeat is harmless |
| [`command_not_supported`](/errors/command_not_supported/) | 400 | The firmware does not have this command | No |
| [`firmware_too_old`](/errors/firmware_too_old/) | 503 | The server refuses the firmware of the device. Also `protocol_mismatch` and `invalid_handshake`. | No |
| [`script_error`](/errors/script_error/) | 500 | A script method failed | No |
| [`result_not_serializable`](/errors/script_error/) | 500 | A script method returned something that is not JSON | No |
| [`action_timeout`](/errors/action_timeout/) | 504 | A script method took more than 30 seconds | After you check |
| [`method_not_found`](/guides/actions/) | 404 | The deployed script has no method with that name | No |
| [`no_deployed_script`](/cli/deploy/) | 409 | The device has no script yet. Deploy one. | No |
| [`mqtt_disabled`](/guides/mqtt/#turn-it-on) | 400 | A firmware with MQTT, from a server that has MQTT off | No |
| [`firmware_without_mqtt`](/guides/mqtt/#flash-a-board) | 400 | The firmware on the server is older than 1.1.0 | No |
| [`no_wifi_setup`](/guides/wifi-setup/) | 404 | This device has no Wi-Fi setup network | No |
| [`alerts_disabled`](/guides/alerts/#configuration) | 409 | The server has no alert targets | No |

## MCP plans

An MCP tool returns these when a confirmation is not right. Nothing was executed.
[How plans work](/mcp/#confirm-an-action-dry_run-confirm-and-plan_token).

| Code | Meaning | Retry |
| --- | --- | --- |
| [`plan_token_required`](/errors/plan_token_required/) | `confirm: true` without a `plan_token` | No |
| [`plan_token_invalid`](/errors/plan_token_invalid/) | Unknown token, or from another credential | No |
| [`plan_token_expired`](/errors/plan_token_expired/) | Older than 5 minutes | No |
| [`plan_token_used`](/errors/plan_token_used/) | Already used | No |
| [`plan_mismatch`](/errors/plan_mismatch/) | Other arguments than the plan | With the arguments of the plan |
| [`plan_state_changed`](/errors/plan_state_changed/) | The device or project changed after the plan | No |

## MCP simulation and docs

| Code | Meaning | Retry |
| --- | --- | --- |
| [`simulation_disabled`](/errors/simulation_disabled/) | The server does not run simulations | No |
| [`simulation_inline_disabled`](/errors/simulation_inline_disabled/) | The server cannot run code sent in `script` | No |
| [`simulation_timeout`](/errors/simulation_timeout/) | The script did not finish in time | After a change |
| [`simulation_failed`](/errors/simulation_failed/) | The simulation stopped without a result | Once |
| [`docs_index_missing`](/errors/docs_index_missing/) | The server has no copy of the docs | No |
| [`missing_query`](/errors/missing_query/) | The search text is empty | No |
| [`anchor_not_found`](/errors/anchor_not_found/) | The docs page has no such section | No |

## Firmware download and updates

[Updating firmware](/guides/updating-firmware/) explains the first group,
[OTA signing](/guides/ota-signing/) the second.

| Code | HTTP | Meaning | Retry |
| --- | --- | --- | --- |
| `ota_not_supported` | 409 | The board has no 8 MB update layout. Update it over USB. | No |
| `no_release` | 409 | No signed build is newer than the one on the device | No |
| `ota_in_progress` | 409 | An update of this device is already running | When it ends |
| `ota_expired`, `ota_not_downloadable`, `ota_download_limit` | 409 | The device can no longer download this update. Start a new one. | No |
| `FIRMWARE_NOT_PUBLISHED` | 404 | The server does not have this firmware yet | When the server has internet access |
| `FLASH_SIZE_NOT_SUPPORTED` | 400 | This board has no firmware for that flash size | No |
| `uf2_ca_slots`, `firmware_predates_config_marker` | 400 | The firmware image is too old for this server | No |

| Code | HTTP | Meaning | Retry |
| --- | --- | --- | --- |
| `artifact_missing` | 400 | The build to sign is not on the server | No |
| `sha256_mismatch`, `size_mismatch` | 400 | The build is not the one you named | No |
| `invalid_target`, `invalid_build`, `invalid_min_build`, `invalid_version`, `invalid_sha256`, `version_build_mismatch` | 400 | A value of the build is not valid | No |
| `build_exists`, `build_downgrade`, `build_jump_too_large` | 400 | The build number does not follow the last signed one | No |
| `attestation_failed`, `attestation_unavailable` | 503 | The origin of the build could not be checked at GitHub | Yes |
| `ota_unavailable` | 503 | The server has no signing keys ready | After you check the server log |

## Backups and server keys

See [`devicesdk backup`](/cli/backup/), [`devicesdk tls`](/cli/tls/) and
[`devicesdk ota`](/cli/ota/).

| Code | HTTP | Meaning | Retry |
| --- | --- | --- | --- |
| `backup_in_progress` | 409 | A backup is already running | When it ends |
| `passphrase_required` | 400 | The archive needs a passphrase: use `--passphrase-file` | No |
| `passphrase_failed` | CLI | Wrong passphrase | No |
| `corrupt_archive`, `checksum_mismatch`, `manifest_mismatch`, `manifest_checksum_mismatch`, `integrity_check_failed` | CLI | The archive is damaged. Use another copy. | No |
| `schema_too_new`, `unsupported_format_version` | CLI | The archive is from a newer version. Update first. | No |
| `server_running` | CLI | Stop the server before a restore | No |
| `standby_ca_exported`, `standby_key_not_present` | 409 | The standby key was already moved off the server | No |

## CLI

These come from the `devicesdk` command itself. The exit codes are in
[CLI output](/cli/#exit-codes).

| Code | Meaning | Fix |
| --- | --- | --- |
| `not_authenticated`, `session_expired` | You are not logged in | [`devicesdk login`](/cli/login/) |
| `no_server_configured` | The CLI does not know your server | `devicesdk login --host https://<server>:8080` |
| `login_denied`, `login_timeout` | The login was refused, or not approved in time | [`devicesdk login`](/cli/login/) |
| `tls_untrusted_ca` | Your computer does not trust the certificate of the server | Set `NODE_EXTRA_CA_CERTS`, see [TLS](/guides/self-hosting/#tls-with-a-pinned-ca) |
| `tls_hostname_mismatch` | The certificate is for another name | Use a name that is in the certificate, see [`devicesdk tls`](/cli/tls/) |
| `tls_cert_expired`, `tls_cert_not_yet_valid` | The certificate is not valid today | Check the clock of both computers |
| `plaintext_server` | You used `https://` and the server speaks plain HTTP | Check the address and the TLS settings of the server |
| `config_not_found`, `config_load_failed`, `config_invalid` | `devicesdk.ts` is missing or not valid | Run the command in the project directory |
| `no_devices_configured`, `device_not_in_config` | The device is not in `devicesdk.ts` | Check the names in `devices` |
| `typecheck_failed`, `build_failed` | The script has errors | Read `details`, see [`devicesdk build`](/cli/build/) |
| `script_too_large` | The built script is over the size limit | See [Rate limits](/concepts/rate-limits/#deployment-limits) |
| `deploy_partial_failure` | Some devices were deployed and others not | Read `data`, see [`devicesdk deploy`](/cli/deploy/) |
| `test_failed` | A device failed in `devicesdk test` | See [`devicesdk test`](/cli/test/) |
| `no_previous_version`, `version_not_found` | There is no such version to go back to | See [Versioning](/concepts/versioning/) |
| `firmware_not_published` | The server does not have the firmware yet | Check that the server has internet access |
| `esptool_missing` | `esptool` is not installed | `pip install esptool`, see [`devicesdk flash`](/cli/flash/) |
| `port_denied` | You may not open the USB port | See [`devicesdk flash`](/cli/flash/) |

Codes that start with `invalid_`, `missing_` or `conflicting_` mean a wrong
argument: read `message` and run the command with `--help`. Codes that end in
`_failed` mean that the command stopped for the reason in `message`.

## A code that is not here

Read `message` and `hint`. Then
[open an issue](https://github.com/device-sdk/devicesdk/issues), so that it can be
documented.
