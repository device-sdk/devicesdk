import { DeviceEntrypoint } from "@devicesdk/core";
import { BME280 } from "@devicesdk/core/i2c";

const SDA_PIN = 4;
const SCL_PIN = 5;

export class RoomClimate extends DeviceEntrypoint {
  crons = { measure: "* * * * *" }; // every minute
  // Some modules use the address "0x77".
  private sensor = new BME280(this.env.DEVICE, { address: "0x76" });

  async onDeviceConnect() {
    await this.env.DEVICE.sendCommand({
      type: "i2c_configure",
      payload: { bus: 0, sda_pin: SDA_PIN, scl_pin: SCL_PIN, frequency: 100_000 },
    });
  }

  async onCron() {
    const { temperatureC, humidityPct, pressureHpa } = await this.sensor.read();
    await this.env.DEVICE.emitState("temperature", temperatureC);
    await this.env.DEVICE.emitState("pressure", pressureHpa);
    // A BMP280 looks the same, but does not measure humidity.
    if (humidityPct !== undefined) {
      await this.env.DEVICE.emitState("humidity", humidityPct);
    }
  }
}
