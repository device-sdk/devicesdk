const HEX_BYTE_RE = /^0x[0-9A-Fa-f]{1,2}$/;

/** Converts a byte (0-255) to the wire format, e.g. `175` -> `"0xAF"`. */
export function toHexByte(value: number): string {
	if (!Number.isInteger(value) || value < 0 || value > 255) {
		throw new RangeError(`Expected a byte (0-255), got ${value}`);
	}
	return `0x${value.toString(16).toUpperCase().padStart(2, "0")}`;
}

/** Converts bytes to the wire format, e.g. `[0, 175]` -> `["0x00", "0xAF"]`. */
export function toHexBytes(bytes: Iterable<number>): string[] {
	return Array.from(bytes, toHexByte);
}

/** Parses wire-format bytes. Throws on anything that is not one hex byte. */
export function parseHexBytes(data: readonly string[]): Uint8Array {
	return Uint8Array.from(data, (item) => {
		if (!HEX_BYTE_RE.test(item)) {
			throw new Error(`Invalid hex byte "${item}": expected e.g. "0xAF"`);
		}
		return Number.parseInt(item, 16);
	});
}

function view(bytes: Uint8Array): DataView {
	return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Reads a big-endian unsigned 16-bit integer. */
export function readUint16BE(bytes: Uint8Array, offset = 0): number {
	return view(bytes).getUint16(offset, false);
}

/** Reads a big-endian signed 16-bit integer. */
export function readInt16BE(bytes: Uint8Array, offset = 0): number {
	return view(bytes).getInt16(offset, false);
}

/** Reads a little-endian unsigned 16-bit integer. */
export function readUint16LE(bytes: Uint8Array, offset = 0): number {
	return view(bytes).getUint16(offset, true);
}

/** Reads a little-endian signed 16-bit integer. */
export function readInt16LE(bytes: Uint8Array, offset = 0): number {
	return view(bytes).getInt16(offset, true);
}
