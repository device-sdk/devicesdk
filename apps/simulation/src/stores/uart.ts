import { defineStore } from "pinia";
import { ref } from "vue";

export interface UartPortState {
	txPins: number[];
	rxPins: number[];
	baudRate?: number;
	/** Bytes injected by the user, waiting for the script's next `uart_read`. */
	receiveBuffer: string[];
	/** Set by `uart_listen`: the bytes go to the script at once. */
	listening?: { end?: string[]; idle_ms?: number };
}

/** Longest `uart_data` message, as in the firmware. */
const MAX_MESSAGE_BYTES = 256;

const HEX_TOKEN_RE = /^[0-9A-Fa-f]{1,2}$/;

/** Cap on bytes per simulated port buffer - enough for any real frame. */
const MAX_BUFFERED_BYTES = 4096;

/**
 * Parse a user-typed string like `"41 42 FF FF FF"` (or `"0x41,0xFF"`) into
 * the `"0x.."` hex-string byte format used by `uart_*` payloads. Throws on
 * any malformed token.
 */
export function parseHexBytes(input: string): string[] {
	const tokens = input
		.split(/[\s,]+/)
		.map((t) => t.trim().replace(/^0x/i, ""))
		.filter((t) => t.length > 0);
	for (const token of tokens) {
		if (!HEX_TOKEN_RE.test(token)) {
			throw new Error(
				`Invalid hex byte "${token}" - expected 1-2 hex digits per byte`,
			);
		}
	}
	return tokens.map((t) => `0x${t.toUpperCase().padStart(2, "0")}`);
}

/**
 * Simulated UART ports. Injected bytes sit in each port's receive buffer and
 * are returned to the script by the next `uart_read`, or go to it at once as
 * `uart_data` when it listens to the port.
 */
export const useUartStore = defineStore("uart", () => {
	const ports = ref<Record<number, UartPortState>>({});
	let sendData: (port: number, data: string[]) => void = () => {};

	function ensurePort(port: number): UartPortState {
		ports.value[port] ??= {
			txPins: [],
			rxPins: [],
			receiveBuffer: [],
		};
		return ports.value[port];
	}

	function configure(
		port: number,
		txPin: number,
		rxPin: number,
		baudRate: number,
	) {
		const state = ensurePort(port);
		state.txPins = [txPin];
		state.rxPins = [rxPin];
		state.baudRate = baudRate;
		state.listening = undefined;
	}

	function listen(port: number, options: UartPortState["listening"]) {
		const state = ensurePort(port);
		state.listening = options && {
			...options,
			end: options.end?.map((byte) => parseHexBytes(byte)[0]),
		};
		sendMessages(port);
	}

	/** Cuts the buffer into messages. The bytes come at once, then a silence. */
	function sendMessages(port: number) {
		const { listening, receiveBuffer } = ensurePort(port);
		if (!listening) return;
		const end = listening.end?.join() ?? "";
		const endLength = listening.end?.length ?? 0;
		let message: string[] = [];
		const send = () => {
			if (message.length > 0) sendData(port, message);
			message = [];
		};
		for (const byte of receiveBuffer.splice(0)) {
			message.push(byte);
			if (endLength > 0 && message.slice(-endLength).join() === end) {
				message.splice(-endLength);
				send();
			} else if (message.length === MAX_MESSAGE_BYTES) {
				send();
			}
		}
		if (listening.idle_ms !== undefined) send();
		receiveBuffer.push(...message);
	}

	/** Who sends the `uart_data` messages to the script. */
	function onData(callback: typeof sendData) {
		sendData = callback;
	}

	function injectBytes(port: number, bytes: string[]) {
		const state = ensurePort(port);
		state.receiveBuffer.push(...bytes);
		if (state.receiveBuffer.length > MAX_BUFFERED_BYTES) {
			state.receiveBuffer.length = MAX_BUFFERED_BYTES;
		}
		sendMessages(port);
	}

	function takeRead(
		port: number,
		bytesToRead: number,
	): { data: string[]; bytesRead: number } {
		const state = ports.value[port];
		if (!state) return { data: [], bytesRead: 0 };
		const data = state.receiveBuffer.splice(0, bytesToRead);
		return { data, bytesRead: data.length };
	}

	function bufferedCount(port: number): number {
		return ports.value[port]?.receiveBuffer.length ?? 0;
	}

	function clearBuffers() {
		for (const state of Object.values(ports.value)) {
			state.receiveBuffer = [];
		}
	}

	function reset() {
		ports.value = {};
	}

	return {
		ports,
		configure,
		listen,
		onData,
		injectBytes,
		takeRead,
		bufferedCount,
		clearBuffers,
		reset,
	};
});
