import { describe, expect, it } from "vitest";
import {
	parseHexBytes,
	readInt16BE,
	readInt16LE,
	readUint16BE,
	readUint16LE,
	toHexByte,
	toHexBytes,
} from "../src/bytes.js";

describe("bytes", () => {
	it("round-trips the wire format", () => {
		expect(toHexBytes([0, 10, 175, 255])).toEqual([
			"0x00",
			"0x0A",
			"0xAF",
			"0xFF",
		]);
		expect([...parseHexBytes(["0x00", "0xa", "0xAF"])]).toEqual([0, 10, 175]);
	});

	it("rejects anything that is not one byte", () => {
		for (const value of [-1, 256, 1.5, Number.NaN]) {
			expect(() => toHexByte(value)).toThrow(RangeError);
		}
		for (const item of ["0xZZ", "0x123", "12", ""]) {
			expect(() => parseHexBytes([item])).toThrow(/Invalid hex byte/);
		}
	});

	it("reads 16-bit integers, also from a subarray", () => {
		const bytes = Uint8Array.from([0, 0xff, 0x38]).subarray(1);
		expect(readUint16BE(bytes)).toBe(0xff38);
		expect(readInt16BE(bytes)).toBe(-200);
		expect(readUint16LE(bytes)).toBe(0x38ff);
		expect(readInt16LE(Uint8Array.from([0, 0x38, 0xff]), 1)).toBe(-200);
		expect(() => readInt16BE(bytes, 1)).toThrow(RangeError);
	});
});
