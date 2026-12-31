import { DeviceEntrypoint, type UserWorkerEnv } from "@devicesdk/core";

const RELAY_PIN = 2;

const SENSOR_DEVICE = "room-climate"; // the board with the sensor

const DEFAULT_TARGET = 20;
const MARGIN = 0.3; // keeps the heater from switching all the time
const MAX_MINUTES_OLD = 5;

type Env = UserWorkerEnv<{
  [SENSOR_DEVICE]: {
    getTemperature(): Promise<{ celsius: number; minutesOld: number } | null>;
  };
}>;

export class RoomHeater extends DeviceEntrypoint<Env> {
  crons = { control: "* * * * *" }; // every minute
  private heating = false;

  async onDeviceConnect() {
    // Without the server, the board turns the heater off after a minute.
    await this.env.DEVICE.configureFailsafe(60_000, { [RELAY_PIN]: "low" });
    await this.env.DEVICE.emitState("target", await this.target());
    await this.setHeating(false);
  }

  async onCron() {
    const reading = await this.env.DEVICES[SENSOR_DEVICE].getTemperature().catch(
      (error) => {
        console.error(`${SENSOR_DEVICE}: ${error}`);
        return null;
      },
    );
    if (!reading || reading.minutesOld > MAX_MINUTES_OLD) {
      // Never heat without knowing the temperature.
      console.warn("No new temperature from the other board");
      await this.setHeating(false);
      return;
    }
    const target = await this.target();
    if (reading.celsius < target - MARGIN) await this.setHeating(true);
    if (reading.celsius > target + MARGIN) await this.setHeating(false);
  }

  /** The new temperature counts from the next minute on. */
  async setTarget(celsius: number) {
    await this.env.DEVICE.kv.put("target", celsius);
    await this.env.DEVICE.emitState("target", celsius);
  }

  private async target() {
    return (await this.env.DEVICE.kv.get<number>("target")) ?? DEFAULT_TARGET;
  }

  private async setHeating(on: boolean) {
    await this.env.DEVICE.setGpioState(RELAY_PIN, on ? "high" : "low");
    if (on !== this.heating) console.log(on ? "Heating" : "Heater off");
    this.heating = on;
    await this.env.DEVICE.emitState("heating", on);
  }
}
