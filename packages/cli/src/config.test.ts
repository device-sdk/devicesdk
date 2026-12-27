import { describe, expect, it } from "vitest";
import {
	type DeviceSDKConfig,
	DeviceSDKConfigSchema,
	DeviceSDKConfigSchemaWithPlaceholderWifi,
	defineConfig,
} from "./config";

describe("DeviceSDKConfigSchema", () => {
	it("should validate a correct config", () => {
		const config = {
			projectId: "my-project",
			devices: {
				"temperature-sensor": {
					className: "TemperatureSensorDevice",
					main: "./devices/temperatureSensor.ts",
					deviceType: "pico-w",
					name: "Temperature Sensor",
					description: "Monitors room temperature",
					wifi: { ssid: "ssid", password: "pass" },
				},
			},
		};
		const result = DeviceSDKConfigSchema.safeParse(config);
		expect(result.success).toBe(true);
	});

	it("should validate config with minimal device properties", () => {
		const config = {
			projectId: "my-project",
			devices: {
				sensor: {
					className: "SensorDevice",
					main: "./devices/sensor.ts",
					deviceType: "pico2-w",
					wifi: { ssid: "ssid", password: "pass" },
				},
			},
		};
		const result = DeviceSDKConfigSchema.safeParse(config);
		expect(result.success).toBe(true);
	});

	it("checks the alerts of a device", () => {
		const parse = (...alerts: Record<string, unknown>[]) =>
			DeviceSDKConfigSchema.safeParse({
				projectId: "my-project",
				devices: {
					shed: {
						className: "Shed",
						main: "./shed.ts",
						deviceType: "pico-w",
						wifi: { ssid: "ssid", password: "pass" },
						alerts,
					},
				},
			});
		const alert = { entity_id: "temp", condition: "above", value: 30 };
		expect(parse().success).toBe(true);
		expect(
			parse({ ...alert, name: "Hot", for_seconds: 300 }, alert).success,
		).toBe(true);
		const issue = (...alerts: Record<string, unknown>[]) =>
			parse(...alerts).error?.issues[0];
		expect(issue({ ...alert, value: "hot" })).toMatchObject({
			path: ["devices", "shed", "alerts", 0, "value"],
			message: expect.stringContaining("needs a number"),
		});
		expect(issue(alert, { ...alert, name: "Again" })?.message).toContain(
			"twice",
		);
		expect(issue({ ...alert, for_minutes: 5 })).toBeDefined();
		expect(issue({ ...alert, condition: "over" })).toBeDefined();
	});

	it("needs a method and a valid range for a Home Assistant number", () => {
		const parse = (fields: Record<string, unknown>) =>
			DeviceSDKConfigSchema.safeParse({
				projectId: "my-project",
				devices: {
					heater: {
						className: "Heater",
						main: "./heater.ts",
						deviceType: "pico-w",
						wifi: { ssid: "ssid", password: "pass" },
						ha: {
							entities: [
								{
									entity_id: "target",
									type: "number",
									name: "Target",
									source: "user",
									...fields,
								},
							],
						},
					},
				},
			});
		expect(parse({ method: "setTarget", min: 5, max: 30 }).success).toBe(true);
		expect(JSON.stringify(parse({}).error?.issues)).toContain(
			"needs the method",
		);
		expect(
			JSON.stringify(parse({ method: "setTarget", min: 100 }).error?.issues),
		).toContain("min must be lower than max");
	});

	it("accepts the transports that the server knows", () => {
		const parse = (transport: string) =>
			DeviceSDKConfigSchema.safeParse({
				projectId: "my-project",
				devices: {
					sensor: {
						className: "SensorDevice",
						main: "./devices/sensor.ts",
						deviceType: "esp32",
						wifi: { ssid: "ssid", password: "pass" },
						transport,
					},
				},
			}).success;
		expect(parse("mqtt")).toBe(true);
		expect(parse("websocket")).toBe(true);
		expect(parse("carrier-pigeon")).toBe(false);
	});

	it("should validate config with esp32 device type", () => {
		const config = {
			projectId: "my-project",
			devices: {
				"esp-sensor": {
					className: "EspDevice",
					main: "./devices/esp.ts",
					deviceType: "esp32",
					wifi: { ssid: "ssid", password: "pass" },
				},
			},
		};
		const result = DeviceSDKConfigSchema.safeParse(config);
		expect(result.success).toBe(true);
	});

	it("should validate config with esp32c61 device type", () => {
		const config = {
			projectId: "my-project",
			devices: {
				"esp-c61-sensor": {
					className: "EspC61Device",
					main: "./devices/espC61.ts",
					deviceType: "esp32c61",
					wifi: { ssid: "ssid", password: "pass" },
				},
			},
		};
		const result = DeviceSDKConfigSchema.safeParse(config);
		expect(result.success).toBe(true);
	});

	it("should validate config with esp32c3 device type", () => {
		const config = {
			projectId: "my-project",
			devices: {
				"esp-c3-sensor": {
					className: "EspC3Device",
					main: "./devices/espC3.ts",
					deviceType: "esp32c3",
					wifi: { ssid: "ssid", password: "pass" },
				},
			},
		};
		const result = DeviceSDKConfigSchema.safeParse(config);
		expect(result.success).toBe(true);
	});

	it("should fail validation for a config with missing projectId", () => {
		const config = {
			devices: {
				"temperature-sensor": {
					main: "./devices/temperatureSensor.ts",
					deviceType: "pico-w",
					wifi: { ssid: "ssid", password: "pass" },
				},
			},
		};
		const result = DeviceSDKConfigSchema.safeParse(config);
		expect(result.success).toBe(false);
	});

	it("should fail validation for a config with missing className or main", () => {
		const config = {
			projectId: "my-project",
			devices: {
				"temperature-sensor": {
					name: "Temperature Sensor",
					deviceType: "pico-w",
					wifi: { ssid: "ssid", password: "pass" },
				},
			},
		};
		const result = DeviceSDKConfigSchema.safeParse(config);
		expect(result.success).toBe(false);
	});

	it("should fail validation for invalid projectId format", () => {
		const config = {
			projectId: "Invalid_Project",
			devices: {},
		};
		const result = DeviceSDKConfigSchema.safeParse(config);
		expect(result.success).toBe(false);
	});

	it("should fail validation for invalid device ids", () => {
		const config = {
			projectId: "my-project",
			devices: {
				"Bad Name": {
					className: "SensorDevice",
					main: "./devices/sensor.ts",
					deviceType: "pico-w",
					wifi: { ssid: "ssid", password: "pass" },
				},
			},
		};
		const result = DeviceSDKConfigSchema.safeParse(config);
		expect(result.success).toBe(false);
		if (!result.success) {
			const messages = result.error.issues.map((i) => i.message).join(" | ");
			expect(messages).toContain('Device id "Bad Name" is invalid');
		}
	});

	it("should fail validation for an empty device id", () => {
		const config = {
			projectId: "my-project",
			devices: {
				"": {
					className: "SensorDevice",
					main: "./devices/sensor.ts",
					deviceType: "pico-w",
					wifi: { ssid: "ssid", password: "pass" },
				},
			},
		};
		const result = DeviceSDKConfigSchema.safeParse(config);
		expect(result.success).toBe(false);
	});

	it("should fail validation for an over-length device id", () => {
		const longId = "a".repeat(33);
		const config = {
			projectId: "my-project",
			devices: {
				[longId]: {
					className: "SensorDevice",
					main: "./devices/sensor.ts",
					deviceType: "pico-w",
					wifi: { ssid: "ssid", password: "pass" },
				},
			},
		};
		const result = DeviceSDKConfigSchema.safeParse(config);
		expect(result.success).toBe(false);
	});

	it("should validate a config with an empty devices object", () => {
		const config = {
			projectId: "my-project",
			devices: {},
		};
		const result = DeviceSDKConfigSchema.safeParse(config);
		expect(result.success).toBe(true);
	});

	it("defineConfig should return the config with main field", () => {
		const config: DeviceSDKConfig = {
			projectId: "my-project",
			devices: {
				sensor: {
					className: "MySensor",
					main: "./devices/sensor.ts",
					deviceType: "pico-w",
					wifi: { ssid: "ssid", password: "pass" },
				},
			},
		};
		const result = defineConfig(config);
		expect(result.devices.sensor.main).toBe("./devices/sensor.ts");
	});

	it("should fail validation when main is omitted", () => {
		const config = {
			projectId: "my-project",
			devices: {
				sensor: {
					className: "SensorDevice",
					deviceType: "pico-w",
					wifi: { ssid: "ssid", password: "pass" },
				},
			},
		};
		const result = DeviceSDKConfigSchema.safeParse(config);
		expect(result.success).toBe(false);
	});

	it("should fail validation when className is a file path instead of an identifier", () => {
		const config = {
			projectId: "my-project",
			devices: {
				sensor: {
					className: "./devices/sensor.ts",
					main: "./devices/sensor.ts",
					deviceType: "pico-w",
					wifi: { ssid: "ssid", password: "pass" },
				},
			},
		};
		const result = DeviceSDKConfigSchema.safeParse(config);
		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.issues[0].message).toContain(
				"'className' must be a valid TypeScript class name",
			);
		}
	});

	it("should fail validation when wifi credentials are still scaffold placeholders", () => {
		const config = {
			projectId: "my-project",
			devices: {
				sensor: {
					className: "SensorDevice",
					main: "./devices/sensor.ts",
					deviceType: "pico-w",
					wifi: { ssid: "YOUR_WIFI_SSID", password: "YOUR_WIFI_PASSWORD" },
				},
			},
		};
		const result = DeviceSDKConfigSchema.safeParse(config);
		expect(result.success).toBe(false);
		if (!result.success) {
			const messages = result.error.issues.map((i) => i.message).join(" | ");
			expect(messages).toContain("scaffold placeholder");
		}
	});

	it("allows scaffold wifi placeholders for offline commands when opted in", () => {
		const config = {
			projectId: "my-project",
			devices: {
				sensor: {
					className: "SensorDevice",
					main: "./devices/sensor.ts",
					deviceType: "pico-w",
					wifi: { ssid: "YOUR_WIFI_SSID", password: "YOUR_WIFI_PASSWORD" },
				},
			},
		};
		const result = DeviceSDKConfigSchemaWithPlaceholderWifi.safeParse(config);
		expect(result.success).toBe(true);
	});

	it("should fail validation with a migration hint when the legacy 'entrypoint' key is present", () => {
		const config = {
			projectId: "my-project",
			devices: {
				sensor: {
					entrypoint: "SensorDevice",
					main: "./devices/sensor.ts",
					deviceType: "pico-w",
					wifi: { ssid: "ssid", password: "pass" },
				},
			},
		};
		const result = DeviceSDKConfigSchema.safeParse(config);
		expect(result.success).toBe(false);
		if (!result.success) {
			const messages = result.error.issues.map((i) => i.message).join(" | ");
			expect(messages).toContain("'entrypoint' was renamed to 'className'");
		}
	});
});
