import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const BUTTON_PIN = 2;
const RELAY_PIN = 3;

export class LightSwitch extends DeviceEntrypoint {
  async onDeviceConnect() {
    // The board follows this rule by itself, also without the server.
    await this.env.DEVICE.setLocalRules([
      {
        when: { pin: BUTTON_PIN, event: "click" },
        set: { pin: RELAY_PIN, state: "toggle" },
      },
    ]);
    // Somebody can have used the button while the server was away.
    await this.env.DEVICE.emitState("light", await this.isOn());
  }

  async onMessage(message: DeviceResponse) {
    if (message.type === "local_rule") {
      await this.env.DEVICE.emitState("light", message.payload.state === "high");
    }
  }

  async setLight(on: boolean) {
    await this.env.DEVICE.setGpioState(RELAY_PIN, on ? "high" : "low");
    await this.env.DEVICE.emitState("light", on);
  }

  async toggleLight() {
    await this.setLight(!(await this.isOn()));
  }

  private async isOn() {
    const relay = await this.env.DEVICE.getPinState(RELAY_PIN, "digital");
    return relay.type === "pin_state_update" && relay.payload.value === "high";
  }
}
