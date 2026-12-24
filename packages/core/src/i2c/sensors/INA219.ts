import { readInt16BE, readUint16BE } from "../../bytes.js";
import {
	type I2cBusLike,
	I2cSensor,
	type I2cSensorOptions,
} from "./I2cSensor.js";

export interface Ina219Options extends I2cSensorOptions {
	/** Shunt resistor in ohms. Most breakouts have 0.1. */
	shuntOhms?: number;
}

export interface Ina219Reading {
	/** Voltage between V- and GND, i.e. at the load. */
	busVoltageV: number;
	/** Voltage across the shunt. */
	shuntVoltageMv: number;
	/** Negative when the current flows from V- to V+. */
	currentA: number;
	powerW: number;
}

const REG_SHUNT_VOLTAGE = 0x01;
const REG_BUS_VOLTAGE = 0x02;

/**
 * TI INA219 (voltage, current, power). The address is `"0x40"` to `"0x4F"`,
 * depending on A0 and A1.
 *
 * Works with the power-on configuration (32 V, +/-320 mV across the shunt, so
 * up to 3.2 A with 0.1 ohm). Current is computed from the shunt voltage instead
 * of the chip's own current register: that one needs a calibration value which
 * is lost whenever the sensor loses power.
 */
export class INA219 extends I2cSensor {
	private readonly shuntOhms: number;

	constructor(device: I2cBusLike, options: Ina219Options = {}) {
		super(device, options, "0x40");
		this.shuntOhms = options.shuntOhms ?? 0.1;
		if (!(this.shuntOhms > 0)) {
			throw new RangeError("INA219: shuntOhms must be greater than 0");
		}
	}

	/** Returns the latest measurement; the sensor measures continuously. */
	read(): Promise<Ina219Reading> {
		return this.exclusive(async () => {
			// 10 uV per bit.
			const shunt = readInt16BE(await this.readBytes(2, REG_SHUNT_VOLTAGE));
			// 4 mV per bit, in the upper 13 bits.
			const bus = readUint16BE(await this.readBytes(2, REG_BUS_VOLTAGE)) >> 3;
			const shuntVoltageMv = shunt / 100;
			const busVoltageV = (bus * 4) / 1000;
			const currentA = shuntVoltageMv / 1000 / this.shuntOhms;
			return {
				busVoltageV,
				shuntVoltageMv,
				currentA,
				powerW: Math.abs(currentA) * busVoltageV,
			};
		});
	}
}
