import { DeviceEntrypoint } from "@devicesdk/core";

const LED_PIN = 2;
const PWM_HZ = 1000;

export class LedDimmer extends DeviceEntrypoint {
  private on = false;
  private brightness = 50;

  async onDeviceConnect() {
    this.on = (await this.env.DEVICE.kv.get<boolean>("on")) ?? false;
    this.brightness = (await this.env.DEVICE.kv.get<number>("brightness")) ?? 50;
    await this.apply();
  }

  async setLight(on: boolean) {
    this.on = on;
    await this.env.DEVICE.kv.put("on", on);
    await this.apply();
  }

  async toggleLight() {
    await this.setLight(!this.on);
  }

  /** From 0 to 100. */
  async setBrightness(percent: number) {
    this.brightness = Math.min(100, Math.max(0, percent));
    await this.env.DEVICE.kv.put("brightness", this.brightness);
    await this.setLight(this.brightness > 0);
  }

  private async apply() {
    // The eye sees small steps better in the dark: square the value.
    const duty = this.on ? (this.brightness / 100) ** 2 : 0;
    await this.env.DEVICE.setPwmState(LED_PIN, PWM_HZ, duty);
    await this.env.DEVICE.emitState("light", this.on);
    await this.env.DEVICE.emitState("brightness", this.brightness);
  }
}
