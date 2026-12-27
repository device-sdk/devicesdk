import { DeviceEntrypoint } from "@devicesdk/core";

const PULSE_PIN = 2;

const PULSES_PER_KWH = 1000; // printed on the meter

export class EnergyMeter extends DeviceEntrypoint {
  crons = { report: "* * * * *" }; // every minute

  async onDeviceConnect() {
    // The board counts by itself, so no pulse is lost.
    await this.env.DEVICE.configureCounter(PULSE_PIN, { debounceUs: 5000 });
  }

  async onCron() {
    const { count, elapsedMs } = await this.env.DEVICE.readCounter(PULSE_PIN, {
      reset: true,
    });
    const pulses = ((await this.env.DEVICE.kv.get<number>("pulses")) ?? 0) + count;
    await this.env.DEVICE.kv.put("pulses", pulses);
    const kwh = count / PULSES_PER_KWH;
    const hours = elapsedMs / 3_600_000;
    await this.env.DEVICE.emitState("power", Math.round((kwh / hours) * 1000));
    await this.env.DEVICE.emitState("energy", pulses / PULSES_PER_KWH);
  }
}
