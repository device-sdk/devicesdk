import { expect, test } from "bun:test";
import {
	OTA_TEST_RESPONSE_DELAY_MAX_MS,
	otaTestResponseDelayMs,
} from "./downloadOta";

test("OTA test response delay is test-only, bounded and ignores invalid values", () => {
	expect(
		otaTestResponseDelayMs({
			NODE_ENV: "production",
			DEVICESDK_OTA_TEST_RESPONSE_DELAY_MS: "5000",
		}),
	).toBe(0);
	expect(
		otaTestResponseDelayMs({
			NODE_ENV: "test",
			DEVICESDK_OTA_TEST_RESPONSE_DELAY_MS: "1500",
		}),
	).toBe(1500);
	expect(
		otaTestResponseDelayMs({
			NODE_ENV: "test",
			DEVICESDK_OTA_TEST_RESPONSE_DELAY_MS: String(
				OTA_TEST_RESPONSE_DELAY_MAX_MS * 5,
			),
		}),
	).toBe(OTA_TEST_RESPONSE_DELAY_MAX_MS);
	for (const value of ["", "0", "-1", "abc", "Infinity"]) {
		expect(
			otaTestResponseDelayMs({
				NODE_ENV: "test",
				DEVICESDK_OTA_TEST_RESPONSE_DELAY_MS: value,
			}),
		).toBe(0);
	}
});
