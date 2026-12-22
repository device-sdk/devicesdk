import { describe, expect, test } from "vitest";
import {
	MAX_HANDSHAKE_LIMITS_BYTES,
	MAX_HANDSHAKE_TELEMETRY_BYTES,
	parseDeviceHandshake,
} from "../src/handshake.js";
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

	test("accepted fixtures keep limits and telemetry within the shared budgets", () => {
		const enc = new TextEncoder();
		for (const fixture of HANDSHAKE_FIXTURES) {
			const result = parseDeviceHandshake(fixture.payload);
			if (!result.ok) continue;
			expect(
				enc.encode(JSON.stringify(result.matrix.limits)).length,
				fixture.name,
			).toBeLessThanOrEqual(MAX_HANDSHAKE_LIMITS_BYTES);
			if (result.matrix.telemetry !== undefined) {
				expect(
					enc.encode(JSON.stringify(result.matrix.telemetry)).length,
					fixture.name,
				).toBeLessThanOrEqual(MAX_HANDSHAKE_TELEMETRY_BYTES);
			}
		}
	});
});
