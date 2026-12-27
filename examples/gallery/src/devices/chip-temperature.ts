import { DeviceEntrypoint } from "@devicesdk/core";

export class ChipTemperature extends DeviceEntrypoint {
  crons = { measure: "* * * * *" }; // every minute

  async onDeviceConnect() {
    await this.measure();
  }

  async onCron() {
    await this.measure();
  }

  private async measure() {
    const reading = await this.env.DEVICE.getTemperature();
    if (reading.type !== "temperature_result") return;
    const { celsius } = reading.payload;
    await this.env.DEVICE.emitState("chip_temperature", celsius);
    console.log(`Chip: ${celsius.toFixed(1)} °C`);
  }
}
