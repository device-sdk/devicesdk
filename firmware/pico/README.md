# DeviceSDK Pico firmware

C/C++ firmware (`devicesdk-client`) for the Raspberry Pi **Pico W** and **Pico 2 W**. It
connects the board to Wi-Fi and opens a persistent WebSocket to the **DeviceSDK server you
run yourself** (on your LAN), so your TypeScript device script can drive the hardware
(GPIO, I2C, SPI, UART, onboard LED) and receive events back in real time.

The connection always uses TLS, with the CA of your server inside the image.

## You normally don't build this

End users do **not** compile this firmware. Run:

```bash
devicesdk flash <device>
```

The CLI downloads a prebuilt firmware image and the server patches **your** configuration
- Wi-Fi SSID/password, API token, server host, and project/device IDs - into the binary
before it's written to the board. Prebuilt binaries are published to versioned GitHub
Releases (tagged `firmware-pico@vX.Y.Z`) only when the changeset "Version packages"
PR bumps the firmware version. The server downloads the release that belongs to its version.

The rest of this document is for **firmware contributors** building from source.

## Building from source (contributors)

### Prerequisites

1. **[Raspberry Pi Pico SDK](https://github.com/raspberrypi/pico-sdk)** installed and configured.
2. **CMake** and **Ninja**.
3. The ARM toolchain and `picotool` (the Pico VS Code extension installs these under `~/.pico-sdk`).

### Board selection

The target board defaults to `pico2_w`. Override it with the `DEVICESDK_BOARD` environment
variable before configuring:

```bash
export DEVICESDK_BOARD="pico_w"   # or "pico2_w"
```

> The Wi-Fi/token/host/project/device values in `CMakeLists.txt` are **placeholders**.
> They are patched per device at `devicesdk flash` time - do not put real credentials here.

### Build

```bash
rm -rf build                      # clean build (recommended after config changes)
cmake -S . -B build -G "Ninja"
ninja -C build
```

This produces:

- `build/devicesdk-client.uf2`: for USB. It has the bootloader, an empty boot state and
  the application for slot A.
- `build/devicesdk-app.bin`: for an update over the network. It has the application for
  slot A and for slot B; the board writes only the one of its free slot.

`make build-all` builds both boards into `dist/` with the names of a release, sidecar JSON
files and `SHA256SUMS`. CI uses the same script (`scripts/build-boards.sh`).

Validate these files (without publishing) with `python3 firmware/scripts/validate-artifacts.py`
from the repository root; see
[`firmware/docs/validate-artifacts.md`](../docs/validate-artifacts.md).

### Bootloader and slots

A small bootloader starts the application of one of two slots. A new image gets one trial
start: when it crashes, hangs or is never confirmed, the board goes back to the other slot.
See [`IMPLEMENTATIONS.md`](IMPLEMENTATIONS.md) for the flash map and for how an update works.

### Tests

```bash
pnpm test            # host tests, also every power cut during an update
make test-emulator   # builds both boards, needs Node
```

The emulator tests run the real boot ROM, the real bootloader and small test applications on
an emulated RP2040 and RP2350. They also start the real firmware in both slots, up to the
Wi-Fi chip, which the emulators do not have.

`test/host` runs the whole application on Linux against a real server, with an update and the
Wi-Fi setup. After `make build-all`, with Bun, busybox and the packages of the repository:

```bash
make test-host
```

### Flash

For a from-source build, put the Pico into **BOOTSEL** mode (hold BOOTSEL while plugging
in - it mounts as `RPI-RP2`) and either drag `devicesdk-client.uf2` onto the drive, or use
`picotool`:

```bash
picotool load build/devicesdk-client.uf2 -fx
```

Do not load an `.elf` file: it has only one of the parts.

## Device status & remote control

### LED status codes

One blink: started. Two: Wi-Fi. Three: connected to the server. After that the LED belongs to
your script.

### Remote LED control

Once connected, the onboard LED (virtual **pin 99**) responds to `set_gpio_state` commands
over the WebSocket:

```json
{ "type": "set_gpio_state", "payload": { "pin": 99, "state": "high" } }
```

Send `"state": "low"` to turn it off. From a device script you'd use the higher-level
`this.env.DEVICE` API rather than raw frames; this is the underlying firmware protocol.
