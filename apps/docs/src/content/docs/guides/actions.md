---
title: Actions and webhooks
description: Call a device script method over HTTP, from the CLI or from a signed webhook
sidebar:
  order: 997
---

Every public method you define on a device class can be called from outside the
script: with an API token, from the CLI, or by a third party through a signed
webhook.

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

export class Lamp extends DeviceEntrypoint {
	async setLevel(level: number) {
		await this.env.DEVICE.setPwmState(16, 1000, level);
		return { level };
	}
}
```

The rules are the same as for [inter-device calls](/guides/inter-device-communication/):

- Only methods defined on the device class itself can be called. Lifecycle hooks
  (`onDeviceConnect`, `onMessage`, `onCron`, ...) cannot.
- TypeScript's `private` is erased at build time, so a `private` method **is**
  callable. Use `#name()` for a method that must stay internal.
- The device can be offline. A method that only uses KV works; one that sends a
  hardware command throws.

## Over HTTP

```bash
curl -X POST https://devicesdk.local:8080/v1/projects/home/devices/lamp/call/setLevel \
  -H "Authorization: Bearer $DEVICESDK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"args": [0.5]}'
```

```json
{ "success": true, "result": { "value": { "level": 0.5 } } }
```

`GET .../devices/lamp/methods` lists the methods that you can call. In the dashboard, the
**Control** page of the device has a button for each one.

The token needs the `write` scope. `args` holds up to 16 positional arguments,
the body is limited to 64 KiB, and the method has 30 seconds to finish.

| Status | `code` | Meaning |
|---|---|---|
| `404` | `method_not_found` | No such method, or it is a lifecycle hook. |
| `409` | `no_deployed_script` | Nothing is deployed to the device. |
| `500` | `script_error` | The method threw; `error` has its message. |
| `500` | `result_not_serializable` | The return value cannot be converted to JSON. |
| `504` | `action_timeout` | No result after 30 seconds. The method may still be running. |

## From the CLI

```bash
devicesdk call lamp setLevel 0.5
devicesdk call lamp setColor '{"r":255,"g":0,"b":0}' --json
```

Each argument is parsed as JSON, and passed as a string when it is not valid
JSON.

## Webhooks

A webhook is a URL that runs one method without an API token. Each request must
be signed with the webhook's own secret:

```bash
devicesdk webhook create doorbell onPush
devicesdk webhook list doorbell
devicesdk webhook delete doorbell <webhook-id>
```

You can also manage them in the **Control** page of the device.

The secret is shown once. Creating and deleting webhooks needs an `admin` token.

The method receives a single argument with the parsed JSON `body` (or the raw
text) and the request `headers`, without credentials and signatures:

```typescript
async onPush(event: { body: unknown; headers: Record<string, string> }) {
	console.log(event.headers["x-github-event"], event.body);
}
```

The response is the same as for a direct call.

### Signing requests

Send one of these headers:

| Header | Signature |
|---|---|
| `X-DeviceSDK-Signature: t=<unix seconds>,v1=<hex>` | HMAC-SHA-256 of `<t>.<raw body>`. Requests more than 5 minutes old are rejected. |
| `X-Hub-Signature-256: sha256=<hex>` | HMAC-SHA-256 of the raw body, as sent by GitHub and Gitea. It has no timestamp, so a captured request can be replayed. |

```bash
BODY='{"on":true}'; T=$(date +%s)
SIG=$(printf '%s.%s' "$T" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | awk '{print $NF}')
curl -X POST "$WEBHOOK_URL" -H "Content-Type: application/json" \
  -H "X-DeviceSDK-Signature: t=$T,v1=$SIG" -d "$BODY"
```

An unknown webhook and a wrong signature both return `401` with the code
`invalid_signature`. The sender must be able to reach your server and trust its
certificate, so an internet service needs a reverse proxy or tunnel in front.
