import type { DeviceType } from "@devicesdk/core";

export type PinKind =
	| "digital"
	| "analog"
	| "i2c_sda"
	| "i2c_scl"
	| "uart_tx"
	| "uart_rx";

const PICO: Record<PinKind, number[]> = {
	digital: [2, 3, 6],
	analog: [26, 27],
	i2c_sda: [4],
	i2c_scl: [5],
	uart_tx: [8],
	uart_rx: [9],
};

/**
 * Pins that are free on each board, for the examples of the gallery. None of
 * them is used by the flash, the serial port, the USB port or the start of the
 * chip (see the hardware pages of the docs).
 */
export const BOARD_PINS: Record<DeviceType, Record<PinKind, number[]>> = {
	"pico-w": PICO,
	"pico2-w": PICO,
	esp32: {
		digital: [18, 19, 23],
		analog: [32, 33],
		i2c_sda: [21],
		i2c_scl: [22],
		uart_tx: [17],
		uart_rx: [16],
	},
	esp32c3: {
		digital: [5, 6, 7],
		analog: [3, 4],
		i2c_sda: [5],
		i2c_scl: [6],
		uart_tx: [5],
		uart_rx: [6],
	},
	esp32c61: {
		digital: [2, 5, 6],
		analog: [1, 3],
		i2c_sda: [22],
		i2c_scl: [23],
		uart_tx: [24],
		uart_rx: [25],
	},
	esp32s3: {
		digital: [5, 6, 7],
		analog: [1, 2],
		i2c_sda: [8],
		i2c_scl: [9],
		uart_tx: [17],
		uart_rx: [18],
	},
};
