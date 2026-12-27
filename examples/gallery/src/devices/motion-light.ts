import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const MOTION_PIN = 2;
const RELAY_PIN = 3;
const LIGHT_SENSOR_PIN = 26;

const MINUTES_ON = 3;
const DARK_BELOW = 1200; // 0 is dark, 4095 is bright

export class MotionLight extends DeviceEntrypoint {
  crons = { everyMinute: "* * * * *" };
  private minutesLeft = 0;

  async onDeviceConnect() {
    await this.env.DEVICE.configureGpioInputMonitoring(MOTION_PIN, true, "down");
    await this.setLight(false);
  }

  async onMessage(message: DeviceResponse) {
    if (message.type !== "gpio_state_changed") return;
    if (message.payload.pin !== MOTION_PIN) return;
    const motion = message.payload.state === "high";
    await this.env.DEVICE.emitState("motion", motion);
    if (!motion) return;
    // With the light on, the sensor sees the lamp and not the daylight.
    if (this.minutesLeft > 0) this.minutesLeft = MINUTES_ON;
    else if (await this.isDark()) await this.setLight(true);
  }

  async onCron() {
    if (this.minutesLeft === 0) return;
    const motion = await this.env.DEVICE.getPinState(MOTION_PIN, "digital");
    if (motion.type === "pin_state_update" && motion.payload.value === "high") {
      this.minutesLeft = MINUTES_ON;
      return;
    }
    this.minutesLeft--;
    if (this.minutesLeft === 0) await this.setLight(false);
  }

  async setLight(on: boolean) {
    this.minutesLeft = on ? MINUTES_ON : 0;
    await this.env.DEVICE.setGpioState(RELAY_PIN, on ? "high" : "low");
    await this.env.DEVICE.emitState("light", on);
  }

  private async isDark() {
    const light = await this.env.DEVICE.getPinState(LIGHT_SENSOR_PIN, "analog");
    if (light.type !== "pin_state_update") return true;
    return Number(light.payload.value) < DARK_BELOW;
  }
}
