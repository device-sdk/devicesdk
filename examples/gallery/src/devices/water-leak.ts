import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const LEAK_PIN = 2; // low when the sensor is wet
const VALVE_PIN = 3; // high closes the water

export class WaterLeak extends DeviceEntrypoint {
  async onDeviceConnect() {
    // The board closes the valve by itself, also without the server.
    await this.env.DEVICE.setLocalRules([
      { when: { pin: LEAK_PIN, event: "low" }, set: { pin: VALVE_PIN, state: "high" } },
    ]);
    const valve = await this.env.DEVICE.getPinState(VALVE_PIN, "digital");
    if (valve.type === "pin_state_update") {
      await this.report(valve.payload.value === "high");
    }
  }

  async onMessage(message: DeviceResponse) {
    if (message.type === "local_rule") await this.report(true);
  }

  /** For the leak sensors on other boards. */
  async closeWater() {
    await this.env.DEVICE.setGpioState(VALVE_PIN, "high");
    await this.report(true);
  }

  /** Call it after you dried the sensor. */
  async openWater() {
    const sensor = await this.env.DEVICE.getPinState(LEAK_PIN, "digital");
    if (sensor.type === "pin_state_update" && sensor.payload.value === "low") {
      throw new Error("The sensor is still wet");
    }
    await this.env.DEVICE.setGpioState(VALVE_PIN, "low");
    await this.report(false);
  }

  private async report(leak: boolean) {
    await this.env.DEVICE.emitState("leak", leak);
    if (leak) console.warn("Water leak: the valve is closed");
  }
}
