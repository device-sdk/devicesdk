import { parseHexBytes, toHexBytes } from "../bytes.js";
import type { DeviceSenderInterface } from "../runtime.js";
import { crc16 } from "./crc16.js";

export interface ModbusRtuOptions {
	/** UART port of the board. ESP32: 1 or 2. Pico: 0 or 1. */
	port: number;
	/** Pin to the DI (or TXD) of the RS485 module. */
	txPin: number;
	/** Pin to the RO (or RXD) of the RS485 module. */
	rxPin: number;
	/** Speed of the bus, the same on every device. Default: 9600. */
	baudRate?: number;
	/** Default: `"none"`. */
	parity?: "none" | "even" | "odd";
	/** Default: 1. */
	stopBits?: 1 | 2;
	/** How long to wait for an answer, from 10 to 4000 ms. Default: 500. */
	timeoutMs?: number;
}

const READ_COILS = 0x01;
const READ_DISCRETE_INPUTS = 0x02;
const READ_HOLDING_REGISTERS = 0x03;
const READ_INPUT_REGISTERS = 0x04;
const WRITE_COIL = 0x05;
const WRITE_REGISTER = 0x06;
const WRITE_COILS = 0x0f;
const WRITE_REGISTERS = 0x10;

/** Unit, function and CRC. */
const FRAME_OVERHEAD = 4;
const EXCEPTION_LENGTH = 5;
const MAX_FRAME = 256;

const EXCEPTIONS: Record<number, string> = {
	1: "it does not have this function",
	2: "it does not have this address",
	3: "it does not accept this value",
	4: "it failed",
	5: "it needs more time",
	6: "it is busy",
	8: "its memory has an error",
};

/** The device understood the request and refused it. */
export class ModbusException extends Error {
	override name = "ModbusException";

	constructor(
		readonly unit: number,
		/** Code of the Modbus standard, for example 2 for a wrong address. */
		readonly code: number,
	) {
		super(
			`Modbus device ${unit} refused the request: ${EXCEPTIONS[code] ?? "unknown reason"} (exception ${code})`,
		);
	}
}

function check(name: string, value: number, min: number, max: number): void {
	if (!Number.isInteger(value) || value < min || value > max) {
		throw new RangeError(
			`Modbus: ${name} must be an integer from ${min} to ${max}, got ${value}`,
		);
	}
}

const word = (value: number) => [value >> 8, value & 0xff];

function packBits(values: boolean[]): number[] {
	const bytes = new Array<number>(Math.ceil(values.length / 8)).fill(0);
	for (const [index, value] of values.entries()) {
		if (value) bytes[index >> 3] |= 1 << (index & 7);
	}
	return bytes;
}

/**
 * Reads and writes Modbus RTU devices, such as energy meters and industrial
 * sensors, over a UART port with an RS485 module.
 *
 * The module must switch between sending and receiving by itself: the board
 * does not drive its DE and RE pins. Addresses start at 0, as on the wire. A
 * manual that says "register 40001" means the holding register 0.
 *
 * @example
 * const modbus = new ModbusRtu(this.env.DEVICE, { port: 1, txPin: 4, rxPin: 5 });
 * await modbus.connect();
 * const [humidity, temperature] = await modbus.readHoldingRegisters(1, 0, 2);
 */
export class ModbusRtu {
	private readonly options: Required<ModbusRtuOptions>;
	private queue: Promise<unknown> = Promise.resolve();
	private connected = false;
	/** A late or broken answer may still be in the buffer of the board. */
	private dirty = true;

	constructor(
		private readonly device: DeviceSenderInterface,
		options: ModbusRtuOptions,
	) {
		this.options = {
			baudRate: 9600,
			parity: "none",
			stopBits: 1,
			timeoutMs: 500,
			...options,
		};
		// The server gives up on a command after 5 seconds.
		check("timeoutMs", this.options.timeoutMs, 10, 4000);
	}

	/** Prepares the UART port. Call it in `onDeviceConnect`. */
	async connect(): Promise<void> {
		const { port, txPin, rxPin, baudRate, stopBits, parity } = this.options;
		await this.device.uartConfigure(
			port,
			txPin,
			rxPin,
			baudRate,
			8,
			stopBits,
			parity,
		);
		this.connected = true;
	}

	/** Reads up to 125 holding registers (function 3), each from 0 to 65535. */
	readHoldingRegisters(
		unit: number,
		address: number,
		count: number,
	): Promise<number[]> {
		return this.readRegisters(READ_HOLDING_REGISTERS, unit, address, count);
	}

	/** Reads up to 125 input registers (function 4), each from 0 to 65535. */
	readInputRegisters(
		unit: number,
		address: number,
		count: number,
	): Promise<number[]> {
		return this.readRegisters(READ_INPUT_REGISTERS, unit, address, count);
	}

	/** Reads up to 1968 coils, the outputs of a device (function 1). */
	readCoils(unit: number, address: number, count: number): Promise<boolean[]> {
		return this.readBits(READ_COILS, unit, address, count);
	}

	/** Reads up to 1968 discrete inputs (function 2). */
	readDiscreteInputs(
		unit: number,
		address: number,
		count: number,
	): Promise<boolean[]> {
		return this.readBits(READ_DISCRETE_INPUTS, unit, address, count);
	}

	/** Changes one coil, for example a relay (function 5). */
	async writeCoil(
		unit: number,
		address: number,
		value: boolean,
	): Promise<void> {
		await this.write(WRITE_COIL, unit, address, word(value ? 0xff00 : 0));
	}

