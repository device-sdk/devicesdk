import { describe, expect, test } from "bun:test";
import { DEVICE_TYPES } from "@devicesdk/core";
import {
	deviceTypeForAsset,
	firmwareTargets,
	flashSizeForAsset,
} from "../../src/mcp/resources";

describe("firmware target matrix", () => {
	test("maps sized and legacy assets to the same device type", () => {
		expect(deviceTypeForAsset("esp32-4mb-client.bin")).toBe("esp32");
		expect(deviceTypeForAsset("esp32c3-4mb-client.bin")).toBe("esp32c3");
		expect(deviceTypeForAsset("esp32c61-8mb-client.bin")).toBe("esp32c61");
		expect(deviceTypeForAsset("esp32-client.bin")).toBe("esp32");
		expect(deviceTypeForAsset("esp32c61-8mb-app.bin")).toBeNull();
		expect(deviceTypeForAsset("esp32c61-8mb.json")).toBeNull();
		expect(deviceTypeForAsset("SHA256SUMS")).toBeNull();
	});

	test("extracts the flash size only from sized client assets", () => {
		expect(flashSizeForAsset("esp32-4mb-client.bin")).toBe(4);
		expect(flashSizeForAsset("esp32c61-8mb-client.bin")).toBe(8);
		expect(flashSizeForAsset("esp32-client.bin")).toBeNull();
		expect(flashSizeForAsset("esp32c61-8mb-app.bin")).toBeNull();
	});

	test("lists one row per device type, sized assets winning over legacy", () => {
		const payload = firmwareTargets();
		const types = payload.targets.map((target) => target.device_type).sort();
		expect(types).toEqual([...DEVICE_TYPES].sort());
		const esp32 = payload.targets.find((t) => t.device_type === "esp32");
		expect(esp32?.image_asset).toBe("esp32-4mb-client.bin");
		expect(esp32?.flash_size_mb).toBe(4);
		expect(esp32?.ota).toBe(true);
		const c61 = payload.targets.find((t) => t.device_type === "esp32c61");
		expect(c61?.flash_size_mb).toBe(8);
		expect(c61?.ota).toBe(true);
		const pico = payload.targets.find((t) => t.device_type === "pico2-w");
		expect(pico?.image_asset).toBe("devicesdk-pico2-w-client.uf2");
		expect(pico?.flash_size_mb).toBeUndefined();
		expect(pico?.ota).toBe(true);
	});
});
