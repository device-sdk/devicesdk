import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const LOW_FLOAT_PIN = 2; // closed (low) while there is water at the bottom
const HIGH_FLOAT_PIN = 3; // closed (low) when the tank is full
const PUMP_PIN = 6;

const MAX_MINUTES = 30; // stops the pump when a float is stuck

export class RainTank extends DeviceEntrypoint {
  async onDeviceConnect() {
    // The board follows these rules by itself, also without the server.
    await this.env.DEVICE.setLocalRules([
      {
        when: { pin: LOW_FLOAT_PIN, event: "high" },
        set: { pin: PUMP_PIN, state: "high", forMs: MAX_MINUTES * 60_000 },
      },
      {
        when: { pin: HIGH_FLOAT_PIN, event: "low" },
        set: { pin: PUMP_PIN, state: "low" },
      },
    ]);
    const pump = await this.env.DEVICE.getPinState(PUMP_PIN, "digital");
    if (pump.type === "pin_state_update") {
      await this.env.DEVICE.emitState("pump", pump.payload.value === "high");
    }
  }

  async onMessage(message: DeviceResponse) {
    if (message.type !== "local_rule") return;
    const filling = message.payload.state === "high";
    if (!filling && message.payload.rule === 0) {
      console.warn(`Not full after ${MAX_MINUTES} minutes: check the floats`);
    }
    await this.env.DEVICE.emitState("pump", filling);
    console.log(filling ? "Pump on" : "Pump off");
  }
}
