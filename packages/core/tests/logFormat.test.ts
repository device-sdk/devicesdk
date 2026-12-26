import { describe, expect, test } from "vitest";
import { serializeLogArgs } from "../src/logFormat";

describe("serializeLogArgs", () => {
	test("matches the server's JSON.stringify(args) format", () => {
		expect(serializeLogArgs(["hello"])).toBe('["hello"]');
		expect(serializeLogArgs(["pin", 4, { value: 1 }])).toBe(
			'["pin",4,{"value":1}]',
		);
	});

	test("shows the message of an Error", () => {
		expect(serializeLogArgs(["failed", new TypeError("no pin")])).toBe(
			'["failed","TypeError: no pin"]',
		);
	});

	test("falls back to String() for circular values", () => {
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		expect(serializeLogArgs([circular])).toBe('["[object Object]"]');
	});
});
