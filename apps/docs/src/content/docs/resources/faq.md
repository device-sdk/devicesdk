---
title: Frequently Asked Questions
description: Short answers about what DeviceSDK is, cost and privacy, running the server, accounts, supported boards, deploying and rolling back scripts, security, and Home Assistant.
sidebar:
  order: 999
---

## General

### What is DeviceSDK?

DeviceSDK is a self-hosted, open-source platform for IoT devices. You write TypeScript, deploy it to a server that you run, and your ESP32 and Raspberry Pi Pico boards connect to that server and do what the script says.

### Where does my script run, on the board or on the server?

On the server. The board runs a fixed firmware that connects to the server over Wi-Fi and executes commands such as "set pin 4 high". So you change a script without flashing the board again, a script can use the network and most npm libraries, and the board needs its connection to the server to work.

### What happens when the server or the Wi-Fi is down?

The board keeps its outputs as they are and tries to connect again until it can. If an output must not stay on, such as a heater, set a [fail-safe](/concepts/device-api/#fail-safe-outputs): the board then switches it by itself. To keep a button or a sensor working, use [local rules](/guides/local-rules/).

### Is DeviceSDK free?

Yes. It is open source under the AGPL-3.0 license. There are no paid plans.

### Does the server send data to anybody?

No. There is no telemetry. The server downloads firmware from GitHub Releases, and contacts other services only when you set them up, for example alerts, backups to S3 or your own scripts.

### Do I need to know electronics?

Not to begin: the [Quickstart](/quickstart/) needs only a board and a USB cable. The [recipes](/recipes/) show the wiring of each part.

## Running the server

### What do I need to run the server?

Any computer that is always on and runs Docker: a Raspberry Pi 4 or 5, a NUC, a NAS or a VPS. It is one container on one port (`8080`). See [Self-hosting](/guides/self-hosting/).

### Where is my data stored?

In one folder, `DATA_DIR` (`/data` in the container). It has the SQLite database, the deployed scripts, the firmware files, the TLS certificates and the signing keys. The server makes an encrypted [backup](/guides/self-hosting/#backup-and-restore) of it every day.

### How many devices can I have?

Up to 100 in each project, and 100 projects per account. In practice it depends on the computer that runs the server.

### Can I use the server from outside my home?

Yes, through a VPN or behind a [reverse proxy](/guides/self-hosting/#reverse-proxy-and-https) with a public certificate. Read the [security guide](/guides/security/) first.

## Accounts and access

### How do I sign in?

Open `https://<server>:8080` and create an account with an e-mail and a password. There is no confirmation e-mail: the account exists only on your server.

### How do I stop others from registering?

Create your account, then set `ALLOW_REGISTRATION=false` and restart the server. The first account can always be created, even with this setting.

### Is there an administrator account?

No. All accounts have the same rights. Each one sees only its own projects, but every account can use the server-wide functions, such as backups and signing keys. Give accounts only to people you trust.

### How does the CLI sign in?

`devicesdk login` finds the server on your network and asks you to approve the login in the browser. It must trust the certificate of the server first: see [Login](/cli/login/). In CI, use an [API token](/concepts/auth/) in `DEVICESDK_TOKEN` and the address in `DEVICESDK_API_URL`.

## Hardware

### What boards are supported?

- Raspberry Pi Pico W and Pico 2 W
- ESP32, ESP32-C3, ESP32-C61 and ESP32-S3

See [Hardware](/hardware/) for the pins and the differences.

### Can I try it without a board?

Yes. `devicesdk dev` runs your script against a virtual board in the browser, and `devicesdk test` checks it in the terminal. See [Testing without hardware](/guides/testing/).

### Can a Raspberry Pi be a device?

No. A Raspberry Pi 4 or 5 can run the server. Devices are microcontrollers.

### Which Wi-Fi do boards need?

A 2.4 GHz network without a login page. Boards do not see 5 GHz networks.

## Scripts

### Which libraries can I use?

Most npm packages: scripts run in Bun on your server, and the CLI puts the libraries into the bundle. Packages that need a compiled native part do not work. In the [dashboard editor](/guides/script-editor/) a script is one file, which can import only `@devicesdk/core`, its modules and Node.js modules.

### Can I use JavaScript instead of TypeScript?

Yes. TypeScript is better, because it finds wrong pins and payloads before you deploy.

### Can a script call other services?

Yes, with `fetch`. Keep keys and passwords in [environment variables](/concepts/env-vars/), not in the code. See the recipe [Post to a Discord webhook](/recipes/post-discord-webhook/).

### Can devices talk to each other?

Yes, if they are in the same project: `await this.env.DEVICES["lamp"].toggle()` runs the method `toggle` of the script of `lamp`. See [Inter-device communication](/guides/inter-device-communication/).

### Can I run something on a schedule?

Yes. Declare `crons` in the script, in UTC or in your time zone. See [Cron scheduling](/concepts/cron-scheduling/).

## Deployment

### How do I deploy a script?

Run `devicesdk deploy` in the folder of the project. It checks the types, builds every script and uploads it, and each device starts the new version. Use `--device <id>` for only one. You can also edit and deploy a script in the dashboard, on the **Script** page of the device.

### Can I rollback a deployment?

Yes. `devicesdk rollback <device>` goes back to the version before, and `--version <id>` to any other one. The **Versions** page of the device does the same. If a new version fails in its first minute, the server [goes back by itself](/concepts/versioning/#automatic).

### Can I deploy from CI?

Yes, with a token that has the `read` and `write` scopes:

```bash
export DEVICESDK_API_URL=https://devicesdk.example.com
export DEVICESDK_TOKEN=<token>
npx @devicesdk/cli deploy --message "$(git rev-parse --short HEAD)"
```

If the server uses its own certificate, also set `NODE_EXTRA_CA_CERTS` to the path of its `ca.pem`.

### Do I need to flash the board for each change?

No. You flash it once. After that a deploy changes only the script on the server. For new firmware, see [Updating firmware](/guides/updating-firmware/).

## Security

### Are the connections encrypted?

Yes. The server uses HTTPS and WSS from the first start, with its own certificate authority. Flashing writes that authority to the board, so the board connects only to your server.

### Can I run scripts from people I do not trust?

No. Scripts have the full rights of the server process. Each one runs in its own thread, which protects the others from a crash, not from harmful code.

### What can somebody with my board find out?

The Wi-Fi password and the token of that device: they are not encrypted in its flash memory. Rotate the token if you lose a board. See the [security guide](/guides/security/).

## Integrations

### Can I integrate with Home Assistant?

Yes. The [integration](/guides/home-assistant/) shows your devices as sensors, switches, lights and numbers, and can call methods of your scripts.

### Can I get notifications?

Yes. The server can send [alerts](/guides/alerts/) to a webhook or ntfy when a device goes offline, a script fails or a value crosses a limit. For anything else, call the service from your script.

### Can an AI agent use DeviceSDK?

Yes. Each server has an [MCP server](/mcp/) at `/mcp` with tools to write, simulate, deploy and debug scripts. See [Agent setup](/agent-setup/).

### Is there a mobile app?

No. The dashboard works on a phone.

## Help

### Where do I get help or report a bug?

- [Troubleshooting](/resources/troubleshooting/) and the [error reference](/errors/)
- [Discord](https://discord.gg/WuNhbXGsBy) for questions
- [GitHub issues](https://github.com/device-sdk/devicesdk/issues) for bugs and ideas. The [roadmap](https://github.com/device-sdk/devicesdk/blob/main/ROADMAP.md) shows what is planned.
