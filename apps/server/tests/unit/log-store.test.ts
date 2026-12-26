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
});
