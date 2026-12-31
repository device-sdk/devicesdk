import {
  DeviceEntrypoint,
  type DeviceResponse,
  type UserWorkerEnv,
} from "@devicesdk/core";

const BUTTON_PIN = 2;

const LIGHT_DEVICE = "light-switch"; // the board with the lamp
const GARAGE_DEVICE = "garage-door"; // the board at the garage

type Env = UserWorkerEnv<{
  [LIGHT_DEVICE]: { setLight(on: boolean): Promise<void> };
  [GARAGE_DEVICE]: { setDoor(open: boolean): Promise<void> };
}>;

export class GoodNight extends DeviceEntrypoint<Env> {
  async onDeviceConnect() {
    await this.env.DEVICE.configureButton(BUTTON_PIN);
  }

  async onMessage(message: DeviceResponse) {
    if (message.type === "button_event" && message.payload.event === "click") {
      await this.goodNight();
    }
  }

  async goodNight() {
    const { DEVICES } = this.env;
    // When one board is offline, the other still does its part.
    const results = await Promise.allSettled([
      DEVICES[LIGHT_DEVICE].setLight(false),
      DEVICES[GARAGE_DEVICE].setDoor(false),
    ]);
    for (const result of results) {
      if (result.status === "rejected") console.error(String(result.reason));
    }
    console.log("Good night");
  }
}
