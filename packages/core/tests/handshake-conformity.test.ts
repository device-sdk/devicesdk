import { describe, expect, test } from "vitest";
import { parseDeviceHandshake } from "../src/handshake.js";
import { HANDSHAKE_FIXTURES } from "./handshake-fixtures.js";

describe("device handshake conformance (core)", () => {
	test.each(
		HANDSHAKE_FIXTURES.map((fixture) => [fixture.name, fixture] as const),
	)("%s", (_name, fixture) => {
		const result = parseDeviceHandshake(fixture.payload);

		if (fixture.expected === true) {
			expect(result.ok).toBe(true);
			return;
		}

		expect(result.ok).toBe(false);
		if (result.ok) throw new Error("expected rejection");
		expect(result.code).toBe(fixture.expected);
	});
});
