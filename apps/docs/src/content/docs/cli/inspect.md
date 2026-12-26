---
title: devicesdk inspect
description: "Send hardware commands (GPIO, ADC, PWM, I2C, SPI, UART, servo, counter, WS2812) to a connected board from the terminal with devicesdk inspect"
sidebar:
  order: 999
---

`devicesdk inspect` opens a prompt where you type hardware commands and a connected board runs them. Use it to check wiring and sensors before you write a script.

## Usage

```bash
devicesdk inspect sensor-1
```

```
Connecting to device "sensor-1" in project "greenhouse"...
Type "help" for available commands, "exit" to quit.

devicesdk:sensor-1> gpio write 4 high
OK
devicesdk:sensor-1> i2c configure 0 8 9
OK
devicesdk:sensor-1> i2c scan
Found 1 device(s) on bus 0: 0x48
devicesdk:sensor-1> exit
Goodbye.
```

The board must be online. The commands go directly to the board: they don't run your script, but they can change pins the script uses.

## Flags

| Flag | Description |
|---|---|
| `--project <id>` | Project, instead of the one in `devicesdk.ts`. There is no `-p` |
| `-c, --config <path>` | Path of `devicesdk.ts` |
| `--command <command>` | Run this command and exit. Repeat it for more commands. Needs `--json` |
| `--json` | Don't open a prompt: run the commands of `--command`, or of stdin |

## Available Commands

Pins are GPIO numbers. Bytes are written as `0x1A`.

| Command | What it does |
|---|---|
| `gpio read <pin>` | Read a digital pin |
| `gpio write <pin> high\|low` | Set a digital output |
| `button <pin> [up\|down\|none]` | Report the clicks and long presses of a button |
| `monitor <pin> [up\|down\|none]` | Report the changes of an input to the script and the logs, with this pull resistor |
| `adc read <pin>` | Read an analog pin |
| `temperature` or `temp` | Read the temperature sensor of the chip |
| `pwm <pin> <frequency> <duty_cycle>` | Set PWM. The frequency is in Hz, the duty cycle goes from 0 to 1 |
| `servo <pin> <angle>` | Move a servo, from 0 to 180 degrees |
| `counter start <pin> [rising\|falling\|both] [debounce_us]` | Count pulses. Counts falling edges by default |
| `counter encoder <pin> <pin_b>` | Count the steps of an encoder |
| `counter read <pin> [reset]` | Read a counter. `reset` starts it again from zero |
| `i2c configure <bus> <sda> <scl> [freq]` | Set the pins of an I2C bus. Do this before the other I2C commands |
| `i2c scan [bus]` | List the addresses that answer. Bus 0 by default |
| `i2c read <bus> <addr> <bytes> [register]` | Read bytes |
| `i2c write <bus> <addr> <data...>` | Write bytes |
| `spi configure <bus> <clk> <mosi> <miso> <cs> <freq> [mode]` | Set the pins of an SPI bus. Mode 0 by default |
| `spi transfer <bus> <data...>` | Write and read at the same time |
| `spi write <bus> <data...>` | Write bytes |
| `spi read <bus> <bytes>` | Read bytes |
| `uart configure <port> <tx> <rx> <baud> [data_bits] [stop_bits] [parity]` | Set up a serial port |
| `uart write <port> <data...>` | Write bytes |
| `uart read <port> <bytes> [timeout_ms]` | Read bytes |
| `ws2812 configure <pin> <num_leds>` | Set up a strip of addressable LEDs |
| `ws2812 fill <r> <g> <b> <num_leds>` | Set all the LEDs to one color, from 0 to 255 |
| `watchdog configure <timeout_ms> [disable]` | Turn the watchdog on or off |
| `watchdog feed` | Feed the watchdog |
| `failsafe <seconds> <pin>=high\|low ...` | Set these outputs when the board is without the server for this long |
| `failsafe off` | Turn the fail-safe off |
| `sleep <seconds>` | Deep sleep, up to 604800 seconds (7 days). ESP32 boards only |
| `reboot` | Restart the board. The prompt asks for confirmation |
| `help` | List the commands |
| `exit`, `quit` or Ctrl-C | Leave |

Not every board supports every command. An unsupported one fails with [`command_not_supported`](/errors/command_not_supported/). The [device API](/concepts/device-api/) explains each command and its limits.

## Run commands from a script or an agent

With `--json`, give the commands as flags:

```bash
devicesdk inspect sensor-1 --json --command "temperature" --command "gpio read 5"
```

Or send them to stdin, one per line. A line is the command, or an object like `{"command": "temperature"}`:

```bash
echo "gpio read 5" | devicesdk inspect sensor-1 --json
```

The output has one event per command and then the [envelope](/cli/#machine-readable-output):

```json
{ "event": "result", "input": "temperature", "commandType": "get_temperature", "response": { "type": "temperature_result", "payload": { "celsius": 31.2 } } }
{ "ok": true, "command": "inspect", "data": { "deviceId": "sensor-1", "projectId": "greenhouse", "commands": 1, "failed": 0, "outcomes": [] } }
```

`outcomes` repeats the result of every command. When one fails, the others still run, `error.code` is `inspect_command_failed` and the exit code is `1`.

> With `--json` there is no confirmation: `reboot` and `sleep` run at once.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | You left the prompt, or all the commands worked |
| `1` | A command or a request failed |
| `2` | `--json` without any command |
| `3` | Not logged in |
| `4` | `devicesdk.ts` is missing or not valid, and there is no `--project` |
