import { readInt16LE, readUint16BE, readUint16LE } from "../../bytes.js";
import {
	type I2cBusLike,
	I2cSensor,
	type I2cSensorOptions,
} from "./I2cSensor.js";

export interface Bme280Reading {
	temperatureC: number;
	pressureHpa: number;
	/** `undefined` on a BMP280, which has no humidity sensor. */
	humidityPct?: number;
}

const REG_CALIBRATION = 0x88;
const REG_CHIP_ID = 0xd0;
const REG_CALIBRATION_HUMIDITY = 0xe1;
const REG_CTRL_HUM = 0xf2;
const REG_STATUS = 0xf3;
const REG_CTRL_MEAS = 0xf4;
const REG_DATA = 0xf7;

const CHIP_BME280 = 0x60;
const CHIP_BMP280 = 0x58;

const OVERSAMPLING_X1 = 0x01;
/** Temperature x1, pressure x1, forced mode (one measurement, then sleep). */
const FORCED_MEASUREMENT = 0x25;
const STATUS_MEASURING = 0x08;
/** A measurement at x1 oversampling takes at most 9.3 ms. */
const MEASUREMENT_MS = 12;

interface Calibration {
	/** dig_T1..dig_T3 */
	t: [number, number, number];
	/** dig_P1..dig_P9 */
	p: number[];
	/** dig_H1..dig_H6, or null on a BMP280. */
	h: [number, number, number, number, number, number] | null;
}

/** Sign-extends a 12-bit value. */
const int12 = (value: number) => (value << 20) >> 20;

/**
 * Bosch BME280 (temperature, humidity, pressure) and BMP280 (no humidity).
 * The address is `"0x76"`, or `"0x77"` with SDO/ADDR high.
 *
 * @example
 * const sensor = new BME280(this.env.DEVICE);
 * const { temperatureC, humidityPct, pressureHpa } = await sensor.read();
 */
export class BME280 extends I2cSensor {
	private calibration: Calibration | null = null;

	constructor(device: I2cBusLike, options: I2cSensorOptions = {}) {
		super(device, options, "0x76");
	}

	/** Takes one measurement. The first call also loads the calibration. */
	read(): Promise<Bme280Reading> {
		return this.exclusive(async () => {
			this.calibration ??= await this.loadCalibration();
			const calibration = this.calibration;

			// ctrl_hum only takes effect with the ctrl_meas write that follows.
			if (calibration.h) await this.writeBytes(REG_CTRL_HUM, OVERSAMPLING_X1);
			await this.writeBytes(REG_CTRL_MEAS, FORCED_MEASUREMENT);
			await this.sleep(MEASUREMENT_MS);
			const [status] = await this.readBytes(1, REG_STATUS);
			if (status & STATUS_MEASURING) await this.sleep(MEASUREMENT_MS);

			const data = await this.readBytes(calibration.h ? 8 : 6, REG_DATA);
			const rawPressure = (data[0] << 12) | (data[1] << 4) | (data[2] >> 4);
			const rawTemperature = (data[3] << 12) | (data[4] << 4) | (data[5] >> 4);
			if (rawTemperature === 0x80000) {
				// Reset value: the sensor lost power and never measured.
				this.calibration = null;
				throw this.error("no measurement available");
			}
			const tFine = fineTemperature(rawTemperature, calibration.t);
			return {
				temperatureC: tFine / 5120,
				pressureHpa: pressurePa(rawPressure, tFine, calibration.p) / 100,
				...(calibration.h && {
					humidityPct: humidity(readUint16BE(data, 6), tFine, calibration.h),
				}),
			};
		});
	}

	private async loadCalibration(): Promise<Calibration> {
		const [chipId] = await this.readBytes(1, REG_CHIP_ID);
		if (chipId !== CHIP_BME280 && chipId !== CHIP_BMP280) {
			throw this.error(
				`unexpected chip ID 0x${chipId.toString(16)}; check the wiring and the address (0x76 or 0x77)`,
			);
		}
		const low = await this.readBytes(26, REG_CALIBRATION);
		const calibration: Calibration = {
			t: [readUint16LE(low, 0), readInt16LE(low, 2), readInt16LE(low, 4)],
			p: [
				readUint16LE(low, 6),
				...Array.from({ length: 8 }, (_, i) => readInt16LE(low, 8 + i * 2)),
			],
			h: null,
		};
		if (chipId === CHIP_BME280) {
			const high = await this.readBytes(7, REG_CALIBRATION_HUMIDITY);
			calibration.h = [
				low[25],
				readInt16LE(high, 0),
				high[2],
				// H4 and H5 share the nibbles of the byte at 0xE5.
				int12((high[3] << 4) | (high[4] & 0x0f)),
				int12((high[5] << 4) | (high[4] >> 4)),
				(high[6] << 24) >> 24,
			];
		}
		return calibration;
	}
}

// Floating-point compensation from the Bosch datasheets.

function fineTemperature(raw: number, [t1, t2, t3]: Calibration["t"]): number {
	return (raw / 16384 - t1 / 1024) * t2 + (raw / 131072 - t1 / 8192) ** 2 * t3;
}

function pressurePa(raw: number, tFine: number, p: number[]): number {
	const [p1, p2, p3, p4, p5, p6, p7, p8, p9] = p;
	const v = tFine / 2 - 64000;
	const offset = ((v * v * p6) / 32768 + v * p5 * 2) / 4 + p4 * 65536;
	const scale = (1 + ((p3 * v * v) / 524288 + p2 * v) / 524288 / 32768) * p1;
	if (scale === 0) return Number.NaN;
	const pressure = ((1048576 - raw - offset / 4096) * 6250) / scale;
	return (
		pressure +
		((p9 * pressure * pressure) / 2147483648 + (pressure * p8) / 32768 + p7) /
			16
	);
}

function humidity(
	raw: number,
	tFine: number,
	[h1, h2, h3, h4, h5, h6]: NonNullable<Calibration["h"]>,
): number {
	const v = tFine - 76800;
	const value =
		(raw - (h4 * 64 + (h5 / 16384) * v)) *
		((h2 / 65536) * (1 + (h6 / 67108864) * v * (1 + (h3 / 67108864) * v)));
	return Math.min(100, Math.max(0, value * (1 - (h1 * value) / 524288)));
}
