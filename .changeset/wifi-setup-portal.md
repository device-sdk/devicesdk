---
"@devicesdk/firmware-esp32": minor
"@devicesdk/server": minor
"@devicesdk/dashboard": minor
"@devicesdk/cli": minor
"@devicesdk/docs": patch
---

Change an ESP32's Wi-Fi from a phone. A device that can't join its network opens its own WPA2 network with a setup page for the Wi-Fi and server address. The dashboard's **Change Wi-Fi** button and `devicesdk wifi <device>` show its name and password. Leave the Wi-Fi name empty when flashing from the dashboard to set it up later.

ESP32 boards can now join open Wi-Fi networks, and `devicesdk flash --host https://...` no longer writes the `https://` into the device, which kept it from connecting.
