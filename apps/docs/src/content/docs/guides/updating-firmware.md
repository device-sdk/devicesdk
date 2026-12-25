---
title: Updating firmware
description: Update the firmware of one device or a whole project over the network, from the dashboard or the CLI
sidebar:
  order: 5
---

Each server release brings the matching device firmware. After you update the server, your devices keep running their old firmware until you update them.

## Which boards update over the network

| Board | Update |
|---|---|
| ESP32 with 8 MB of flash (ESP32-C61) | Over the network |
| ESP32 with 4 MB of flash | [Over USB](/cli/flash/) |
| Raspberry Pi Pico W and Pico 2 W | [Over USB](/cli/flash/) |

A device must have been flashed over USB once with firmware 1.0.0 or later.

## From the dashboard

1. Open the project and go to the **Firmware** page. It lists the firmware each device runs and the update it can take.
2. Click **Update** next to a device, or **Update all**.
3. Wait for the status to go back to **Up to date**. A device takes about a minute, and its script does not run during the restart.

Try one device first, and update the others once it is back online.

The first time you install a release, the server checks that it was built by the DeviceSDK release workflow on GitHub and then signs it with your server's key. This needs internet access on the server.

## From the CLI

```bash
devicesdk ota status my-project                # what each device runs
devicesdk ota sign esp32c61-8mb                # once per release
devicesdk ota update my-project sensor-1 --yes # one device
devicesdk ota update my-project --yes          # all of them
```

Without `--yes`, `ota update` only shows what it would do. See the [`ota` reference](/cli/ota/).

## When an update fails

The device keeps its previous firmware next to the new one. If the new firmware crashes, or can't connect to the server within about 10 minutes, the device goes back to the previous version. The Firmware tab then shows the reason of the failure, and you can try again.

Devices that are offline are skipped. Update them when they are back.

## Next steps

- [OTA signing and trust keys](/guides/ota-signing/): how updates are signed and verified.
- [Alerts](/guides/alerts/): get notified when a device goes offline.
