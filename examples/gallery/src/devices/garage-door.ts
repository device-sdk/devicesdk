import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const DOOR_PIN = 2; // low while the door is closed
const RELAY_PIN = 3; // like a press of the wall button

const TIME_ZONE = "UTC"; // for example "Europe/Lisbon"

export class GarageDoor extends DeviceEntrypoint {
  crons = { night: `CRON_TZ=${TIME_ZONE} 0 23 * * *` }; // every day at 23:00

  async onDeviceConnect() {
    await this.env.DEVICE.configureFailsafe(5_000, { [RELAY_PIN]: "low" });
    await this.env.DEVICE.setGpioState(RELAY_PIN, "low");
    await this.env.DEVICE.configureGpioInputMonitoring(DOOR_PIN, true, "up", 50);
    await this.env.DEVICE.emitState("door", await this.isOpen());
  }

  async onMessage(message: DeviceResponse) {
    if (message.type === "gpio_state_changed" && message.payload.pin === DOOR_PIN) {
      await this.env.DEVICE.emitState("door", message.payload.state === "high");
    }
  }

  async onCron() {
    if (await this.isOpen()) console.warn("The door was open at night: closing");
    await this.setDoor(false);
  }

  async setDoor(open: boolean) {
    if ((await this.isOpen()) !== open) await this.press();
  }

  private async press() {
    await this.env.DEVICE.setGpioState(RELAY_PIN, "high");
    await new Promise((done) => setTimeout(done, 500));
    await this.env.DEVICE.setGpioState(RELAY_PIN, "low");
  }

  private async isOpen() {
    const door = await this.env.DEVICE.getPinState(DOOR_PIN, "digital");
    return door.type === "pin_state_update" && door.payload.value === "high";
  }
}