	/** Changes one holding register (function 6). */
	async writeRegister(
		unit: number,
		address: number,
		value: number,
	): Promise<void> {
		check("value", value, 0, 0xffff);
		await this.write(WRITE_REGISTER, unit, address, word(value));
	}

	/** Changes up to 1968 coils in a row (function 15). */
	async writeCoils(
		unit: number,
		address: number,
		values: boolean[],
	): Promise<void> {
		check("the number of values", values.length, 1, 1968);
		const bytes = packBits(values);
		await this.write(WRITE_COILS, unit, address, word(values.length), [
			bytes.length,
			...bytes,
		]);
	}

	/** Changes up to 123 holding registers in a row (function 16). */
	async writeRegisters(
		unit: number,
		address: number,
		values: number[],
	): Promise<void> {
		check("the number of values", values.length, 1, 123);
		for (const value of values) check("value", value, 0, 0xffff);
		await this.write(WRITE_REGISTERS, unit, address, word(values.length), [
			values.length * 2,
			...values.flatMap(word),
		]);
	}

	private async readRegisters(
		fn: number,
		unit: number,
		address: number,
		count: number,
	): Promise<number[]> {
		check("count", count, 1, 125);
		const data = await this.read(fn, unit, address, count, count * 2);
		return Array.from(
			{ length: count },
			(_, index) => (data[index * 2] << 8) | data[index * 2 + 1],
		);
	}

	private async readBits(
		fn: number,
		unit: number,
		address: number,
		count: number,
	): Promise<boolean[]> {
		check("count", count, 1, 1968);
		const size = Math.ceil(count / 8);
		const data = await this.read(fn, unit, address, count, size);
		return Array.from(
			{ length: count },
			(_, index) => ((data[index >> 3] >> (index & 7)) & 1) === 1,
		);
	}

	private async read(
		fn: number,
		unit: number,
		address: number,
		count: number,
		size: number,
	): Promise<Uint8Array> {
		check("unit", unit, 1, 247);
		check("address", address, 0, 0xffff);
		const request = [unit, fn, ...word(address), ...word(count)];
		const [length, ...data] = await this.request(request, size + 1);
		if (length !== size) {
			throw this.broken(unit, `it sent ${length} bytes in place of ${size}`);
		}
		return Uint8Array.from(data);
	}

	/** The answer to a write repeats the address and the value or the count. */
	private async write(
		fn: number,
		unit: number,
		address: number,
		value: number[],
		rest: number[] = [],
	): Promise<void> {
		check("unit", unit, 1, 247);
		check("address", address, 0, 0xffff);
		const echo = [...word(address), ...value];
		const answer = await this.request([unit, fn, ...echo, ...rest], 4);
		if (echo.some((byte, index) => byte !== answer[index])) {
			throw this.broken(unit, "it confirmed another address or value");
		}
	}

	/** One request at a time: the devices share the two wires. */
	private request(body: number[], size: number): Promise<Uint8Array> {
		const result = this.queue.then(() => this.exchange(body, size));
		this.queue = result.catch(() => {});
		return result;
	}

	/** Sends a request and returns the `size` bytes after unit and function. */
	private async exchange(body: number[], size: number): Promise<Uint8Array> {
		if (!this.connected) {
			throw new Error("ModbusRtu: call connect() first");
		}
		const [unit, fn] = body;
		const { port, timeoutMs } = this.options;
		if (this.dirty) await this.receive(MAX_FRAME, 10);
		this.dirty = true;

		const crc = crc16(body);
		await this.device.uartWrite(
			port,
			toHexBytes([...body, crc & 0xff, crc >> 8]),
		);
		const length = size + FRAME_OVERHEAD;
		const frame = await this.receive(length, timeoutMs);

		if (frame.length === 0) {
			throw new Error(
				`Modbus device ${unit} did not answer in ${timeoutMs} ms: check the wires, the unit and the baud rate`,
			);
		}
		const refused = frame.length >= 2 && frame[1] === (fn | 0x80);
		const end = refused ? EXCEPTION_LENGTH : length;
		if (frame.length < end) {
			throw this.broken(unit, `${frame.length} of ${end} bytes arrived`);
		}
		const received = frame[end - 2] | (frame[end - 1] << 8);
		if (crc16(frame.subarray(0, end - 2)) !== received) {
			throw this.broken(unit, "the checksum (CRC) is wrong");
		}
		if (frame[0] !== unit || (!refused && frame[1] !== fn)) {
			throw this.broken(unit, `device ${frame[0]} answered something else`);
		}
		this.dirty = false;
		if (refused) throw new ModbusException(unit, frame[2]);
		return frame.subarray(2, end - 2);
	}

	private async receive(bytes: number, timeoutMs: number): Promise<Uint8Array> {
		const { port } = this.options;
		const reply = await this.device.uartRead(port, bytes, timeoutMs);
		if (reply.type === "uart_read_result") {
			return parseHexBytes(reply.payload.data);
		}
		throw new Error(
			reply.type === "command_error"
				? `Modbus: the board could not read the UART port: ${reply.payload.error}`
				: `Modbus: unexpected response ${reply.type}`,
		);
	}

	private broken(unit: number, reason: string): Error {
		return new Error(
			`Wrong answer from Modbus device ${unit}: ${reason}. Check the baud rate, the parity and the wires`,
		);
	}
}
