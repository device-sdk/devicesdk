import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const MOTION_PIN = 2;
const SIREN_PIN = 3;

const SIREN_MINUTES = 2;

export class MotionAlarm extends DeviceEntrypoint {
  crons = { everyMinute: "* * * * *" };
  private minutesLeft = 0;

  async onDeviceConnect() {
    await this.env.DEVICE.configureFailsafe(300_000, { [SIREN_PIN]: "low" });
    await this.env.DEVICE.configureGpioInputMonitoring(MOTION_PIN, true, "down");
    await this.setSiren(false);
    await this.env.DEVICE.emitState("armed", await this.isArmed());
  }

  async onMessage(message: DeviceResponse) {
    if (message.type !== "gpio_state_changed") return;
    if (message.payload.pin !== MOTION_PIN || message.payload.state !== "high") return;
    if (!(await this.isArmed())) return;
    console.warn("Motion while the alarm is on");
    await this.setSiren(true);
  }

  async onCron() {
    if (this.minutesLeft === 0) return;
    this.minutesLeft--;
    if (this.minutesLeft === 0) await this.setSiren(false);
  }

  async setArmed(on: boolean) {
    await this.env.DEVICE.kv.put("armed", on);
    await this.env.DEVICE.emitState("armed", on);
    if (!on) await this.setSiren(false);
  }

  private async isArmed() {
    return (await this.env.DEVICE.kv.get<boolean>("armed")) ?? false;
  }

  private async setSiren(on: boolean) {
    this.minutesLeft = on ? SIREN_MINUTES : 0;
    await this.env.DEVICE.setGpioState(SIREN_PIN, on ? "high" : "low");
    await this.env.DEVICE.emitState("alarm", on);
  }
}
