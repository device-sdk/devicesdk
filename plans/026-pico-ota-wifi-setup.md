# Plan 026: Wi-Fi setup from a phone and updates over the network for the Pico

Approved by the owner as improvement 9 of 10. No Pico is connected to the build
machine: everything that can run elsewhere must be tested on the host or in an
emulator, and a mistake must never need more than a flash over USB (BOOTSEL
lives in ROM, so a Pico cannot be bricked).

## Flash map (`firmware/pico/src/flash_map.h`)

| Offset | Size | Content |
|---|---|---|
| `0x00000` | 32 KB | Bootloader (starts with boot2 on the RP2040, with an IMAGE_DEF on the RP2350) |
| `0x08000` | 8 KB | Boot state: two sectors, written in turns |
| `0x0A000` | `SLOT_SIZE` | Slot A: the application, linked for this address |
| `0x0A000 + SLOT_SIZE` | `SLOT_SIZE` | Slot B: the same application, linked for this address |
| end - 19 sectors | 16 KB | Settings: Wi-Fi, server, token, CAs and OTA keys (two copies) |
| end - 15 sectors | 48 KB | Offline readings (exists) |
| end - 3, end - 2 | 4 KB each | Offline and local rule configuration (exist) |
| end - 1 | 4 KB | Not used (RP2350 tools can write there) |

`SLOT_SIZE` is what is left, divided by two, rounded down to 4 KB: 964 KB on the
Pico W (2 MB) and 1988 KB on the Pico 2 W (4 MB). The application has 700 KB.

An application is linked twice instead of moved: the RP2040 cannot map its flash
to another address, and copying an image at boot is unsafe when the power fails.

## Boot state (`firmware/pico/src/boot_state.h`)

A record has `magic, seq, slot, build, nonce[40], crc`. Three marks follow, each
in its own flash page so that they are written once without an erase: `tried`,
`confirmed`, `rejected` (reserved). The newest valid record decides:

- no record: slot A (the UF2 clears both sectors, so a USB flash starts clean);
- `confirmed`: its slot;
- not `tried`: the bootloader writes `tried`, starts the watchdog and boots its slot;
- `tried` and not `confirmed`: the other slot. The new image crashed, hung, or
  was never confirmed by the server.

The application confirms only when the server sends `ota_commit`, and restarts
by itself after 10 minutes without it. This is the behaviour of the ESP32.

## Files of a release

- `devicesdk-<type>-client.uf2`: bootloader, empty boot state and slot A.
- `<type>-app.bin` (`pico-w`, `pico2-w`): a 64-byte header, slot A image, slot B
  image. One file, one signature; the board hashes all of it and writes only the
  image of its free slot. Header, little endian: `"DSDKPICO"`, `u32` format 1,
  `u32` length A, `u32` length B, `u32` slot B offset, `char[32]` version
  `MAJOR.MINOR.PATCH+SSSSSSSSSS` (10 digits of `firmware/BUILD_SEQ`), 8 bytes 0.

## Settings

On the first start after a USB flash the application copies the values that the
server wrote into the image to the settings sectors, like the ESP32 does with
NVS. An update has no such values (`DEVICESDK_UNPATCHED_IMG` is still in the
image) and uses the stored ones.
