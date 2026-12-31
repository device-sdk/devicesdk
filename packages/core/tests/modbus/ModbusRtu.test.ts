import { describe, expect, it } from "vitest";
import { parseHexBytes, toHexBytes } from "../../src/bytes.js";
import type { DeviceResponse, DeviceSenderInterface } from "../../src/index.js";
import {
	crc16,
	ModbusException,
	ModbusRtu,
	toFloat32,
	toInt16,
	toInt32,
	toUint32,
} from "../../src/modbus/index.js";

const hex = (text: string) =>
	text.split(" ").map((byte) => Number.parseInt(byte, 16));
const withCrc = (text: string) => {
	const bytes = hex(text);
	const crc = crc16(bytes);
	return [...bytes, crc & 0xff, crc >> 8];
};

/** A bus that answers each request with the next frame. */
function bus(...answers: number[][]) {
	const written: string[] = [];
	const log: string[] = [];
	let buffer: number[] = [];
	const device = {
		async uartConfigure(...args: unknown[]) {
			log.push(`configure ${args.join(" ")}`);
		},
		async uartWrite(_port: number, data: string[]) {
			const bytes = parseHexBytes(data);
			written.push(Buffer.from(bytes).toString("hex"));
			log.push("write");
			buffer.push(...(answers.shift() ?? []));
		},
		async uartRead(port: number, size: number): Promise<DeviceResponse> {
			await Promise.resolve();
			log.push(`read ${size}`);
			const data = toHexBytes(buffer.slice(0, size));
			buffer = buffer.slice(size);
			return {
				id: "1",
				type: "uart_read_result",
				payload: { port, data, bytes_read: data.length },
			};
		},
	} as unknown as DeviceSenderInterface;
	return { device, written, log, late: (b: number[]) => buffer.push(...b) };
}

async function connect(...answers: number[][]) {
	const line = bus(...answers);
	const modbus = new ModbusRtu(line.device, { port: 1, txPin: 4, rxPin: 5 });
	await modbus.connect();
	return { ...line, modbus };
}

describe("crc16", () => {
	it("matches the check value of CRC-16/MODBUS", () => {
		expect(crc16(Buffer.from("123456789"))).toBe(0x4b37);
		expect(crc16([])).toBe(0xffff);
	});
});

