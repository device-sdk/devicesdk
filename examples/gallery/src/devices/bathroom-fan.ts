import { DeviceEntrypoint } from "@devicesdk/core";

const DHT_PIN = 2;
const RELAY_PIN = 3;

const FAN_ON_ABOVE = 70; // % of humidity
const FAN_OFF_BELOW = 60;

export class BathroomFan extends DeviceEntrypoint {
  crons = { control: "* * * * *" }; // every minute

  async onDeviceConnect() {
    await this.env.DEVICE.configureFailsafe(600_000, { [RELAY_PIN]: "low" });
    await this.setFan(false);
  }

  async onCron() {
    const reading = await this.env.DEVICE.dhtRead(DHT_PIN, "dht22"); // or "dht11"
    if (reading.type !== "dht_read_result") return;
    const { celsius, humidity_pct } = reading.payload;
    await this.env.DEVICE.emitState("temperature", celsius);
    await this.env.DEVICE.emitState("humidity", humidity_pct);
    if (humidity_pct > FAN_ON_ABOVE) await this.setFan(true);
    if (humidity_pct < FAN_OFF_BELOW) await this.setFan(false);
  }

  private async setFan(on: boolean) {
    await this.env.DEVICE.setGpioState(RELAY_PIN, on ? "high" : "low");
    await this.env.DEVICE.emitState("fan", on);
  }
}
