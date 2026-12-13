import { describe, expect, test } from "bun:test";
import {
	patchInactiveTrustBlock,
	TRUST_BLOCK_SIZE,
	TRUST_BLOCK_VERSION,
	trustCrc32,
} from "./trustBlock";

const PREFIX = new Uint8Array([
	0x54,
	0x52,
	0x53,
	0x54,
	TRUST_BLOCK_VERSION,
	0,
	0,
	0,
]);

function imageWithBlock(offset = 64, size = 256): Uint8Array {
	const bytes = new Uint8Array(offset + TRUST_BLOCK_SIZE + size);
	bytes.set(PREFIX, offset);
	// A stale nonzero trust state and CRC must be overwritten.
	bytes[offset + 8] = 9; // trust_seq
	bytes[offset + 12] = 2; // n_keys
	bytes[offset + 13] = 3; // n_cas
	bytes.fill(0xaa, offset + 16, offset + 32);
	return bytes;
}

function record(bytes: Uint8Array, offset: number) {
	const view = new DataView(bytes.buffer, bytes.byteOffset);
	return {
		magic: bytes.subarray(offset, offset + 4),
		version: bytes[offset + 4],
		flags: bytes[offset + 5],
		trustSeq: view.getUint32(offset + 8, true),
		nKeys: bytes[offset + 12],
		nCas: bytes[offset + 13],
		crc: view.getUint32(offset + 16, true),
	};
}

describe("TRUST_BLOCK patching", () => {
	test("computes the standard CRC32 vector", () => {
		expect(trustCrc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
	});

	test("writes a neutral inactive block with a valid CRC", () => {
		const bytes = imageWithBlock(128);
		expect(patchInactiveTrustBlock(bytes)).toBe(true);
		const r = record(bytes, 128);
		expect([...r.magic]).toEqual([0x54, 0x52, 0x53, 0x54]);
		expect(r.version).toBe(1);
		expect(r.flags).toBe(0);
		expect(r.trustSeq).toBe(0);
		expect(r.nKeys).toBe(0);
		expect(r.nCas).toBe(0);
		expect(r.crc).toBe(trustCrc32(bytes.subarray(128, 128 + 16)));
		// The rest of the fixed array is zeroed so no stale DER survives.
		expect(
			bytes.subarray(128 + 20, 128 + TRUST_BLOCK_SIZE).every((b) => b === 0),
		).toBe(true);
	});

	test("leaves legacy images without a block untouched", () => {
		const bytes = new Uint8Array([0xe9, 0x01, 0x02, 0x03]);
		expect(patchInactiveTrustBlock(bytes)).toBe(false);
		expect([...bytes]).toEqual([0xe9, 0x01, 0x02, 0x03]);
	});

	test("rejects a truncated block instead of serving it", () => {
		const bytes = new Uint8Array(64);
		bytes.set(PREFIX, 32);
		expect(() => patchInactiveTrustBlock(bytes)).toThrow(
			/extends past the image/,
		);
	});

	test("patches every block in the image", () => {
		const first = imageWithBlock(0);
		const secondOffset = first.length + 16;
		const bytes = new Uint8Array(secondOffset + TRUST_BLOCK_SIZE);
		bytes.set(first, 0);
		bytes.set(PREFIX, secondOffset);
		expect(patchInactiveTrustBlock(bytes)).toBe(true);
		expect(record(bytes, 0).trustSeq).toBe(0);
		expect(record(bytes, secondOffset).trustSeq).toBe(0);
	});
});
