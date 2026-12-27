---
name: devicesdk-firmware
description: DeviceSDK firmware runs on Raspberry Pi Pico W/Pico 2W and ESP32 family boards (ESP32, ESP32-C3, ESP32-C61, ESP32-S3). Devices pin the server's CA and connect over wss://, receive hardware commands, and stream status, log and state events. Flashing is the initial USB provisioning; signed OTA works on every board from firmware 1.1.0.
---

## Connecting to the server

- Production DeviceSDK servers serve HTTPS/WSS with a self-signed DeviceSDK CA (`DATA_DIR/tls/`). Firmware pins that CA from the signed trust store (never the leaf), verifies the server hostname/SNI and ignores certificate dates (the device has no RTC/SNTP; revocation is by leaf/CA rotation, not CRL/OCSP).
- There is **no automatic `wss` -> `ws` fallback**. Plaintext `ws://` requires an explicit development build (`CONFIG_DEVICESDK_ALLOW_PLAINTEXT` on ESP32, `PICO_ALLOW_PLAINTEXT` on Pico) and `DEVICESDK_ALLOW_PLAINTEXT=1` on the server.
- Firmware flashed before the pinned-CA release cannot connect and must be re-flashed once over USB. A legacy Pico UF2 without the two CA slots is refused with `uf2_ca_slots`, and an ESP32 image without the config marker is refused with `firmware_predates_config_marker`.

## Supported hardware

- **Raspberry Pi Pico W** - RP2040, 264 KB RAM, 2 MB flash, CYW43439 WiFi. HAL for GPIO, PWM, ADC, I2C, SPI, UART, PIO WS2812. Virtual pin `99` is the onboard LED. OTA from firmware 1.1.0.
- **Raspberry Pi Pico 2W** - RP2350, same footprint and firmware path (UF2 appears as `RP2350`). OTA from firmware 1.1.0.
- **ESP32 family** - ESP-IDF 5.5.x. Targets: `esp32` (Xtensa, bootloader `0x1000`, 4 MB), `esp32c3` (RISC-V, bootloader `0x0`, 4 MB), `esp32s3` (Xtensa, bootloader `0x0`, 4 MB, not yet tested on a real board) and `esp32c61` (RISC-V, bootloader `0x0`, 8 MB). All have an A/B layout with OTA from firmware 1.1.0.
- ESP32-C61 uses the SPI backend for WS2812; ESP32-C3 and ESP32-S3 use RMT. Onboard WS2812 is GPIO 8 on the C3 and C61, GPIO 48 on the S3; scripts use pin 99.

## Flashing, config and trust

Use the CLI (`devicesdk flash <device> [--flash-size 4|8]`): it downloads the
matching prebuilt `<target>-<size>-client.bin` (or Pico UF2), validates its
sidecar, patches the device token, WiFi SSID/password, server host and
project/device IDs, and fills the trust block/CA slots. Each chip has
one published size (8 MB for the C61, 4 MB for the others), which is the default.
Raw `esptool`/`idf.py write_flash` bypasses the sidecar guards and config/trust
patching; firmware contributors should follow `firmware/esp32/README.md` and its
guarded `scripts/flash.sh` (`flash-merged` erases NVS; `flash-app` preserves it).

- **ESP32 config** lives in NVS: a patched USB image seeds/refreshes it when any
  of the six fields change; an unpatched OTA image loads NVS and never overwrites
  it. NVS is unencrypted - Wi-Fi credentials and the device token are readable
  with physical access (there is no flash encryption/secure boot).
- **Token rotation:** rotating or re-downloading firmware replaces the device
  token; the old one stops connecting immediately, so download and flash the new
  image to restore the device.
- **Pico UF2s** carry two 2 KiB inert CA slots patched by the server download.

## Firmware OTA

Signed OTA uses ECDSA P-256 manifests: `devicesdk ota sign` (admin) signs a
cached `<target>-app.bin` after GitHub attestation and SHA-256 checks;
without a device, `ota status` and `ota update` cover the whole project;
`devicesdk ota update` is a dry run unless `--yes` (hardware + confirm; explicit
`--build` needs admin) and `devicesdk ota status` shows the latest attempt. The
MCP tool `devicesdk_device_ota` follows the `dry_run` → `plan_token` →
`confirm` flow: `dry_run: true` returns the plan and a single-use `plan_token`;
`confirm: true` with that token sends the signed offer.
The device closes its WebSocket, downloads the image over HTTPS with its pinned
CA, device token and `X-OTA-Nonce`, verifies signature/SHA-256/image build and
anti-downgrade rules, writes the inactive slot and reboots. It boots in
`PENDING_VERIFY`; the server's `ota_commit` on reconnect marks it valid and
raises the build floor. Without a commit within ~10 minutes of boot it rolls
back to the previous slot (even without IP/connection); a panic is rolled back
by the bootloader. OTA never downgrades - sign a higher build to roll forward.
Script rollback (`devicesdk rollback`) only activates an older deployed script
version; it does not change firmware.

## Hardware commands through an agent

After flashing, physical commands go through `devicesdk_send_command` (scope
`hardware`) or `devicesdk inspect`. Disruptive commands (and `devicesdk_device_ota`)
require `dry_run: true` first, showing the returned plan to the user, then
`confirm: true` with the `plan_token` from that plan. The token is single-use,
expires in 5 minutes and is bound to the exact arguments and state; if the
server reports `plan_mismatch`, `plan_state_changed`, `plan_token_expired` or
`plan_token_used`, nothing executed - plan again and re-approve. Never assume a
command worked without checking the response. Capabilities are announced per
firmware/board: a missing command returns `command_not_supported`.

## Credentials

Real credentials are patched into the downloaded image at flash time and must
never be committed or logged. OTA app images are never credential-patched.

## See also

- Hardware compatibility: <https://docs.devicesdk.com/hardware/>
- Flashing and recovery: <https://docs.devicesdk.com/cli/flash/>
- OTA signing and trust: <https://docs.devicesdk.com/guides/ota-signing/>
- Self-hosting TLS: <https://docs.devicesdk.com/guides/self-hosting/#tls-with-a-pinned-ca>
