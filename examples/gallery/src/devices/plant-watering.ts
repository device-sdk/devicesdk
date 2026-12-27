import { DeviceEntrypoint } from "@devicesdk/core";

const SOIL_PIN = 26;
const PUMP_PIN = 2;

// Read these two values in the log: the sensor in dry air and in wet soil.
const DRY = 3000;
const WET = 1300;
const WATER_BELOW = 30; // %
const PUMP_SECONDS = 3;

export class PlantWatering extends DeviceEntrypoint {
  crons = { check: "0 * * * *" }; // every hour

  async onDeviceConnect() {
    // If the connection fails while the pump runs, the board stops it.
    await this.env.DEVICE.configureFailsafe(10_000, { [PUMP_PIN]: "low" });
    await this.env.DEVICE.setGpioState(PUMP_PIN, "low");
    await this.measure();
  }

  async onCron() {
    const moisture = await this.measure();
    // A little water, then wait an hour while the soil takes it.
    if (moisture !== undefined && moisture < WATER_BELOW) await this.water();
  }

  async water() {
    console.log(`Watering for ${PUMP_SECONDS} seconds`);
    try {
      await this.env.DEVICE.setGpioState(PUMP_PIN, "high");
      await new Promise((done) => setTimeout(done, PUMP_SECONDS * 1000));
    } finally {
      await this.env.DEVICE.setGpioState(PUMP_PIN, "low");
    }
  }

  private async measure() {
    const soil = await this.env.DEVICE.getPinState(SOIL_PIN, "analog");
    if (soil.type !== "pin_state_update") return undefined;
    const raw = Number(soil.payload.value);
    const percent = Math.round(((DRY - raw) / (DRY - WET)) * 100);
    const moisture = Math.min(100, Math.max(0, percent));
    console.log(`Soil: ${moisture} % (raw value ${raw})`);
    await this.env.DEVICE.emitState("moisture", moisture);
    return moisture;
  }
}
