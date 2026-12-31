---
title: Changing a device's Wi-Fi
description: "Give a device new Wi-Fi settings or a new server address from a phone, without a USB cable, with Change Wi-Fi in the dashboard or devicesdk wifi"
sidebar:
  order: 4
---

When a device can't join its Wi-Fi, it opens its own network. Join it with a phone to enter the new settings. Use this when you change your router or its password, or move the device.

This needs firmware 1.1.0 or later. Flash a board with older firmware [over USB](/cli/flash/) once.

## Change the Wi-Fi

1. Find the name and password of the network that the device opens. In the dashboard, open the device and click **Change Wi-Fi**. In a terminal:

   ```bash
   devicesdk wifi sensor-1
   ```

2. Wait until the device opens the network `DeviceSDK-<device>`. A device that loses its Wi-Fi does it after five minutes. To make it faster, restart the device where its old Wi-Fi is not available: it then takes about a minute.
3. Join that network with a phone. The setup page opens by itself. If it doesn't, go to `http://192.168.4.1`.
4. Choose the Wi-Fi, enter its password and save. The device restarts and connects.

The boards only join 2.4 GHz networks. If the new settings don't work, the network appears again and the page says why: the Wi-Fi was not found, or the password was wrong.

You can change the server address on the same page. It has up to 32 characters, for example `devicesdk.local:8080`.

## Set up the Wi-Fi after flashing

To prepare a device without knowing its Wi-Fi, leave the Wi-Fi name empty when you [flash it from the dashboard](/cli/flash/#flash-from-the-dashboard). The device then opens its own network a few seconds after it starts.

## When the network doesn't open

- **The Wi-Fi disappeared less than five minutes ago.** The device waits, because the router may only be restarting. Restart the device to wait one minute.
- **The old Wi-Fi is still there.** The device joins it.
- **The device woke up from [deep sleep](/guides/battery/).** It doesn't open the network then. Cut the power and start it again.
- **The device just installed a firmware update.** It opens the network only after the update is confirmed.
- **`devicesdk wifi` fails with `no_wifi_setup`.** The device was never flashed with firmware that supports this. Flash it once over USB.

The device joins the old Wi-Fi again if that comes back, for example after a power cut, and closes its own network. The [rules on the board](/guides/local-rules/) work all the time. An ESP32 looks for it all the time. A Pico closes its network for a minute to look for it, when no phone used the network for five minutes.

## devicesdk wifi

```bash
devicesdk wifi sensor-1 --json
```

```json
{ "ok": true, "command": "wifi", "data": { "projectId": "greenhouse", "deviceId": "sensor-1", "network": "DeviceSDK-sensor-1", "password": "..." } }
```

It reads the project from `devicesdk.ts`. Use `--project` to name another one, `--config` for another file, and `--json` for a [JSON document](/cli/#machine-readable-output).

It needs a login, or a token with the `hardware` scope.

## Security

- The network uses WPA2. Each device has its own password, which changes each time you flash it. Someone who has it can change the settings while the network is open.
- The page never shows the current Wi-Fi password.
- Changing the server address doesn't let another server control the device: it only connects to a server with a certificate from your CA.

## Related

- [Updating firmware](/guides/updating-firmware/) - install new firmware over the network
- [Alerts](/guides/alerts/) - get a message when a device goes offline
