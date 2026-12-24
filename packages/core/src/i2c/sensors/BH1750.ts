import { readUint16BE } from "../../bytes.js";
import {
	type I2cBusLike,
	I2cSensor,
	type I2cSensorOptions,
} from "./I2cSensor.js";

/**
 * ROHM BH1750 (ambient light). The address is `"0x23"`, or `"0x5C"` with ADDR
 * high.
 */
export class BH1750 extends I2cSensor {
	constructor(device: I2cBusLike, options: I2cSensorOptions = {}) {
		super(device, options, "0x23");
	}

	/** Takes one measurement at 1 lux resolution (about 180 ms). */
	read(): Promise<{ lux: number }> {
		return this.exclusive(async () => {
			await this.writeBytes(0x01); // power on
			await this.writeBytes(0x20); // one-time high-resolution mode
			await this.sleep(180);
			return { lux: readUint16BE(await this.readBytes(2)) / 1.2 };
		});
	}
}
