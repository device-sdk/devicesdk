import { describe, expect, test } from "bun:test";
import { DEVICE_COMMAND_TYPES } from "@devicesdk/core";
import { z } from "zod";
import { VALID_COMMAND_TYPES as REST_COMMAND_TYPES } from "../../src/endpoints/devices/sendCommand";
import { COMMAND_TYPES as MCP_COMMAND_TYPES } from "../../src/mcp/tools";

/**
 * The REST schema, the MCP tool schema and the platform command list must be
 * one set. They used to be three hand-maintained copies; deriving them from
 * @devicesdk/core is only safe while this test holds.
 */
describe("command type lists", () => {
	test("REST validation uses the core list", () => {
		expect(REST_COMMAND_TYPES).toBe(DEVICE_COMMAND_TYPES);
		expect(z.enum(REST_COMMAND_TYPES).options).toEqual([
			...DEVICE_COMMAND_TYPES,
		]);
	});

	test("MCP tool enum uses the core list", () => {
		expect(MCP_COMMAND_TYPES).toBe(DEVICE_COMMAND_TYPES);
		expect(z.enum(MCP_COMMAND_TYPES).options).toEqual([
			...DEVICE_COMMAND_TYPES,
		]);
	});

	test("core list has no duplicates and covers set_pin_config once", () => {
		expect(new Set(DEVICE_COMMAND_TYPES).size).toBe(
			DEVICE_COMMAND_TYPES.length,
		);
		expect(
			DEVICE_COMMAND_TYPES.filter((t) => t === "set_pin_config"),
		).toHaveLength(1);
	});
});
