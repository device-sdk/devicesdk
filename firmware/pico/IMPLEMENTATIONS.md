# Pico firmware: how it works

Raspberry Pi Pico W (RP2040) and Pico 2 W (RP2350), pico-sdk, lwIP without an operating
system, mbedTLS. For the build and the tests, read [`README.md`](README.md).

## Files

| File | What it does |
|---|---|
| `main.cpp` | Start, main loop of core 0, connection attempts, handshake. |
| `lib/lwip_ws/ws_client.*` | The TLS connection: WebSocket, MQTT, or the bytes of a download. |
| `lib/lwip_ws/{ws_frame,ws_frame_ring,mqtt_packet}.*` | Frames and packets, without lwIP. |
| `src/websocket_handler.*` | Parses `{type, payload}` and queues the command for core 1. |
| `src/multicore/core1_worker.*` | Runs the commands, one at a time. |
| `src/multicore/{input_watch,rule_engine,offline_store,uart_listen}.*` | Inputs, local rules, offline readings, UART ports. |
| `src/multicore/saved_config.*` | Flash sectors for the rules and the offline readings, with their owner. |
| `src/worker_replies.*`, `src/device_capabilities.*` | The JSON of results and of the handshake. |
| `src/hal*.cpp`, `src/commands/` | The pins and the buses. |
| `src/wifi_link.*` | Joins the Wi-Fi without waiting, and opens the setup network. |
| `src/portal/` | The setup network: DHCP, DNS, web page. |
| `src/settings.*`, `src/settings_flash.*`, `src/image_settings.*` | Wi-Fi, server, token, CAs and update keys. |
| `src/ota_client.*`, `src/ota_file.*` | Updates over the network. |
| `src/boot_state.*`, `src/flash_map.h`, `bootloader/` | The two slots, see below. |
| `src/flash_io.*` | Every write in the flash goes through here: it stops the other core. |
| `../common/` | C code shared with the ESP32: setup page and form, SHA-256, update signature and rules, first settings of an image. |

Headers that say "firmware/esp32/main has the same file" are copies: change both.

## Cores

- **Core 0**: Wi-Fi, TLS, JSON, flash settings. lwIP callbacks run in an interrupt of this
  core, so they only copy bytes and set flags; `poll()` does the rest.
- **Core 1**: the commands, inputs, rules and readings. It has its own stack of 4 KB, because
  TLS needs 8 KB on core 0.

Queues connect them (`command_queue.h`, `response_queue.h`). Core 1 starts before the
settings load: a write in the flash needs both cores.

## Start

1. Watchdog on, from the first line. Everything below must feed it or finish in 8 s.
2. Wi-Fi chip, queues, core 1.
3. Settings. A new image from the server has them inside; they are copied to their own
   sectors, so an update keeps them. What the user typed on the setup page stays until the
   next image with other settings (`../common/config_seed.h`).
4. Local rules and inputs, which work without a network.
5. Main loop: Wi-Fi, connection, commands, updates.

LED: one blink at the start, two with Wi-Fi, three with the server.

## Wi-Fi

`wifi_link` joins the network and tries again when the link is lost. It opens the setup
network one minute after the start (at once when no Wi-Fi is known), or five minutes after a
running board loses the Wi-Fi. While that network is open the board does
not look for the known Wi-Fi, because each attempt would move the radio to another channel and
the phone would lose it. So the setup network closes after five minutes without a
phone, for one minute, to try the known Wi-Fi. It never opens while an update waits for its
confirmation.

The state of the link comes from `cyw43_tcpip_link_status()`. `cyw43_wifi_link_status()` never
returns `CYW43_LINK_UP`.

## Connection

- Always TLS, with the CAs of the settings. Only a build with `PICO_ALLOW_PLAINTEXT` uses
  plain text, and only for a host with a port.
- The first message is the handshake (`device_capabilities.cpp`). It announces `ota`, the
  build, the flash size and the ids of the update keys.
- Attempts wait longer each time (`backoff.h`), up to 30 s, and much longer when the server
  refuses the token.
- With MQTT, `ws_client` wraps the same JSON messages in PUBLISH packets.

## Updates

1. `ota_begin` has a signed manifest. `ota_policy` checks the signature, the board, the build
   and the keys.
2. The board closes the connection (there is memory for one TLS connection) and downloads
   `<type>-app.bin`. It has a header, the image for slot A and the one for slot B. The board
   writes only the image of its free slot, but hashes the whole file.
3. When the hash is right, it writes the boot state and restarts.
4. The new firmware connects and the server sends `ota_commit`. Without it, the board restarts
   after 10 minutes and the bootloader starts the old firmware.

## Bootloader and slots

### Flash map (`src/flash_map.h`)

| Offset | Size | Content |
|---|---|---|
| `0x00000` | 32 KB | Bootloader (about 8 KB used) |
| `0x08000` | 8 KB | Boot state: two sectors, written in turns |
| `0x0A000` | 964 KB / 1988 KB | Slot A (Pico W / Pico 2 W) |
| `0xFB000` / `0x1FB000` | 964 KB / 1988 KB | Slot B |
| end - 19 sectors | 16 KB | Settings |
| end - 15 sectors | 56 KB | Offline readings and configuration |
| end - 1 sector | 4 KB | Not used |

`flash_map.h` is the only place with these numbers. CMake reads it for the linker, which
stops when an image does not fit, and `firmware/scripts/pico_app_image.py` compares them
with its own table.

### Start (`bootloader/main.cpp`)

1. Read the boot state and choose a slot. An update that was never tried gets the mark
   `tried` first.
2. Look at the vector table. If it is not good, use the other slot. If that one is not good
   either, go to BOOTSEL.
3. For a trial, start the watchdog (8.4 s).
4. Jump. The bootloader does not touch clocks, resets, spinlocks or USB, so the start of the
   SDK finds the chip as after the boot ROM.

### Boot state (`src/boot_state.h`)

The newest valid record names the slot of the last update. Three marks follow, each in its
own page: `tried`, `confirmed`, `rejected` (reserved).

| Newest record | Slot that starts |
|---|---|
| none | A |
| confirmed | its slot |
| not tried | its slot, one time, with the watchdog |
| tried, not confirmed | the other slot |

`confirmed` counts only when its whole page is written; the others count when any byte is.
`test/unit/test_boot_state.cpp` cuts the power in every operation of an update.

If the good slot is damaged, the bootloader starts the other one, even when that one was never
confirmed: a board that starts is better than a board in BOOTSEL.

## Tests

| Directory | What runs |
|---|---|
| `test/unit` | The logic that needs no hardware. |
| `test/emulator` | Boot ROM, bootloader, slots and the start of the real firmware, on emulated chips. |
| `test/host` | The whole application on Linux, with lwIP, mbedTLS and a real server: connection, update, return to the old firmware, Wi-Fi setup. |

`rp2040js` and `rp2350js` do not have everything, so `board.mjs` and `flash.mjs` add: erase and
program commands of the flash chip, the watchdog reset of the whole chip (with its reason and
scratch registers), a breakpoint that stops the core, and time that jumps while all cores wait.
They cannot show real timing, a real power cut, or anything after the start of the Wi-Fi chip.

In `test/host`, `board.cpp` takes the place of the SDK: the flash is a file, the Wi-Fi is a tap
interface, core 1 and the pins do nothing.
