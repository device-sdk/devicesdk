/**
 * TRUST_BLOCK patching for ESP32 firmware downloads (plans/017 D3c, P1b).
 *
 * The firmware embeds a fixed-size placeholder array whose first bytes are
 * `TRST`, version 1, flags 0. Its CRC is deliberately zero (invalid), so an
 * unpatched OTA release image never reseeds the device's NVS trust store. A
 * USB download rewrites the block with a neutral, inactive trust state
 * (trust_seq 0, zero keys, zero CAs) and a valid CRC.
 *
 * Safety: the 8-byte prefix alone is not enough to identify a block (a random
 * image could contain it). Patching requires exactly one occurrence, a zero
 * sequence/count header and an all-zero tail, or the same neutral record with
 * a valid CRC (idempotent re-patch). Anything else is an error, never a
 * silent overwrite of unknown data.
 *
 * When P2/P4 start generating real keys/CAs, the contents written here change;
 * the firmware contract and CRC stay the same.
 */

export const TRUST_BLOCK_MAGIC = new Uint8Array([0x54, 0x52, 0x53, 0x54]);
export const TRUST_BLOCK_VERSION = 1;
export const TRUST_BLOCK_SIZE = 4830;
/** Header is 16 bytes; a neutral record is header + CRC = 20 bytes. */
const HEADER_SIZE = 16;
const NEUTRAL_RECORD_SIZE = HEADER_SIZE + 4;

const TRUST_BLOCK_PREFIX = new Uint8Array([
	...TRUST_BLOCK_MAGIC,
	TRUST_BLOCK_VERSION,
	0,
	0,
	0,
]);

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let crc = i;
		for (let bit = 0; bit < 8; bit++) {
			crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
		}
		table[i] = crc >>> 0;
	}
	return table;
})();

/** IEEE CRC32, identical to the firmware's table-free implementation. */
export function trustCrc32(bytes: Uint8Array, length = bytes.length): number {
	let crc = 0xffffffff;
	for (let i = 0; i < length; i++) {
		crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

/** Canonical trust record (same layout as firmware/main/trust_store.h). */
export function buildTrustRecord(
	trustSeq: number,
	keyDers: Uint8Array[],
	caDers: Uint8Array[],
): Uint8Array {
	if (keyDers.length > 2 || caDers.length > 3) {
		throw new Error("trust store supports at most 2 keys and 3 CAs");
	}
	let len = 16 + 4;
	for (const der of [...keyDers, ...caDers]) {
		if (der.length === 0 || der.length > 1536) {
			throw new Error("trust DER entry has an invalid length");
		}
		if (der.length + 2 > 65535) throw new Error("trust DER entry is too large");
		len += 2 + der.length;
	}
	if (len > TRUST_BLOCK_SIZE)
		throw new Error("trust record does not fit the block");
	const out = new Uint8Array(len);
	const view = new DataView(out.buffer);
	out.set(TRUST_BLOCK_PREFIX, 0);
	view.setUint32(8, trustSeq >>> 0, true);
	out[12] = keyDers.length;
	out[13] = caDers.length;
	let off = 16;
	for (const der of [...keyDers, ...caDers]) {
		view.setUint16(off, der.length, true);
		off += 2;
		out.set(der, off);
		off += der.length;
	}
	view.setUint32(off, trustCrc32(out.subarray(0, off)), true);
	return out;
}

function findPrefixes(bytes: Uint8Array): number[] {
	const offsets: number[] = [];
	const first = TRUST_BLOCK_PREFIX[0];
	for (let i = 0; i <= bytes.length - TRUST_BLOCK_PREFIX.length; i++) {
		if (bytes[i] !== first) continue;
		let match = true;
		for (let j = 1; j < TRUST_BLOCK_PREFIX.length; j++) {
			if (bytes[i + j] !== TRUST_BLOCK_PREFIX[j]) {
				match = false;
				break;
			}
		}
		if (match) offsets.push(i);
	}
	return offsets;
}

function isAllZero(bytes: Uint8Array, start: number, end: number): boolean {
	for (let i = start; i < end; i++) {
		if (bytes[i] !== 0) return false;
	}
	return true;
}

/**
 * Accepts only the pristine placeholder or the neutral record this function
 * writes. The CRC field may be zero (pristine) or a valid CRC over the header
 * (already neutralised). Every other byte of the reserved array must be zero.
 */
function isPatchableNeutralBlock(bytes: Uint8Array, offset: number): boolean {
	const view = new DataView(bytes.buffer, bytes.byteOffset);
	const reservedHeaderZero = isAllZero(bytes, offset + 8, offset + HEADER_SIZE);
	const tailZero = isAllZero(
		bytes,
		offset + NEUTRAL_RECORD_SIZE,
		offset + TRUST_BLOCK_SIZE,
	);
	if (!reservedHeaderZero || !tailZero) return false;
	const storedCrc = view.getUint32(offset + NEUTRAL_RECORD_SIZE - 4, true);
	if (storedCrc === 0) return true;
	return storedCrc === trustCrc32(bytes.subarray(offset, offset + HEADER_SIZE));
}

/**
 * Rewrites the single TRUST_BLOCK in the image to the neutral inactive state
 * and fixes its CRC. Returns false when the image has no block (legacy
 * firmware).
 *
 * Throws when the image has more than one candidate prefix, when the prefix is
 * truncated, or when the bytes around the prefix are not a pristine/neutral
 * block: serving a half-block or overwriting unrelated data would brick
 * provisioning.
 */
export function patchTrustBlock(
	bytes: Uint8Array,
	record: Uint8Array,
): boolean {
	const offsets = findPrefixes(bytes);
	if (offsets.length === 0) return false;
	if (offsets.length > 1) {
		throw new Error(
			`expected exactly one TRUST_BLOCK, found ${offsets.length} candidates`,
		);
	}
	const offset = offsets[0];
	if (offset + TRUST_BLOCK_SIZE > bytes.length) {
		throw new Error(
			`TRUST_BLOCK at 0x${offset.toString(16)} extends past the image (${bytes.length} bytes)`,
		);
	}
	if (!isPatchableNeutralBlock(bytes, offset)) {
		throw new Error(
			`TRUST_BLOCK at 0x${offset.toString(16)} is not a pristine or neutral block; refusing to overwrite it`,
		);
	}
	if (record.length > TRUST_BLOCK_SIZE)
		throw new Error("trust record too large");
	const block = new Uint8Array(TRUST_BLOCK_SIZE);
	block.set(record, 0);
	bytes.set(block, offset);
	return true;
}

export function patchInactiveTrustBlock(bytes: Uint8Array): boolean {
	return patchTrustBlock(bytes, buildTrustRecord(0, [], []));
}
