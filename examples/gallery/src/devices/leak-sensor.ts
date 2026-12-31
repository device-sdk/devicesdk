import {
  DeviceEntrypoint,
  type DeviceResponse,
  type UserWorkerEnv,
} from "@devicesdk/core";

const LEAK_PIN = 2; // low when the sensor is wet

const VALVE_DEVICE = "water-leak"; // the board with the valve

type Env = UserWorkerEnv<{
  [VALVE_DEVICE]: { closeWater(): Promise<void> };
}>;

export class LeakSensor extends DeviceEntrypoint<Env> {
  // While the floor is wet, again every minute: the valve can be offline.
  crons = { again: "* * * * *" };
  private wet = false;

  async onDeviceConnect() {
    await this.env.DEVICE.configureGpioInputMonitoring(LEAK_PIN, true, "up", 50);
    const sensor = await this.env.DEVICE.getPinState(LEAK_PIN, "digital");
    if (sensor.type === "pin_state_update") {
      await this.report(sensor.payload.value === "low");
    }
  }

  async onMessage(message: DeviceResponse) {
    if (message.type === "gpio_state_changed" && message.payload.pin === LEAK_PIN) {
      await this.report(message.payload.state === "low");
    }
  }

  async onCron() {
    if (this.wet) await this.closeWater();
  }

  private async report(wet: boolean) {
    this.wet = wet;
    await this.env.DEVICE.emitState("leak", wet);
    if (wet) await this.closeWater();
  }

  private async closeWater() {
    try {
      await this.env.DEVICES[VALVE_DEVICE].closeWater();
      console.warn("Water leak: the valve is closed");
    } catch (error) {
      console.error(`Water leak, and the valve did not close: ${error}`);
    }
  }
}
