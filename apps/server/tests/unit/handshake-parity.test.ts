import { describe, expect, test } from "bun:test";
import {
	type HandshakeRejectionCode,
	parseDeviceHandshake as parseCoreHandshake,
} from "@devicesdk/core";
import { HANDSHAKE_FIXTURES } from "../../../../packages/core/tests/handshake-fixtures";
import { parseDeviceHandshake as parseServerHandshake } from "../../src/foundation/firmwareCapabilities";

/**
 * The server now imports the shared core handshake parser, but this parity
 * suite stays as a regression guard over the 36 canonical fixtures: both the
 * core export and the server's re-export must accept/reject identically with
 * the same code and byte-identical message.
 */

type Expected = true | HandshakeRejectionCode;

describe("handshake validator parity (core vs server)", () => {
	test("the shared table keeps all 36 canonical cases", () => {
		expect(HANDSHAKE_FIXTURES).toHaveLength(36);
	});

	test.each(
		HANDSHAKE_FIXTURES.map((fixture) => [fixture.name, fixture] as const),
	)("%s", (_name, fixture) => {
		const core = parseCoreHandshake(fixture.payload);
		const server = parseServerHandshake(fixture.payload);

		expect(core.ok).toBe(fixture.expected === true);
		expect(server.ok).toBe(fixture.expected === true);

		if (fixture.expected === true) {
			expect(core.ok).toBe(true);
			expect(server.ok).toBe(true);
			if (core.ok && server.ok) {
				expect(core.matrix).toEqual(server.matrix);
			}
			return;
		}

		expect(core.ok).toBe(false);
		expect(server.ok).toBe(false);
		if (!core.ok && !server.ok) {
			expect(core.code).toBe(fixture.expected as Expected);
			expect(server.code).toBe(core.code);
			expect(server.message).toBe(core.message);
			if (fixture.expected === "invalid_handshake") {
				expect(core.message).toStartWith("invalid firmware handshake: reflash");
				expect(core.message).toMatch(
					/(protocol|firmware_version|device_type|capabilities|limits)(\.[A-Za-z0-9_]+)*: /,
				);
			} else {
				expect(core.message).toBe(server.message);
			}
		}
	});
});