// The requests and answers are the examples of the Modbus specification
// (V1.1b3), with their CRC.
describe("ModbusRtu", () => {
	it("reads holding registers", async () => {
		const { modbus, written, log } = await connect(
			withCrc("11 03 06 02 2b 00 00 00 64"),
		);
		expect(await modbus.readHoldingRegisters(0x11, 0x6b, 3)).toEqual([
			0x022b, 0, 100,
		]);
		expect(written).toEqual(["1103006b00037687"]);
		expect(log[0]).toBe("configure 1 4 5 9600 8 1 none");
	});

	it("reads input registers, coils and discrete inputs", async () => {
		const { modbus, written } = await connect(
			withCrc("01 04 02 00 0a"),
			withCrc("01 01 03 cd 6b 05"),
			withCrc("01 02 01 04"),
		);
		expect(await modbus.readInputRegisters(1, 8, 1)).toEqual([10]);
		const coils = await modbus.readCoils(1, 0x13, 19);
		expect(coils.map(Number).join("")).toBe("1011001111010110101");
		expect(await modbus.readDiscreteInputs(1, 0, 3)).toEqual([
			false,
			false,
			true,
		]);
		expect(written.map((frame) => frame.slice(0, 12))).toEqual([
			"010400080001",
			"010100130013",
			"010200000003",
		]);
	});

	it("writes coils and registers", async () => {
		const { modbus, written } = await connect(
			withCrc("01 05 00 ac ff 00"),
			withCrc("01 06 00 01 00 03"),
			withCrc("01 0f 00 13 00 0a"),
			withCrc("01 10 00 01 00 02"),
		);
		await modbus.writeCoil(1, 0xac, true);
		await modbus.writeRegister(1, 1, 3);
		await modbus.writeCoils(
			1,
			0x13,
			[..."1011001110"].map((bit) => bit === "1"),
		);
		await modbus.writeRegisters(1, 1, [10, 0x102]);
		expect(written.map((frame) => frame.slice(0, -4))).toEqual([
			"010500acff00",
			"010600010003",
			"010f0013000a02cd01",
			"01100001000204000a0102",
		]);
	});

	it("says why a device refused", async () => {
		const { modbus } = await connect(withCrc("0a 83 02"));
		const error = await modbus.readHoldingRegisters(10, 0, 4).catch((e) => e);
		expect(error).toBeInstanceOf(ModbusException);
		expect(error).toMatchObject({ unit: 10, code: 2 });
		expect(error.message).toContain("does not have this address");
	});

	it.each([
		["did not answer", []],
		["3 of 7 bytes", hex("01 03 02")],
		["CRC", [...hex("01 03 02 00 05"), 0, 0]],
		["device 2 answered", withCrc("02 03 02 00 05")],
	])("rejects a broken answer: %s", async (message, answer) => {
		const { modbus } = await connect(answer);
		await expect(modbus.readHoldingRegisters(1, 0, 1)).rejects.toThrow(message);
	});

	it("rejects a write that the device confirms with another value", async () => {
		const { modbus } = await connect(withCrc("01 06 00 01 00 04"));
		await expect(modbus.writeRegister(1, 1, 3)).rejects.toThrow("confirmed");
	});

	it("drops a late answer before the next request", async () => {
		const { modbus, late, log } = await connect(
			[],
			withCrc("01 03 02 00 07"),
			withCrc("01 03 02 00 08"),
		);
		await expect(modbus.readHoldingRegisters(1, 0, 1)).rejects.toThrow();
		late(withCrc("01 03 02 00 05"));
		expect(await modbus.readHoldingRegisters(1, 0, 1)).toEqual([7]);
		log.length = 0;
		expect(await modbus.readHoldingRegisters(1, 0, 1)).toEqual([8]);
		expect(log).toEqual(["write", "read 7"]);
	});

	it("sends one request at a time, also after a failed one", async () => {
		const { modbus, log } = await connect(
			withCrc("01 83 04"),
			withCrc("02 03 02 00 07"),
		);
		log.length = 0;
		const results = await Promise.allSettled([
			modbus.readHoldingRegisters(1, 0, 1),
			modbus.readHoldingRegisters(2, 0, 1),
		]);
		expect(results.map(({ status }) => status)).toEqual([
			"rejected",
			"fulfilled",
		]);
		expect(log).toEqual(["read 256", "write", "read 7", "write", "read 7"]);
	});

	it("checks the arguments before it sends anything", async () => {
		const { modbus, written, device } = await connect();
		for (const call of [
			() => modbus.readHoldingRegisters(0, 0, 1),
			() => modbus.readHoldingRegisters(248, 0, 1),
			() => modbus.readHoldingRegisters(1, 65536, 1),
			() => modbus.readHoldingRegisters(1, 0, 126),
			() => modbus.readCoils(1, 0, 0),
			() => modbus.writeRegister(1, 0, -1),
			() => modbus.writeRegisters(1, 0, []),
		]) {
			await expect(call()).rejects.toThrow(RangeError);
		}
		expect(written).toEqual([]);
		const pins = { port: 1, txPin: 4, rxPin: 5 };
		expect(() => new ModbusRtu(device, { ...pins, timeoutMs: 5000 })).toThrow();
		await expect(
			new ModbusRtu(device, pins).readCoils(1, 0, 1),
		).rejects.toThrow("connect()");
	});
});

describe("registers", () => {
	it("joins two registers in both orders", () => {
		expect(toFloat32([0x4366, 0x3334])).toBeCloseTo(230.2, 4);
		expect(toFloat32([0, 0x3334, 0x4366], 1, "low-first")).toBeCloseTo(230.2);
		expect(toUint32([0xffff, 0xfffe])).toBe(4294967294);
		expect(toInt32([0xffff, 0xfffe])).toBe(-2);
		expect(toInt16(0xff9b)).toBe(-101);
		expect(() => toUint32([1])).toThrow(RangeError);
	});
});
