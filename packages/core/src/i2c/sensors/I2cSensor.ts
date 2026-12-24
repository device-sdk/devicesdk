import { parseHexBytes, toHexByte, toHexBytes } from "../../bytes.js";
import type { DeviceResponse } from "../../responses.js";

/**
 * The I2C surface a sensor driver needs. `this.env.DEVICE` satisfies it; tests
 * can pass a small fake.
 */
export interface I2cBusLike {
	i2cWrite(bus: number, address: string, data: string[]): Promise<void>;
	i2cRead(
		bus: number,
		address: string,
		bytesToRead: number,
		registerToRead?: string,
	): Promise<DeviceResponse>;
}

export interface I2cSensorOptions {
	/** I2C bus number. Defaults to 0. */
	bus?: number;
	/** 7-bit address as a hex string, e.g. `"0x76"`. */
	address?: string;
}

/**
 * Base class for sensors that are read over I2C. Configure the bus first (for
 * example with `Pico.i2c(...)`), then create the driver with `this.env.DEVICE`.
 */
export abstract class I2cSensor {
	protected readonly device: I2cBusLike;
	protected readonly bus: number;
	protected readonly address: string;
	private queue: Promise<unknown> = Promise.resolve();

	constructor(
		device: I2cBusLike,
		options: I2cSensorOptions,
		defaultAddress: string,
	) {
		this.device = device;
		this.bus = options.bus ?? 0;
		this.address = options.address ?? defaultAddress;
	}

	/** Reads `length` bytes, starting at `register` when one is given. */
	protected async readBytes(
		length: number,
		register?: number,
	): Promise<Uint8Array> {
		let response: DeviceResponse;
		try {
			response = await this.device.i2cRead(
				this.bus,
				this.address,
				length,
				register === undefined ? undefined : toHexByte(register),
			);
		} catch (error) {
			// The runtime rejects when the device answers with command_error.
			throw this.error(
				`read failed: ${error instanceof Error ? error.message : String(error)}`,
				error,
			);
		}
		if (response.type !== "i2c_read_result") {
			throw this.error(`read failed: unexpected ${response.type} response`);
		}
		const bytes = parseHexBytes(response.payload.data);
		if (bytes.length < length) {
			throw this.error(`expected ${length} bytes, got ${bytes.length}`);
		}
		return bytes;
	}

	protected writeBytes(...bytes: number[]): Promise<void> {
		return this.device.i2cWrite(this.bus, this.address, toHexBytes(bytes));
	}

	protected sleep(ms: number): Promise<void> {
		return new Promise((resolve) => setTimeout(resolve, ms));
	}

	/**
	 * Runs a multi-step transaction alone. Without this, two overlapping reads
	 * (`Promise.all`, or an RPC call during `onCron`) would mix their steps and
	 * return each other's values.
	 */
	protected exclusive<T>(work: () => Promise<T>): Promise<T> {
		const result = this.queue.then(work, work);
		this.queue = result.catch(() => undefined);
		return result;
	}

	protected error(message: string, cause?: unknown): Error {
		return new Error(
			`${this.constructor.name} at ${this.address} (bus ${this.bus}): ${message}`,
			{ cause },
		);
	}
}
