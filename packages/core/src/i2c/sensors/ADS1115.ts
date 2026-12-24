import { readInt16BE } from "../../bytes.js";
import {
	type I2cBusLike,
	I2cSensor,
	type I2cSensorOptions,
} from "./I2cSensor.js";

/** Full-scale range in volts, mapped to its bits in the config register. */
const GAIN_BITS = {
	6.144: 0b000,
	4.096: 0b001,
	2.048: 0b010,
	1.024: 0b011,
	0.512: 0b100,
	0.256: 0b101,
} as const;

export interface Ads1115Options extends I2cSensorOptions {
	/**
	 * Full-scale range in volts. A smaller range gives a finer resolution. The
	 * input must still stay below the supply voltage. Defaults to 4.096.
	 */
	range?: keyof typeof GAIN_BITS;
}

const REG_CONVERSION = 0x00;
const REG_CONFIG = 0x01;
/** Start one conversion, single-shot, 128 samples/s, comparator off. */
const CONFIG_BASE = 0x8183;

/**
 * TI ADS1115 (4-channel 16-bit ADC). The address is `"0x48"` to `"0x4B"`,
 * depending on where ADDR is connected.
 */
export class ADS1115 extends I2cSensor {
	private readonly range: keyof typeof GAIN_BITS;

	constructor(device: I2cBusLike, options: Ads1115Options = {}) {
		super(device, options, "0x48");
		this.range = options.range ?? 4.096;
	}

	/** Measures one input against GND. */
	readChannel(channel: 0 | 1 | 2 | 3): Promise<{ raw: number; volts: number }> {
		return this.exclusive(async () => {
			const config =
				CONFIG_BASE | ((0b100 + channel) << 12) | (GAIN_BITS[this.range] << 9);
			await this.writeBytes(REG_CONFIG, config >> 8, config & 0xff);
			// 7.8 ms per conversion, with 10% clock tolerance.
			await this.sleep(10);
			const raw = readInt16BE(await this.readBytes(2, REG_CONVERSION));
			return { raw, volts: (raw * this.range) / 32768 };
		});
	}
}
