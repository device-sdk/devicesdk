import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const DOOR_PIN = 2; // low while the magnet is at the sensor

export class DoorAlert extends DeviceEntrypoint {
  async onDeviceConnect() {
    await this.env.DEVICE.configureGpioInputMonitoring(DOOR_PIN, true, "up", 50);
    // Changes arrive in onMessage; this is how the door is now.
    const door = await this.env.DEVICE.getPinState(DOOR_PIN, "digital");
    if (door.type === "pin_state_update") {
      await this.report(door.payload.value === "high");
    }
  }

  async onMessage(message: DeviceResponse) {
    if (message.type === "gpio_state_changed" && message.payload.pin === DOOR_PIN) {
      await this.report(message.payload.state === "high");
    }
  }

  private async report(open: boolean) {
    await this.env.DEVICE.emitState("door", open);
    console.log(open ? "Door open" : "Door closed");
  }
}
