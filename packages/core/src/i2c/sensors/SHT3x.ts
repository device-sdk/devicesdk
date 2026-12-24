import { readUint16BE } from "../../bytes.js";
import {
	type I2cBusLike,
	I2cSensor,
	type I2cSensorOptions,
} from "./I2cSensor.js";

/** CRC-8 of the Sensirion sensors: polynomial 0x31, initial value 0xFF. */
export function sensirionCrc8(bytes: Iterable<number>): number {
	let crc = 0xff;
	for (const byte of bytes) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit++) {
			crc = crc & 0x80 ? ((crc << 1) ^ 0x31) & 0xff : (crc << 1) & 0xff;
		}
	}
	return crc;
}

/**
 * Sensirion SHT30, SHT31 and SHT35 (temperature, humidity). The address is
 * `"0x44"`, or `"0x45"` with ADDR high.
 */
export class SHT3x extends I2cSensor {
	constructor(device: I2cBusLike, options: I2cSensorOptions = {}) {
		super(device, options, "0x44");
	}

	/** Takes one high-repeatability measurement. */
	read(): Promise<{ temperatureC: number; humidityPct: number }> {
		return this.exclusive(async () => {
			// Single shot, high repeatability, no clock stretching: at most 15.5 ms.
			await this.writeBytes(0x24, 0x00);
			await this.sleep(20);
			const data = await this.readBytes(6);
			for (const word of [data.subarray(0, 3), data.subarray(3, 6)]) {
				if (sensirionCrc8(word.subarray(0, 2)) !== word[2]) {
					throw this.error("checksum mismatch");
				}
			}
			return {
				temperatureC: -45 + (175 * readUint16BE(data, 0)) / 65535,
				humidityPct: (100 * readUint16BE(data, 3)) / 65535,
			};
		});
	}
}
