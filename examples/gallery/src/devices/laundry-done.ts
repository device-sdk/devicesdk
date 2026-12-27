import { DeviceEntrypoint } from "@devicesdk/core";

const VIBRATION_PIN = 2;

const MOVING_ABOVE = 20; // pulses per minute
const QUIET_MINUTES = 5; // machines also pause during a program

export class LaundryDone extends DeviceEntrypoint {
  crons = { check: "* * * * *" }; // every minute

  async onDeviceConnect() {
    await this.env.DEVICE.configureCounter(VIBRATION_PIN, { debounceUs: 1000 });
    await this.env.DEVICE.emitState("washer", await this.state());
  }

  async onCron() {
    const { count } = await this.env.DEVICE.readCounter(VIBRATION_PIN, { reset: true });
    await this.env.DEVICE.emitState("vibration", count);
    if (count > MOVING_ABOVE) {
      await this.env.DEVICE.kv.put("quiet", 0);
      await this.setState("running");
      return;
    }
    if ((await this.state()) !== "running") return;
    const quiet = ((await this.env.DEVICE.kv.get<number>("quiet")) ?? 0) + 1;
    await this.env.DEVICE.kv.put("quiet", quiet);
    if (quiet >= QUIET_MINUTES) await this.setState("done");
  }

  /** Call it when you took the laundry out. */
  async emptied() {
    await this.setState("empty");
  }

  private async state() {
    return (await this.env.DEVICE.kv.get<string>("washer")) ?? "empty";
  }

  private async setState(state: "empty" | "running" | "done") {
    if (state === (await this.state())) return;
    await this.env.DEVICE.kv.put("washer", state);
    await this.env.DEVICE.emitState("washer", state);
    console.log(`Washing machine: ${state}`);
  }
}
