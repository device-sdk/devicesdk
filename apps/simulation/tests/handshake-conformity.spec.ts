import { parseDeviceHandshake } from "@devicesdk/core";
import { describe, expect, it } from "vitest";
import { HANDSHAKE_FIXTURES } from "../../../packages/core/tests/handshake-fixtures";
import { parseSimulatorHandshake } from "../src/lib/handshake";

describe("device handshake conformance (simulation)", () => {
	it.each(
		HANDSHAKE_FIXTURES.map((fixture) => [fixture.name, fixture] as const),
	)("%s", (_name, fixture) => {
		const core = parseDeviceHandshake(fixture.payload);
		const simulation = parseSimulatorHandshake(fixture.payload);

		expect(simulation).toEqual(core);
		if (fixture.expected === true) {
			expect(simulation.ok).toBe(true);
			return;
		}

		expect(simulation.ok).toBe(false);
		if (simulation.ok) throw new Error("expected rejection");
		expect(simulation.code).toBe(fixture.expected);
	});
});
