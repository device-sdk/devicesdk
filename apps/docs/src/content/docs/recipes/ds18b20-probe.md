---
title: How do I read DS18B20 probes and a DHT sensor?
description: Read several DS18B20 probes on one pin with onewireSearch and onewireReadTemperature, and a DHT11 or DHT22 with dhtRead, every minute.
sidebar:
  order: 15
---

A DS18B20 is a temperature sensor, often sold as a waterproof steel probe. Several of them share one pin (the 1-Wire bus), each with its own code. A DHT11 or DHT22 is a cheap sensor for temperature and humidity.

This recipe reads both every minute. If you have only one of them, delete the other part.

## Wiring

For a Pico W:

| Sensor | Pico W |
|---|---|
| DS18B20 VDD (red) | 3V3 (pin 36) |
| DS18B20 GND (black) | GND |
| DS18B20 DATA (yellow) | GP4 (pin 6) |
| DHT VCC | 3V3 (pin 36) |
| DHT GND | GND |
| DHT DATA | GP15 (pin 20) |

Put a **4.7 kOhm resistor between DATA and 3V3** of the DS18B20. Without it no probe is found. More probes use the same three wires and the same resistor.

A DHT needs a 10 kOhm resistor between DATA and 3V3. Most modules with a small board already have it.

## `devicesdk.ts`

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "probe-monitor",
  devices: {
    main: {
      className: "ProbeMonitor",
      main: "./src/devices/main.ts",
      deviceType: "pico-w",
      wifi: { ssid: "YOUR_WIFI_SSID", password: "YOUR_WIFI_PASSWORD" },
    },
  },
});
```

## `src/devices/main.ts`

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

const PROBE_PIN = 4;
const DHT_PIN = 15;

export class ProbeMonitor extends DeviceEntrypoint {
  crons = { sample: "* * * * *" }; // every minute
  private roms: string[] = [];

  async onDeviceConnect() {
    const reply = await this.env.DEVICE.onewireSearch(PROBE_PIN);
    if (reply.type !== "onewire_search_result") return;
    this.roms = reply.payload.roms;
    console.log(`Found ${this.roms.length} probe(s):`, this.roms.join(", "));
  }

  async onCron() {
    // One sensor that fails must not stop the others.
    for (const rom of this.roms) {
      await this.readProbe(rom).catch((error) =>
        console.error(`Probe ${rom}: ${error}`),
      );
    }
    await this.readRoom().catch((error) => console.error(`DHT: ${error}`));
  }

  private async readProbe(rom: string) {
    const reply = await this.env.DEVICE.onewireReadTemperature(PROBE_PIN, rom);
    if (reply.type !== "onewire_temp_result") return;
    const { celsius } = reply.payload;
    console.log(`${rom}: ${celsius.toFixed(2)} °C`);
    await this.env.DEVICE.emitState(`probe_${rom.toLowerCase()}`, celsius);
  }

  private async readRoom() {
    const reply = await this.env.DEVICE.dhtRead(DHT_PIN, "dht22"); // or "dht11"
    if (reply.type !== "dht_read_result") return;
    const { celsius, humidity_pct } = reply.payload;
    console.log(`Room: ${celsius} °C, ${humidity_pct} %`);
    await this.env.DEVICE.emitState("room_temperature", celsius);
    await this.env.DEVICE.emitState("room_humidity", humidity_pct);
  }
}
```

## Deploy

```bash
devicesdk deploy
devicesdk flash main   # only the first time, with the board on USB
devicesdk logs --tail
```

The log shows something like this:

```text
Found 2 probe(s): 28FF641E8D3C4A41, 28FF1A2B3C4D5E6F
28FF641E8D3C4A41: 4.31 °C
28FF1A2B3C4D5E6F: 21.06 °C
Room: 21.4 °C, 48.2 %
```

The values are also on the **State** page of the device.

To know which probe is which, hold one in your hand and see which value rises. After you add a probe, restart the board so that the script searches again.

## Good to know

- Up to 8 probes on one pin. Use GPIO 0 to 28.
- Reading a probe takes about 750 ms, and the board does nothing else meanwhile.
- With one single probe you can leave the code out: `onewireReadTemperature(4)`. With more, all of them answer at once and the reading is wrong.
- A DHT can be read once every 2 seconds. A faster read fails.
- On the ESP32-C61, probes use UART port 1. Do not use that port for something else.

## Problems

- **Found 0 probe(s).** The 4.7 kOhm resistor is missing, or the wires are swapped: colors can be different on yours.
- **The DHT always fails.** Check the model (`"dht11"` is usually blue, `"dht22"` white) and the resistor.

## Next steps

- [Show it in Home Assistant](/recipes/sensor-to-home-assistant/) - declare each value as an entity.
- [Alerts](/guides/alerts/) - a message when the fridge gets too warm.
