import { DeviceEntrypoint } from "@devicesdk/core";

const PROBE_PIN = 2;

export class FreezerAlarm extends DeviceEntrypoint {
  crons = { measure: "* * * * *" }; // every minute

  async onDeviceConnect() {
    // Without the server, the board keeps measuring and sends the values later.
    await this.env.DEVICE.setOfflineReadings(300, {
      temperature: { read: "ds18b20", pin: PROBE_PIN },
    });
  }

  async onCron() {
    const reading = await this.env.DEVICE.onewireReadTemperature(PROBE_PIN);
    if (reading.type !== "onewire_temp_result") return;
    await this.env.DEVICE.emitState("temperature", reading.payload.celsius);
  }
}
