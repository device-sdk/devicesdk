import { describe, expect, test } from "vitest";
import { isOtaDowngrade } from "./ota.js";

describe("ota update build guard", () => {
	test("refuses the running build and any lower one", () => {
		expect(isOtaDowngrade(7, 7)).toBe(true);
		expect(isOtaDowngrade(6, 7)).toBe(true);
		expect(isOtaDowngrade(8, 7)).toBe(false);
	});
});
