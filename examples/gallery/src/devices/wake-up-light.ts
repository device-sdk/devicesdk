import { DeviceEntrypoint } from "@devicesdk/core";

const LED_PIN = 2;
const NUM_LEDS = 30;

const TIME_ZONE = "UTC"; // for example "Europe/Lisbon"
const SUNRISE_MINUTES = 30;
const STAY_ON_MINUTES = 30;

export class WakeUpLight extends DeviceEntrypoint {
  crons = {
    everyMinute: "* * * * *",
    sunrise: `CRON_TZ=${TIME_ZONE} 30 6 * * 1-5`, // Monday to Friday at 6:30
  };
  private minute = -1; // -1: no sunrise at the moment

  async onDeviceConnect() {
    await this.env.DEVICE.pioWs2812Configure(LED_PIN, NUM_LEDS);
    await this.setLight(false);
  }

  async onCron(name: string) {
    if (name === "sunrise") {
      await this.startSunrise();
    } else if (this.minute >= 0) {
      this.minute++;
      if (this.minute >= SUNRISE_MINUTES + STAY_ON_MINUTES) {
        await this.setLight(false);
      } else if (this.minute <= SUNRISE_MINUTES) {
        await this.show(this.minute / SUNRISE_MINUTES);
      }
    }
  }

  async startSunrise() {
    this.minute = 0;
    await this.show(0.01);
    await this.env.DEVICE.emitState("light", true);
  }

  async setLight(on: boolean) {
    this.minute = -1;
    await this.show(on ? 1 : 0);
    await this.env.DEVICE.emitState("light", on);
  }

  /** From 0 (off) to 1 (bright): first red, then orange, then warm white. */
  private async show(level: number) {
    const color: [number, number, number] = [
      Math.round(255 * level),
      Math.round(150 * level ** 1.5),
      Math.round(60 * level ** 2.5),
    ];
    await this.env.DEVICE.pioWs2812Update(Array(NUM_LEDS).fill(color));
  }
}
