import { describe, expect, test } from "bun:test";
import { patchPicoTrustBlock } from "./picoTrustPatch";

function uf2For(data: Uint8Array): Uint8Array {
	const blocks = Math.ceil(data.length / 256);
	const out = new Uint8Array(blocks * 512);
	const view = new DataView(out.buffer);
	for (let b = 0; b < blocks; b++) {
		const base = b * 512;
		view.setUint32(base, 0x0a324655, true);
		view.setUint32(base + 4, 0x9e5d5157, true);
		view.setUint32(base + 12, b * 256, true);
		view.setUint32(base + 16, Math.min(256, data.length - b * 256), true);
		out.set(data.subarray(b * 256, b * 256 + 256), base + 32);
	}
	return out;
}

describe("Pico UF2 CA patch", () => {
	test("writes two CA PEMs into the inert slots", () => {
		const data = new Uint8Array(4096);
		data.set(new TextEncoder().encode("PICO-CA0\n"), 0);
		data.set(new TextEncoder().encode("PICO-CA1\n"), 2048);
		const uf2 = uf2For(data);
		expect(
			patchPicoTrustBlock(uf2, [
				"-----BEGIN CERTIFICATE-----\nA\n-----END CERTIFICATE-----\n",
				"-----BEGIN CERTIFICATE-----\nB\n-----END CERTIFICATE-----\n",
			]),
		).toBe(true);
		const slot0 = uf2.subarray(32, 32 + 64);
		expect(new TextDecoder().decode(slot0)).toContain("BEGIN CERTIFICATE");
		const slot1 = uf2.subarray(8 * 512 + 32, 8 * 512 + 32 + 64);
		expect(new TextDecoder().decode(slot1)).toContain("BEGIN CERTIFICATE");
	});

	test("accepts one CA and zero-fills the standby slot", () => {
		const data = new Uint8Array(4096);
		data.set(new TextEncoder().encode("PICO-CA0\n"), 0);
		data.set(new TextEncoder().encode("PICO-CA1\n"), 2048);
		const uf2 = uf2For(data);
		expect(
			patchPicoTrustBlock(uf2, [
				"-----BEGIN CERTIFICATE-----\nA\n-----END CERTIFICATE-----\n",
			]),
		).toBe(true);
		const slot1 = uf2.subarray(8 * 512 + 32, 8 * 512 + 32 + 8);
		expect(slot1.every((b) => b === 0)).toBe(true);
	});

	test("refuses an image without markers instead of serving it inert", () => {
		const uf2 = uf2For(new Uint8Array(4096));
		expect(() => patchPicoTrustBlock(uf2, ["A"])).toThrow(/marker not found/);
	});

	test("patches slots spanning block boundaries", () => {
		const data = new Uint8Array(8192);
		data.set(new TextEncoder().encode("PICO-CA0\n"), 200);
		data.set(new TextEncoder().encode("PICO-CA1\n"), 4096);
		const uf2 = uf2For(data);
		expect(patchPicoTrustBlock(uf2, ["PEM-A", "PEM-B"])).toBe(true);
	});
});
