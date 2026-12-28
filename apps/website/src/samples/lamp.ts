import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const BUTTON = 4;
const LAMP = 5;

export class Lamp extends DeviceEntrypoint {
  crons = { bedtime: "CRON_TZ=Europe/Lisbon 0 23 * * *" };

  async onDeviceConnect() {
    await this.env.DEVICE.configureButton(BUTTON);
  }

  async onMessage(message: DeviceResponse) {
    if (message.type !== "button_event") return;
    const on = (await this.env.DEVICE.kv.get<boolean>("on")) ?? false;
    await this.setLamp(!on);
  }

  async onCron() {
    await this.setLamp(false);
  }

  async setLamp(on: boolean) {
    await this.env.DEVICE.setGpioState(LAMP, on ? "high" : "low");
    await this.env.DEVICE.kv.put("on", on);
    await this.env.DEVICE.emitState("lamp", on);
  }
}
