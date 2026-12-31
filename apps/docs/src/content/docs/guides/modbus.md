---
title: Modbus over RS485
description: Read energy meters, industrial sensors and relay boards that use Modbus RTU, with ModbusRtu and an RS485 module on a UART port - wiring, registers, examples and errors.
sidebar:
  order: 999
---

Many energy meters, industrial sensors, heat pumps and relay boards use Modbus RTU over two RS485 wires. `ModbusRtu` from `@devicesdk/core/modbus` reads and writes them from your script.

## Wiring

RS485 needs a small module between the board and the bus. Buy one that switches between sending and receiving by itself. It is often sold as "TTL to RS485 with automatic flow control" and has the pins TXD and RXD, without DE and RE. Modules with DE and RE pins, such as the common blue MAX485 board, do not work: the board does not control those pins.

| RS485 module | Connect to |
|---|---|
| VCC | 3V3 |
| GND | GND |
| Data input (DI, or TXD on some modules) | TX pin of the board |
| Data output (RO, or RXD on some modules) | RX pin of the board |
| A and B | A and B of every device on the bus |

If nothing answers, swap TX and RX: manufacturers do not agree on these names. The [UART guide](/guides/using-uart/#ports-and-pins) has the ports and pins of each board.

> An energy meter is connected to mains voltage. An electrician must install it. Connect only its two RS485 wires to the module.

## Read a meter

This script reads an Eastron SDM120 energy meter each minute. The manual of the meter says that it uses 2400 baud, is device 1, and keeps each value as a floating-point number in two input registers:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";
import { ModbusRtu, toFloat32 } from "@devicesdk/core/modbus";

const METER = 1;

export class EnergyMeter extends DeviceEntrypoint {
  crons = { everyMinute: "* * * * *" };
  // Pico: TX GP4, RX GP5
  private modbus = new ModbusRtu(this.env.DEVICE, {
    port: 1,
    txPin: 4,
    rxPin: 5,
    baudRate: 2400,
  });

  async onDeviceConnect() {
    await this.modbus.connect();
  }

  async onCron() {
    await this.publish("voltage", 0x0000);
    await this.publish("power", 0x000c);
    await this.publish("energy", 0x0048);
  }

  private async publish(name: string, address: number) {
    const registers = await this.modbus.readInputRegisters(METER, address, 2);
    await this.env.DEVICE.emitState(name, Number(toFloat32(registers).toFixed(2)));
  }
}
```

The values appear on the **State** page, in [panels](/guides/panels/) and in [alerts](/guides/alerts/#alerts-by-value).

## Options

| Option | Default | Description |
|---|---|---|
| `port`, `txPin`, `rxPin` | Required | The UART port and its pins |
| `baudRate` | `9600` | Speed of the bus |
| `parity` | `"none"` | `"even"` or `"odd"` need firmware 1.1.0 |
| `stopBits` | `1` | `1` or `2` |
| `timeoutMs` | `500` | How long to wait for an answer, up to 4000 |

All the devices on one bus use the same speed and parity, and each has its own number, the unit, from 1 to 247. Use one `ModbusRtu` for the whole bus: it sends one request at a time.

## Read and write

| Method | Function | Returns or takes |
|---|---|---|
| `readHoldingRegisters(unit, address, count)` | 3 | Up to 125 numbers from 0 to 65535 |
| `readInputRegisters(unit, address, count)` | 4 | Up to 125 numbers from 0 to 65535 |
| `readCoils(unit, address, count)` | 1 | Up to 1968 booleans |
| `readDiscreteInputs(unit, address, count)` | 2 | Up to 1968 booleans |
| `writeRegister(unit, address, value)` | 6 | One number |
| `writeRegisters(unit, address, values)` | 16 | Up to 123 numbers |
| `writeCoil(unit, address, value)` | 5 | One boolean, such as a relay |
| `writeCoils(unit, address, values)` | 15 | Up to 1968 booleans |

The manual of the device lists its registers. Two things are often confusing:

- **Addresses start at 0.** In many manuals they start at 1, or have a digit for the type in front: 40001 is the holding register 0, and 30013 is the input register 12.
- **A register has only 16 bits.** The manual says how to read it. A temperature of 21.5 can be `215`, to divide by 10.

For the other formats, there are functions:

| Function | Result |
|---|---|
| `toInt16(register)` | One register that can be negative |
| `toFloat32(registers, index?, order?)` | Two registers as a decimal number |
| `toUint32(registers, index?, order?)`, `toInt32(...)` | Two registers as a whole number |

If the result makes no sense, the device sends the low half first: use `"low-first"` as `order`.

## Errors

A method throws an error when it fails, and the error appears in the [logs](/cli/logs/). A device that refuses a request throws `ModbusException`, with the reason in `code`.

| Error | What to check |
|---|---|
| `did not answer` | Swap A and B, then TX and RX. Check the unit and the baud rate |
| `bytes arrived`, `checksum (CRC) is wrong` | Baud rate, parity and stop bits. On a long cable, a 120 ohm resistor between A and B at both ends |
| `does not have this address` | The address starts at 0. Some devices also refuse to read more registers than they have |
| `does not have this function` | Try `readInputRegisters` in place of `readHoldingRegisters`, or the opposite |

`devicesdk test` can check your script without the hardware. Give the answer of the device, with its CRC, as the response to `uart_read`: see [Testing](/guides/testing/).

## Related

- [Using UART](/guides/using-uart/) - ports, pins and other serial modules
- [Energy meter](/automations/energy-meter/) - a ready-made automation for meters with a pulse output
