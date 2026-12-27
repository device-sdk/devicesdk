import { DeviceEntrypoint } from "@devicesdk/core";

const LED_PIN = 99; // the LED on the board

export class Blink extends DeviceEntrypoint {
  private timer?: ReturnType<typeof setInterval>;
  private on = false;

  async onDeviceConnect() {
    clearInterval(this.timer);
    this.timer = setInterval(() => this.toggle(), 1000);
    await this.toggle();
  }

  async onDeviceDisconnect() {
    clearInterval(this.timer);
  }

  private async toggle() {
    this.on = !this.on;
    await this.env.DEVICE.setGpioState(LED_PIN, this.on ? "high" : "low");
  }
}
