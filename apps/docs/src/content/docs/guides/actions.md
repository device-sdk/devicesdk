---
title: Actions and webhooks
description: Call a public method of a device script over HTTP, from the CLI, the dashboard, an MCP agent, or from another service with a signed webhook URL
sidebar:
  order: 997
---

You can run a method of a device script from outside: from the dashboard, a terminal, your own program, or a service such as GitHub. Use it to switch a lamp on, change a setting or ask for a reading.

Write a public method on the class and deploy it:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

export class Lamp extends DeviceEntrypoint {
  async setLevel(level: number) {
    await this.env.DEVICE.setPwmState(16, 1000, level);
    return { level };
  }
}
```

Then call it:

```bash
devicesdk call lamp setLevel 0.5
```

## Which methods can be called

- Methods that you define on the device class. The lifecycle methods (`onDeviceConnect`, `onDeviceDisconnect`, `onMessage`, `onCron`) cannot be called.
- A method marked `private` in TypeScript **can** be called, because `private` does not exist when the script runs. Name it `#method()` to keep it internal.
- The device can be offline. The method then runs, but a command to the board fails with an error.

The same rules apply to [calls between devices](/guides/inter-device-communication/).

## From the dashboard

The **Control** page of the device lists the methods. Enter the arguments, separated by commas, and click **Run**.

## From the CLI

```bash
devicesdk call lamp setLevel 0.5
devicesdk call lamp setColor '{"r":255,"g":0,"b":0}' --json
```

The first argument is the device, the second the method. Each argument after that is read as JSON; what is not valid JSON is passed as text. The command prints the value that the method returns. The project comes from `devicesdk.ts`, or from `--project`.

## Over HTTP

The token needs the `write` scope.

```bash
curl -X POST https://devicesdk.local:8080/v1/projects/home/devices/lamp/call/setLevel \
  -H "Authorization: Bearer $DEVICESDK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"args": [0.5]}'
```

```json
{ "success": true, "result": { "value": { "level": 0.5 } } }
```

`args` is a list with up to 16 arguments, in order. `value` is what the method returned, or `null`. The body can have up to 64 KiB, and the method has 30 seconds.

| Status | `code` | Meaning |
|---|---|---|
| `404` | `method_not_found` | There is no such method, or it is a lifecycle method. |
| `409` | `no_deployed_script` | The device has no script. |
| `413` | `body_too_large` | The body has more than 64 KiB. |
| `500` | `script_error` | The method failed; `error` has its message. |
| `500` | `result_not_serializable` | The value that it returned cannot be converted to JSON. |
| `504` | `action_timeout` | No result after 30 seconds. The method may still be running. |

`GET /v1/projects/home/devices/lamp/methods` lists the methods and their parameters (`read` scope).

AI agents use the [MCP](/mcp/) tools `devicesdk_list_methods` and `devicesdk_call_method`.

## Webhooks

A webhook is a URL that runs one method. The caller does not need a token: it signs each request with the secret of the webhook. Use it for services that cannot send a DeviceSDK token.

Create one for the method `onPush` of the device `doorbell`:

```bash
devicesdk webhook create doorbell onPush
```

The command prints the URL and the secret. The secret is not shown again. You can also manage webhooks on the **Control** page of the device, or in the terminal:

```bash
devicesdk webhook list doorbell
devicesdk webhook delete doorbell <webhook-id>
```

Creating and deleting needs an `admin` token, which `devicesdk login` gives you. A device can have 20 webhooks.

The method gets one argument, with the body and the headers of the request:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

interface WebhookRequest {
  body: unknown;
  headers: Record<string, string>;
}

export class Doorbell extends DeviceEntrypoint {
  async onPush(request: WebhookRequest) {
    console.log(request.headers["x-github-event"], request.body);
    await this.env.DEVICE.setGpioState(99, "high");
  }
}
```

`body` is the parsed JSON, the text when it is not JSON, or `null` when it is empty. Header names are in lower case, and the headers with credentials or signatures are left out. The answer and the limits are the same as [over HTTP](#over-http), with at most 120 requests per minute from one address.

The service must be able to reach your server and trust its certificate. For a service on the internet, use a [reverse proxy](/guides/self-hosting/#reverse-proxy-and-https) or a tunnel.

### Signing requests

The request needs one of these headers:

| Header | Signature |
|---|---|
| `X-DeviceSDK-Signature: t=<unix seconds>,v1=<hex>` | HMAC-SHA-256 of `<t>.<raw body>`. `t` must be within 5 minutes of the server clock. |
| `X-Hub-Signature-256: sha256=<hex>` | HMAC-SHA-256 of the raw body, as GitHub and Gitea send it. It has no time, so someone who captures a request can send it again. |

In GitHub, enter the URL and the secret of the webhook, and choose the content type `application/json`. To sign a request yourself:

```bash
WEBHOOK_URL='https://devicesdk.local:8080/v1/hooks/<webhook-id>'
SECRET='<secret>'
BODY='{"on":true}'; T=$(date +%s)
SIG=$(printf '%s.%s' "$T" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | awk '{print $NF}')
curl -X POST "$WEBHOOK_URL" -H "Content-Type: application/json" \
  -H "X-DeviceSDK-Signature: t=$T,v1=$SIG" -d "$BODY"
```

`401` with the code `invalid_signature` means that the webhook does not exist, the signature is wrong or `t` is too old.
