import { expect, test } from "bun:test";
import { wifiSetupNetwork, wifiSetupPassword } from "./wifiSetup";

// The same vector is checked by firmware/esp32/test/unit/test_portal_form.cpp.
test("derives the password the firmware derives", () => {
	expect(wifiSetupPassword("0123456789abcdef0123456789abcdef")).toBe(
		"4q9t9vfz8z",
	);
});

test("network names fit the 32 bytes Wi-Fi allows", () => {
	expect(wifiSetupNetwork("kitchen")).toBe("DeviceSDK-kitchen");
	expect(wifiSetupNetwork("a".repeat(36))).toHaveLength(32);
});
