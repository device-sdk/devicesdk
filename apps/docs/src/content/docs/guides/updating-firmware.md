---
title: Updating firmware
description: "Update the firmware of one device or a whole project over the network, from the Firmware page of the dashboard or with devicesdk ota, and what happens when it fails"
sidebar:
  order: 5
---

Each server release brings the matching firmware for the devices. After you update the server, your devices keep their firmware until you update them.

## Which boards update over the network

| Board | How to update |
|---|---|
| ESP32-C61 | Over the network, as on this page |
| ESP32-S3 | Over the network, as on this page |
| ESP32 and ESP32-C3 with firmware 1.1.0 or later | Over the network, as on this page |
| ESP32 and ESP32-C3 with firmware 1.0.0 | [Over USB](/cli/flash/), one last time |
| Pico W and Pico 2 W with firmware 1.1.0 or later | Over the network, as on this page |
| Pico W and Pico 2 W with firmware 1.0.0 | [Over USB](/cli/flash/), one last time |

Every board gets its first firmware over USB. On the ESP32, the ESP32-C3 and the Pico, firmware 1.1.0 divides the flash memory in another way to make room for updates, and only a flash over USB can do that.

## From the dashboard

1. Open the project and go to its **Firmware** page. It shows the firmware of each device and the update it can take.
2. Click **Update** next to one device, or **Update all** for the rest.
3. Wait until the device is **Up to date**. It takes about a minute, and the script doesn't run while the device restarts.

Update one device first. Continue with the others when it is back online.

## From the CLI

```bash
devicesdk ota status greenhouse                 # what each device runs
devicesdk ota sign esp32c61-8mb                 # once per release and chip
devicesdk ota update greenhouse sensor-1 --yes  # one device
devicesdk ota update greenhouse --yes           # all of them
```

The names to sign are `esp32-4mb`, `esp32c3-4mb`, `esp32c61-8mb`, `esp32s3-4mb`, `pico-w` and `pico2-w`. Without `--yes`, `ota update` only shows what it would do. See [`devicesdk ota`](/cli/ota/).

## The first update of each release

Devices only install firmware signed by your server. Before it signs a release, the server checks on GitHub that the DeviceSDK release workflow built it. The server needs internet access for this. The dashboard signs the release for you; in the CLI, use `devicesdk ota sign`.

## When an update fails

The device keeps its previous firmware next to the new one. If the new one crashes, or doesn't connect to the server within about 10 minutes, the device goes back by itself. The **Firmware** page shows the reason, and you can try again.

Devices that are offline are skipped. Update them when they are back.

## Related

- [OTA signing and trust keys](/guides/ota-signing/) - how updates are signed and checked
- [Alerts](/guides/alerts/) - get a message when a device goes offline
