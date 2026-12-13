/**
 * TRUST_BLOCK patching for ESP32 firmware downloads (plans/017 D3c, P1b).
 *
 * The firmware embeds a fixed-size placeholder array whose first bytes are
 * `TRST`, version 1, flags 0. Its CRC is deliberately zero (invalid), so an
 * unpatched OTA release image never reseeds the device's NVS trust store. A
 * USB download rewrites the block with a neutral, inactive trust state
 * (trust_seq 0, zero keys, zero CAs) and a valid CRC.
 *
 * When P2/P4 start generating real keys/CAs, only the contents written here
 * change; the CRC and the firmware contract stay the same.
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

function findPrefix(bytes: Uint8Array): number {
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
		if (match) return i;
	}
	return -1;
}

/**
 * Rewrites every TRUST_BLOCK in the image to the neutral inactive state and
 * fixes its CRC. Returns false when the image has no block (legacy firmware),
 * in which case the image is left untouched.
 *
 * Throws when a block prefix is present but the image is truncated before the
 * reserved array ends: serving a half-block image would brick provisioning.
 */
export function patchInactiveTrustBlock(bytes: Uint8Array): boolean {
	let searchFrom = 0;
	let patched = false;
	for (;;) {
		const relative = findPrefix(bytes.subarray(searchFrom));
		if (relative === -1) break;
		const offset = searchFrom + relative;
		if (offset + TRUST_BLOCK_SIZE > bytes.length) {
			throw new Error(
				`TRUST_BLOCK at 0x${offset.toString(16)} extends past the image (${bytes.length} bytes)`,
			);
		}
		const block = new Uint8Array(TRUST_BLOCK_SIZE);
		block.set(TRUST_BLOCK_PREFIX, 0);
		// trust_seq (offset 8), n_keys (12), n_cas (13) stay zero: inactive.
		const crc = trustCrc32(block, NEUTRAL_RECORD_SIZE - 4);
		new DataView(block.buffer).setUint32(NEUTRAL_RECORD_SIZE - 4, crc, true);
		bytes.set(block, offset);
		patched = true;
		searchFrom = offset + TRUST_BLOCK_SIZE;
		if (searchFrom >= bytes.length) break;
	}
	return patched;
}
