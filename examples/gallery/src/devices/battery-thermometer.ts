import { DeviceEntrypoint } from "@devicesdk/core";

const DHT_PIN = 2;

const SLEEP_MINUTES = 15;

export class BatteryThermometer extends DeviceEntrypoint {
  // The board starts again after each sleep, so everything happens here.
  async onDeviceConnect() {
    try {
      const reading = await this.env.DEVICE.dhtRead(DHT_PIN, "dht22"); // or "dht11"
      if (reading.type === "dht_read_result") {
        await this.env.DEVICE.emitState("temperature", reading.payload.celsius);
        await this.env.DEVICE.emitState("humidity", reading.payload.humidity_pct);
      }
    } catch (error) {
      // Sleep also when the sensor fails, to save the battery.
      console.error(`Sensor: ${error}`);
    }
    await this.env.DEVICE.deepSleep(SLEEP_MINUTES * 60);
  }
}
