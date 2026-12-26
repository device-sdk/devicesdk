---
title: devicesdk flash
description: "Write the DeviceSDK firmware to a Pico W, Pico 2 W, ESP32, ESP32-C3 or ESP32-C61 over USB with devicesdk flash or the dashboard: BOOTSEL, esptool, serial ports, problems"
sidebar:
  order: 999
---

`devicesdk flash` writes the DeviceSDK firmware to a board over USB, with your Wi-Fi settings, the server address and the credentials of that device. You do it once per board. After that, scripts arrive over the network with [`devicesdk deploy`](/cli/deploy/).

## Usage

```bash
devicesdk flash sensor-1
devicesdk status --device sensor-1
```

`sensor-1` is a device id in [`devicesdk.ts`](/cli/init/#the-devicesdkts-file). The board type and the Wi-Fi settings come from there. If the project or the device doesn't exist on the server, the command creates it.

What you need for each board:

| Board | `deviceType` | How it is written | Computer |
|---|---|---|---|
| Raspberry Pi Pico W | `pico-w` | [Copied to a USB drive](#pico-flashing-process) | Linux, macOS, Windows |
| Raspberry Pi Pico 2 W | `pico2-w` | [Copied to a USB drive](#pico-flashing-process) | Linux, macOS, Windows |
| ESP32 | `esp32` | [Serial port, with esptool](#esp32-flashing-process) | Linux, macOS |
| ESP32-C3 | `esp32c3` | [Serial port, with esptool](#esp32-flashing-process) | Linux, macOS |
| ESP32-C61 | `esp32c61` | [Serial port, with esptool](#esp32-flashing-process) | Linux, macOS |

On Windows, flash an ESP32 [from the dashboard](#flash-from-the-dashboard).

> Each flash creates a new token for the device. A board that was flashed before as the same device stops connecting.

## Flags

| Flag | Description | Default |
|---|---|---|
| `-p, --port <port>` | Serial port of the ESP32, for example `/dev/ttyUSB0` | the port that appears |
| `-t, --timeout <ms>` | How long to wait for the board | `60000` for ESP32, `120000` for Pico |
| `-b, --baud <rate>` | Serial speed for ESP32 | `460800` |
| `--before <method>` | `default_reset`, or `no_reset` when you put the board in boot mode by hand | `default_reset` |
| `--flash-size <mb>` | Flash of the ESP32: `8` can [update over the network](/guides/updating-firmware/), `4` can't | `8` for ESP32-C61, `4` for the others |
| `--host <url>` | Server to download from and to write to the board | the server you are logged in to |
| `-c, --config <path>` | Path of `devicesdk.ts` | [searched](/cli/#which-project-and-device-a-command-uses) |
| `--json` | Print [events and a JSON document](#json-output) | off |

## Choose the server address

The board connects to the address the CLI uses. The board must be able to reach it, so `localhost` doesn't work. Use the network name of the server, because its IP address can change:

```bash
devicesdk flash sensor-1 --host https://devicesdk.local:8080
```

If you log in with that address, you don't need the flag. The board always uses TLS and only trusts the CA of your server.

## Flash from the dashboard

You can flash a board without installing anything:

1. Give the device a script first, on its **Script** page or with `devicesdk deploy`.
2. Open the device in the dashboard and click **Flash Firmware**.
3. Choose the board and enter the Wi-Fi name and password. For an ESP32 you can leave the name empty and [set it up later from a phone](/guides/wifi-setup/).
4. Check the server address. The device must reach it from its network, so `localhost` doesn't work.
5. **ESP32:** plug the board in, click **Connect and flash** and choose its port. This needs Chrome or Edge on a computer, with the dashboard open over HTTPS or on `localhost`.
6. **Pico:** click **Download firmware**, hold **BOOTSEL** while you plug the board in, and copy the file to the drive that appears.

The dialog tells you when the device is online.

## Pico Flashing Process

1. Run `devicesdk flash <device-id>`.
2. Put the Pico in [BOOTSEL mode](#bootsel-mode).
3. The CLI finds the drive and copies the firmware. The Pico restarts and connects.

### BOOTSEL Mode

To put a Pico in BOOTSEL mode, so that you can flash it:

1. Unplug the Pico from USB.
2. Hold the **BOOTSEL** button.
3. Plug the USB cable in while you hold the button.
4. Release the button.

A USB drive appears, named `RPI-RP2` (Pico W) or `RP2350` (Pico 2 W).

## ESP32 Flashing Process

1. Install esptool, which writes to the board:

   ```bash
   pip install esptool
   ```

   If your system doesn't let you install with `pip`, use `pipx install esptool`.

2. Leave the board unplugged and run `devicesdk flash <device-id>`.
3. Plug the board in when the CLI waits for the port. The CLI only picks a port that appears after it starts. If the board is already plugged in, plug it in again or name the port:

   ```bash
   devicesdk flash sensor-1 --port /dev/ttyUSB0
   ```

4. The CLI writes the firmware. The board restarts and connects.

On Linux the port is `/dev/ttyUSB*` or `/dev/ttyACM*`. On macOS it is `/dev/cu.usb*`, `/dev/cu.SLAB_USBtoUART*` or `/dev/cu.wchusbserial*`.

### Serial port permissions (Linux)

If you get "Serial port not accessible (permission denied)", add your user to the group that owns the port:

```bash
# Debian, Ubuntu and Fedora
sudo usermod -a -G dialout $USER

# Arch Linux
sudo usermod -a -G uucp $USER
```

Log out and in again, and check with `groups`.

### Boot Mode (Manual Reset)

Most ESP32 boards enter boot mode by themselves. If you see "No serial data received", do it by hand:

1. Hold the **BOOT** button.
2. Press and release the **RESET** button.
3. Release **BOOT**.
4. Flash without the automatic reset:

   ```bash
   devicesdk flash sensor-1 --port /dev/ttyUSB0 --before no_reset
   ```

## Check that the board connected

The LED of the board blinks once when it starts, twice when it joins the Wi-Fi, and three times when it connects to the server. You can also ask the server:

```bash
devicesdk status --device sensor-1
```

If the device stays offline:

- The network must be 2.4 GHz.
- The Wi-Fi name and password in `devicesdk.ts` must be right. For a Pico, correct them and flash again. For an ESP32, you can also [change them from a phone](/guides/wifi-setup/).
- The board must reach the server address from its network.

## Flash again

Flash a board again to change its Wi-Fi or server address, or to install newer firmware on a Pico or an ESP32 with 4 MB. An ESP32 with 8 MB can [update over the network](/guides/updating-firmware/).

The Wi-Fi password and the token are in the flash of the board, not encrypted. Someone who has the board can read them. The CLI also leaves the firmware it downloaded in `.devicesdk/firmware/`, with the same data: don't commit that directory.

## Problems

| Problem | What to do |
|---|---|
| "esptool.py is not installed" | Install [esptool](#esp32-flashing-process) and check that it is in your PATH |
| "already connected" or no serial port detected | Plug the board in again, or use `--port`. Try another cable: some only carry power |
| "permission denied" | See [serial port permissions](#serial-port-permissions-linux) |
| "No serial data received" | Use [boot mode](#boot-mode-manual-reset). If the board has two USB ports, try the other one |
| The write stops halfway | Use `--baud 115200`, another cable, or a port without a USB hub |
| The Pico is not found | Check that the `RPI-RP2` or `RP2350` drive is there. Use `--timeout 300000` for more time |
| "still a scaffold placeholder" | Enter your Wi-Fi name and password in `devicesdk.ts` |

## JSON output

`devicesdk flash --json` prints the events `project_created` and `device_created` when they apply, then `firmware_download` and `flashing`, and a final document:

```json
{ "ok": true, "command": "flash", "data": { "deviceId": "sensor-1", "deviceType": "esp32", "port": "/dev/ttyUSB0", "ledSequence": "..." } }
```

A Pico has `mountpoint` in place of `port`. Between the events there are also lines of plain text: skip the lines that are not JSON. A flash that fails exits with code `6`.

## Related

- [Hardware](/hardware/) - pins and notes of each board
- [Your First Device](/first-device/) - the whole path from the box to a running script
