import { DeviceEntrypoint } from "@devicesdk/core";

const TX_PIN = 8;
const RX_PIN = 9;

const UART_PORT = 1;
const READ_CO2 = ["0xFF", "0x01", "0x86", "0x00", "0x00", "0x00", "0x00", "0x00", "0x79"];

export class Co2Monitor extends DeviceEntrypoint {
  crons = { measure: "* * * * *" }; // every minute

  async onDeviceConnect() {
    await this.env.DEVICE.uartConfigure(UART_PORT, TX_PIN, RX_PIN, 9600);
    console.log("The sensor needs three minutes to warm up");
  }

  async onCron() {
    await this.env.DEVICE.uartWrite(UART_PORT, READ_CO2);
    const answer = await this.env.DEVICE.uartRead(UART_PORT, 9, 1000);
    if (answer.type !== "uart_read_result") return;
    const bytes = answer.payload.data.map((byte) => Number.parseInt(byte, 16));
    const sum = bytes.slice(1, 8).reduce((total, byte) => total + byte, 0);
    const checksum = (256 - (sum % 256)) % 256;
    if (bytes[0] !== 0xff || bytes[1] !== 0x86 || bytes[8] !== checksum) {
      throw new Error("No answer from the CO2 sensor: check TX, RX and the 5 V");
    }
    await this.env.DEVICE.emitState("co2", bytes[2] * 256 + bytes[3]);
  }
}
