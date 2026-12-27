import { DeviceEntrypoint } from "@devicesdk/core";

const VALVE_PIN = 2;

const TIME_ZONE = "UTC"; // for example "Europe/Lisbon"
const MINUTES = 10;
const SKIP_ABOVE_MM = 3; // rain of today

export class GardenIrrigation extends DeviceEntrypoint {
  crons = {
    everyMinute: "* * * * *",
    water: `CRON_TZ=${TIME_ZONE} 0 6 * * *`, // every day at 6:00
  };
  private minutesLeft = 0;

  async onDeviceConnect() {
    // Without the server, the board closes the valve after a minute.
    await this.env.DEVICE.configureFailsafe(60_000, { [VALVE_PIN]: "low" });
    await this.setValve(false);
  }

  async onCron(name: string) {
    if (name === "water") {
      const rain = await this.rainToday();
      if (rain > SKIP_ABOVE_MM) console.log(`No watering: ${rain} mm of rain`);
      else await this.setValve(true);
    } else if (this.minutesLeft > 0) {
      this.minutesLeft--;
      if (this.minutesLeft === 0) await this.setValve(false);
    }
  }

  /** An open valve closes by itself after MINUTES. */
  async setValve(open: boolean) {
    this.minutesLeft = open ? MINUTES : 0;
    await this.env.DEVICE.setGpioState(VALVE_PIN, open ? "high" : "low");
    await this.env.DEVICE.emitState("valve", open);
  }

  /** Millimetres from open-meteo.com, or 0 when it is not known. */
  private async rainToday() {
    const latitude = await this.env.VARS.get("LATITUDE");
    const longitude = await this.env.VARS.get("LONGITUDE");
    if (!latitude || !longitude) return 0;
    try {
      const response = await fetch(
        `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&daily=precipitation_sum&forecast_days=1&timezone=auto`,
        { signal: AbortSignal.timeout(4000) },
      );
      const forecast = (await response.json()) as {
        daily?: { precipitation_sum?: number[] };
      };
      return forecast.daily?.precipitation_sum?.[0] ?? 0;
    } catch (error) {
      console.warn(`Weather: ${error}`);
      return 0;
    }
  }
}
