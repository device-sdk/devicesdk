import { describe, expect, test } from "bun:test";
import { stateFromMessage } from "../../src/runtime/logStore";

const entity = (value: unknown, mode: string) =>
	stateFromMessage({
		type: "pin_state_update",
		payload: { pin: 4, mode, value },
	} as Parameters<typeof stateFromMessage>[0])?.entity_id;

describe("stateFromMessage", () => {
	test("a digital read uses the entity of the pin, an analog one its own", () => {
		expect(entity("high", "digital")).toBe("gpio_pin_4");
		expect(entity(1234, "analog")).toBe("gpio_pin_4_analog");
	});

	test("a local rule updates the entity of its output", () => {
		expect(
			stateFromMessage({
				type: "local_rule",
				payload: { rule: 0, pin: 5, state: "high" },
			} as Parameters<typeof stateFromMessage>[0]),
		).toMatchObject({ entity_id: "gpio_pin_5", value: "high" });
	});
});
