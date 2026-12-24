---
title: Changing a device's Wi-Fi
description: Give an ESP32 new Wi-Fi settings from a phone, without a USB cable
sidebar:
  order: 4
---

When an ESP32 can't join its Wi-Fi, it opens its own network. Join it with a phone to enter the new Wi-Fi name and password. Use this when you change your router or password, or move the device to another place.

This needs ESP32 firmware 1.1.0 or later. Pico boards don't have it: [flash them again](/cli/flash/) with the new settings.

## Change the Wi-Fi

1. In the dashboard, open the device and click **Change Wi-Fi**. It shows the name and password of the device's own network. In a terminal, use `devicesdk wifi <device>`.
2. Restart the device. If it can't join its Wi-Fi for about a minute, it opens the network `DeviceSDK-<device>`.
3. Join that network with a phone. The setup page opens by itself; if it doesn't, go to `http://192.168.4.1`.
4. Choose the Wi-Fi, enter its password and save. The device restarts and connects.

If the new settings don't work, the network appears again and the page says why: the network was not found, or the password was not accepted. ESP32 boards only join 2.4 GHz networks.

The page also lets you change the server address, in case the server moved too.

## Set up the Wi-Fi after flashing

To prepare a device without knowing its Wi-Fi, leave the Wi-Fi name empty when you [flash it from the dashboard](/cli/flash/#flash-from-the-dashboard). The device then opens its own network right after it starts.

## What happens to the device meanwhile

- The device keeps trying its known Wi-Fi. When it comes back, for example after a power cut, the device closes its own network and connects.
- A device that loses its Wi-Fi while running keeps retrying and doesn't open the network. Restart it to change the settings.

## Security

- The network uses WPA2 with a password that is different for each device. The password is derived from the device's token and changes each time you flash the device.
- Showing the password needs the `hardware` scope, because whoever has it can change the device's Wi-Fi while the network is open.
- The page never shows the stored Wi-Fi password. A changed server address doesn't let another server take over the device: it only connects to a server with a certificate from your own CA.

## Next steps

- [Updating firmware](/guides/updating-firmware/)
- [Alerts](/guides/alerts/): get notified when a device goes offline.
