import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseHexBytes, toHexBytes } from "../../../src/bytes.js";
import {
	ADS1115,
	BH1750,
	BME280,
	type I2cBusLike,
	INA219,
	SHT3x,
} from "../../../src/i2c/index.js";
import { sensirionCrc8 } from "../../../src/i2c/sensors/SHT3x.js";
import type { DeviceResponse } from "../../../src/responses.js";

/** A register-addressed chip; register-less reads return `stream`. */
class FakeChip implements I2cBusLike {
	registers = new Map<number, number>();
	stream: number[] = [];
	writes: number[][] = [];
	failWith: string | null = null;
	target: [number, string] | null = null;

	set(register: number, bytes: number[]): this {
		bytes.forEach((byte, i) => {
			this.registers.set(register + i, byte);
		});
		return this;
	}
	async i2cWrite(bus: number, address: string, data: string[]): Promise<void> {
		this.target = [bus, address];
		this.writes.push([...parseHexBytes(data)]);
	}
	async i2cRead(
		bus: number,
		address: string,
		length: number,
		register?: string,
	): Promise<DeviceResponse> {
		this.target = [bus, address];
		if (this.failWith) throw new Error(this.failWith);
		const data = register
			? Array.from(
					{ length },
					(_, i) => this.registers.get(Number(register) + i) ?? 0,
				)
			: this.stream.slice(0, length);
		return {
			type: "i2c_read_result",
			payload: { bus, address, data: toHexBytes(data) },
		} as DeviceResponse;
	}
}

const le16 = (value: number) => [value & 0xff, (value >> 8) & 0xff];
const be16 = (value: number) => [(value >> 8) & 0xff, value & 0xff];
const raw20 = (value: number) => [
	value >> 12,
	(value >> 4) & 0xff,
	(value & 0x0f) << 4,
];

let chip: FakeChip;
beforeEach(() => {
	chip = new FakeChip();
});

describe("BME280", () => {
	// Calibration and raw values of the worked example in the BMP280 datasheet.
	const load = (chipId: number) =>
		chip
			.set(0xd0, [chipId])
			.set(0x88, [
				...[27504, 26435, -1000].flatMap(le16),
				...[36477, -10685, 3024, 2855, 140, -7, 15500, -14600, 6000].flatMap(
					le16,
				),
				0,
				75, // H1
			])
			// H2=361 H3=0 H4=317 H5=50 H6=30
			.set(0xe1, [...le16(361), 0, 0x13, 0x2d, 0x03, 30])
			.set(0xf7, [...raw20(415148), ...raw20(519888), ...be16(30281)]);

	it("matches the datasheet example and Bosch's integer humidity formula", async () => {
		load(0x60);
		const reading = await new BME280(chip).read();
		expect(reading.temperatureC).toBeCloseTo(25.08, 2);
		expect(reading.pressureHpa).toBeCloseTo(1006.5327, 3);
		expect(reading.humidityPct).toBeCloseTo(54.99, 1);
		expect(chip.writes).toEqual([
			[0xf2, 0x01],
			[0xf4, 0x25],
		]);
		expect(chip.target).toEqual([0, "0x76"]);
	});

	it("sign-extends the packed H4/H5 values", async () => {
		load(0x60).set(0xe4, [0xff, 0xff, 0xff]); // both -1
		const { humidityPct } = await new BME280(chip).read();
		expect(humidityPct).toBe(100);
	});

	it("reads a BMP280 without touching humidity", async () => {
		load(0x58);
		const reading = await new BME280(chip, { address: "0x77", bus: 1 }).read();
		expect(reading.temperatureC).toBeCloseTo(25.08, 2);
		expect(reading).not.toHaveProperty("humidityPct");
		expect(chip.writes).toEqual([[0xf4, 0x25]]);
		expect(chip.target).toEqual([1, "0x77"]);
	});

	it("explains a wrong chip, a failed read and a sensor without data", async () => {
		const sensor = new BME280(chip);
		chip.set(0xd0, [0x61]);
		await expect(sensor.read()).rejects.toThrow(/chip ID 0x61.*0x76 or 0x77/);
		chip.failWith = "I2C read failed";
		await expect(sensor.read()).rejects.toThrow(
			"BME280 at 0x76 (bus 0): read failed: I2C read failed",
		);
		chip.failWith = null;
		load(0x60).set(0xf7, [0x80, 0, 0, 0x80, 0, 0, 0x80, 0]);
		await expect(sensor.read()).rejects.toThrow(/no measurement/);
		load(0x60);
		await expect(sensor.read()).resolves.toBeDefined();
	});
});

