import {
  DeviceEntrypoint,
  type DeviceResponse,
  type UserWorkerEnv,
} from "@devicesdk/core";

const BUTTON_PIN = 2;

const LIGHT_DEVICE = "light-switch"; // the board with the lamp

type Env = UserWorkerEnv<{
  [LIGHT_DEVICE]: { toggleLight(): Promise<void> };
}>;

export class WirelessSwitch extends DeviceEntrypoint<Env> {
  async onDeviceConnect() {
    await this.env.DEVICE.configureButton(BUTTON_PIN);
  }

  async onMessage(message: DeviceResponse) {
    if (message.type !== "button_event" || message.payload.event !== "click") return;
    try {
      await this.env.DEVICES[LIGHT_DEVICE].toggleLight();
    } catch (error) {
      console.error(`${LIGHT_DEVICE}: ${error}`);
    }
  }
}
