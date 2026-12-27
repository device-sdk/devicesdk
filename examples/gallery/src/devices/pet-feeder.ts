import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const SERVO_PIN = 2;
const BUTTON_PIN = 3;

const TIME_ZONE = "UTC"; // for example "Europe/Lisbon"
const CLOSED_ANGLE = 0;
const OPEN_ANGLE = 90;
const OPEN_MS = 800; // longer is a bigger portion

export class PetFeeder extends DeviceEntrypoint {
  crons = {
    breakfast: `CRON_TZ=${TIME_ZONE} 0 8 * * *`,
    dinner: `CRON_TZ=${TIME_ZONE} 0 19 * * *`,
  };

  async onDeviceConnect() {
    await this.env.DEVICE.setServo(SERVO_PIN, CLOSED_ANGLE);
    await this.env.DEVICE.configureButton(BUTTON_PIN);
  }

  async onCron() {
    await this.feed();
  }

  async onMessage(message: DeviceResponse) {
    if (message.type === "button_event" && message.payload.event === "click") {
      await this.feed();
    }
  }

  async feed() {
    try {
      await this.env.DEVICE.setServo(SERVO_PIN, OPEN_ANGLE);
      await new Promise((done) => setTimeout(done, OPEN_MS));
    } finally {
      await this.env.DEVICE.setServo(SERVO_PIN, CLOSED_ANGLE);
    }
    await this.env.DEVICE.emitState("last_meal", new Date().toISOString());
    console.log("One portion");
  }
}