describe("SHT3x", () => {
	const word = (value: number) => {
		const bytes = be16(value);
		return [...bytes, sensirionCrc8(bytes)];
	};

	it("uses the datasheet checksum", () => {
		expect(sensirionCrc8([0xbe, 0xef])).toBe(0x92);
	});

	it("converts temperature and humidity", async () => {
		chip.stream = [...word(0x6666), ...word(0x8000)];
		const reading = await new SHT3x(chip).read();
		expect(reading.temperatureC).toBeCloseTo(25, 2);
		expect(reading.humidityPct).toBeCloseTo(50, 1);
		expect(chip.writes).toEqual([[0x24, 0x00]]);
	});

	it("rejects corrupt and short frames", async () => {
		chip.stream = [...word(0x6666), 0x80, 0x00, 0x00];
		await expect(new SHT3x(chip).read()).rejects.toThrow(/checksum/);
		chip.stream = [0x66];
		await expect(new SHT3x(chip).read()).rejects.toThrow(
			/expected 6 bytes, got 1/,
		);
	});
});

describe("BH1750", () => {
	it("converts to lux", async () => {
		chip.stream = [0x83, 0x90];
		expect((await new BH1750(chip).read()).lux).toBeCloseTo(28066.67, 1);
		expect(chip.writes).toEqual([[0x01], [0x20]]);
	});
});

describe("ADS1115", () => {
	it("selects the channel and range", async () => {
		chip.set(0x00, be16(0x4000));
		const adc = new ADS1115(chip);
		expect(await adc.readChannel(0)).toEqual({ raw: 16384, volts: 2.048 });
		await new ADS1115(chip, { range: 2.048 }).readChannel(3);
		// OS | AIN0..3 vs GND | PGA | single-shot | 128 SPS | comparator off
		expect(chip.writes).toEqual([
			[0x01, 0xc3, 0x83],
			[0x01, 0xf5, 0x83],
		]);
		chip.set(0x00, be16(-8));
		expect((await adc.readChannel(1)).raw).toBe(-8);
	});

	it("does not mix up overlapping reads", async () => {
		// The conversion register always holds the last selected channel.
		const write = chip.i2cWrite.bind(chip);
		vi.spyOn(chip, "i2cWrite").mockImplementation(async (bus, addr, data) => {
			await write(bus, addr, data);
			chip.set(0x00, be16((Number(data[1]) >> 4) & 0b11));
		});
		const adc = new ADS1115(chip);
		const channels = [0, 1, 2, 3] as const;
		const values = await Promise.all(channels.map((c) => adc.readChannel(c)));
		expect(values.map((v) => v.raw)).toEqual([0, 1, 2, 3]);
	});

	it("keeps working after a failed read", async () => {
		const adc = new ADS1115(chip);
		chip.failWith = "nack";
		const failed = adc.readChannel(0);
		await expect(failed).rejects.toThrow(/nack/);
		chip.failWith = null;
		await expect(adc.readChannel(0)).resolves.toBeDefined();
	});
});

describe("INA219", () => {
	it("computes current and power from the shunt", async () => {
		// 16-bit registers at adjacent addresses do not fit the byte map.
		vi.spyOn(chip, "i2cRead").mockImplementation(
			async (_bus, _address, _length, register) =>
				({
					type: "i2c_read_result",
					payload: {
						data: toHexBytes(
							register === "0x01" ? be16(-2000) : be16((3000 << 3) | 0b10),
						),
					},
				}) as DeviceResponse,
		);
		const reading = await new INA219(chip).read();
		expect(reading.shuntVoltageMv).toBe(-20);
		expect(reading.busVoltageV).toBe(12);
		expect(reading.currentA).toBeCloseTo(-0.2, 6);
		expect(reading.powerW).toBeCloseTo(2.4, 6);
		expect(() => new INA219(chip, { shuntOhms: 0 })).toThrow(RangeError);
	});
});
