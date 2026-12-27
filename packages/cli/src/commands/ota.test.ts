import { describe, expect, test } from "vitest";
import { formatOtaOverview, isOtaDowngrade } from "./ota.js";

describe("ota update build guard", () => {
	test("refuses the running build and any lower one", () => {
		expect(isOtaDowngrade(7, 7)).toBe(true);
		expect(isOtaDowngrade(6, 7)).toBe(true);
		expect(isOtaDowngrade(8, 7)).toBe(false);
	});
});

describe("ota project overview", () => {
	const device = {
		device_id: "a",
		state: "up_to_date",
		firmware_version: "1.0.0+0000000001",
		update: null,
		last_attempt: null,
	} as const;

	test("says what would happen to each device", () => {
		expect(
			formatOtaOverview([
				device,
				{
					...device,
					device_id: "long-id",
					state: "update_available",
					update: {
						target: "esp32c61-8mb",
						build: 2,
						version: "1.1.0+0000000002",
						approved: false,
					},
					last_attempt: {
						build: 2,
						status: "rolled_back",
						result_code: null,
					},
				},
				{
					...device,
					state: "updating",
					last_attempt: {
						build: 2,
						status: "downloading",
						result_code: null,
					},
				},
				{ ...device, state: "offline", firmware_version: null },
			]),
		).toEqual([
			"a        1.0.0+0000000001    up to date",
			"long-id  1.0.0+0000000001    update to 1.1.0+0000000002 (not signed yet: devicesdk ota sign esp32c61-8mb) (last attempt rolled back)",
			"a        1.0.0+0000000001    updating to build 2: downloading",
			"a        -                   offline",
		]);
	});
});
