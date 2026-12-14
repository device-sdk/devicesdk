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

function pristineImage(offset = 128): { bytes: Uint8Array; offset: number } {
	const bytes = new Uint8Array(offset + TRUST_BLOCK_SIZE + 256);
	bytes.set(PREFIX, offset);
	return { bytes, offset };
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
		const { bytes, offset } = pristineImage();
		expect(patchInactiveTrustBlock(bytes)).toBe(true);
		const r = record(bytes, offset);
		expect([...r.magic]).toEqual([0x54, 0x52, 0x53, 0x54]);
		expect(r.version).toBe(1);
		expect(r.flags).toBe(0);
		expect(r.trustSeq).toBe(0);
		expect(r.nKeys).toBe(0);
		expect(r.nCas).toBe(0);
		expect(r.crc).toBe(trustCrc32(bytes.subarray(offset, offset + 16)));
		expect(
			bytes
				.subarray(offset + 20, offset + TRUST_BLOCK_SIZE)
				.every((b) => b === 0),
		).toBe(true);
	});

	test("is idempotent for an already neutralised block", () => {
		const { bytes, offset } = pristineImage();
		expect(patchInactiveTrustBlock(bytes)).toBe(true);
		const first = record(bytes, offset).crc;
		expect(patchInactiveTrustBlock(bytes)).toBe(true);
		expect(record(bytes, offset).crc).toBe(first);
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

	test("rejects a false positive: prefix followed by non-zero unknown data", () => {
		const { bytes, offset } = pristineImage();
		bytes[offset + 100] = 0xaa;
		expect(() => patchInactiveTrustBlock(bytes)).toThrow(
			/refusing to overwrite/,
		);
		expect(bytes[offset + 100]).toBe(0xaa);
	});

	test("rejects two candidate blocks instead of guessing", () => {
		const { bytes, offset } = pristineImage();
		const second = offset + TRUST_BLOCK_SIZE + 32;
		const withTwo = new Uint8Array(second + TRUST_BLOCK_SIZE);
		withTwo.set(bytes, 0);
		withTwo.set(PREFIX, second);
		expect(() => patchInactiveTrustBlock(withTwo)).toThrow(
			/exactly one TRUST_BLOCK/,
		);
	});
});
