import { DeviceEntrypoint } from "@devicesdk/core";

const PROBE_PIN = 2;
const RELAY_PIN = 3;

const DEFAULT_TARGET = 20;
const MARGIN = 0.3; // keeps the heater from switching all the time

export class Thermostat extends DeviceEntrypoint {
  crons = { control: "* * * * *" }; // every minute
  private heating = false;

  async onDeviceConnect() {
    // Without the server, the board turns the heater off after a minute.
    await this.env.DEVICE.configureFailsafe(60_000, { [RELAY_PIN]: "low" });
    await this.env.DEVICE.emitState("target", await this.target());
    await this.setHeating(false);
  }

  async onCron() {
    let celsius: number;
    try {
      const reading = await this.env.DEVICE.onewireReadTemperature(PROBE_PIN);
      if (reading.type !== "onewire_temp_result") return;
      celsius = reading.payload.celsius;
    } catch (error) {
      // Never heat without knowing the temperature.
      await this.setHeating(false);
      throw error;
    }
    await this.env.DEVICE.emitState("temperature", celsius);
    const target = await this.target();
    if (celsius < target - MARGIN) await this.setHeating(true);
    if (celsius > target + MARGIN) await this.setHeating(false);
  }

  /** The new temperature counts from the next minute on. */
  async setTarget(celsius: number) {
    await this.env.DEVICE.kv.put("target", celsius);
    await this.env.DEVICE.emitState("target", celsius);
  }

  private async target() {
    return (await this.env.DEVICE.kv.get<number>("target")) ?? DEFAULT_TARGET;
  }

  private async setHeating(on: boolean) {
    await this.env.DEVICE.setGpioState(RELAY_PIN, on ? "high" : "low");
    if (on !== this.heating) console.log(on ? "Heating" : "Heater off");
    this.heating = on;
    await this.env.DEVICE.emitState("heating", on);
  }
}
