import fs from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeviceSDKApiError } from "../api.js";
import type { DeviceSDKConfig } from "../config.js";
import { EXIT } from "../exitCodes.js";
import deploy from "./deploy.js";

vi.mock("../credentials.js", () => ({
	requireAuth: vi.fn().mockResolvedValue("test-token"),
}));

const apiMocks = vi.hoisted(() => ({
	getProject: vi.fn(),
	createProject: vi.fn(),
	createDevice: vi.fn(),
	uploadScript: vi.fn(),
	uploadScriptsBatch: vi.fn(),
	getDeviceStatus: vi.fn(),
	upsertDeviceEntities: vi.fn(),
}));

vi.mock("../api.js", async (importOriginal) => {
	const original = await importOriginal<typeof import("../api.js")>();
	return {
		...original,
		getProject: apiMocks.getProject,
		createProject: apiMocks.createProject,
		createDevice: apiMocks.createDevice,
		uploadScript: apiMocks.uploadScript,
		uploadScriptsBatch: apiMocks.uploadScriptsBatch,
		getDeviceStatus: apiMocks.getDeviceStatus,
		upsertDeviceEntities: apiMocks.upsertDeviceEntities,
	};
});

function createSingleDeviceConfig() {
	return {
		projectId: "test-project",
		devices: {
			"sensor-1": {
				main: "./devices/sensor.ts",
				name: "Sensor One",
				description: "A sensor device",
			},
		},
	};
}

function createMultiDeviceConfig() {
	return {
		projectId: "test-project",
		devices: {
			"sensor-1": {
				main: "./devices/sensor.ts",
				name: "Sensor One",
				description: "A sensor device",
			},
			"actuator-1": {
				main: "./devices/actuator.ts",
				name: "Actuator One",
				description: "An actuator device",
				className: "ActuatorOneDevice",
			},
		},
	};
}

vi.mock("../utils.js", () => ({
	loadConfig: vi
		.fn()
		.mockImplementation(() => Promise.resolve(createSingleDeviceConfig())),
	getConfigDir: vi.fn().mockReturnValue("/project"),
}));

const typecheckMock = vi.hoisted(() => vi.fn());
vi.mock("../typecheck.js", async (importOriginal) => {
	const original = await importOriginal<typeof import("../typecheck.js")>();
	return { ...original, runProjectTypecheck: typecheckMock };
});

const buildDeviceMock = vi.hoisted(() => vi.fn());
vi.mock("./build.js", async (importOriginal) => {
	const original = await importOriginal<typeof import("./build.js")>();
	return {
		...original,
		buildDevice: buildDeviceMock,
		// Type generation writes to the (mock) project dir; deploy tests focus
		// on the upload flow.
		generateDeviceTypes: vi.fn().mockResolvedValue(undefined),
	};
});

describe("deploy command", () => {
	const exitSpy = vi
		.spyOn(process, "exit")
		.mockImplementation((code?: number | string | null): never => {
			throw new Error(`exit:${code ?? 0}`);
		});

	const mkdirSpy = vi.spyOn(fs, "mkdir");
	const accessSpy = vi.spyOn(fs, "access");
	const readFileSpy = vi.spyOn(fs, "readFile");

	const defaultUploadScriptResult = {
		version_id: "v1",
		device_id: "sensor-1",
		message: null,
		created_at: 1000000,
		device_rebooted: false,
		reboot_reason: "Script unchanged",
	};

	const defaultBatchUploadResult = {
		status: "success" as const,
		versions: [
			{
				device_id: "sensor-1",
				version_id: "v1",
				status: "created" as const,
				device_rebooted: false,
				reboot_reason: "Script unchanged",
			},
			{
				device_id: "actuator-1",
				version_id: "v2",
				status: "created" as const,
				device_rebooted: false,
				reboot_reason: "Script unchanged",
			},
		],
	};

	beforeEach(() => {
		typecheckMock.mockResolvedValue({
			skipped: true,
			reason: "disabled",
			diagnostics: [],
			errorCount: 0,
		});
		vi.clearAllMocks();
		apiMocks.getProject.mockResolvedValue({});
		apiMocks.createProject.mockResolvedValue({});
		apiMocks.uploadScript.mockResolvedValue(defaultUploadScriptResult);
		apiMocks.uploadScriptsBatch.mockResolvedValue(defaultBatchUploadResult);
		apiMocks.upsertDeviceEntities.mockResolvedValue({ count: 1 });
		apiMocks.getDeviceStatus.mockResolvedValue({
			connected: false,
			connected_since: null,
			last_connected_at: null,
			current_version_id: "existing-version",
		});
		buildDeviceMock.mockResolvedValue({
			size: 1024,
			outfile: "/project/.devicesdk/build/sensor-1.js",
		});
		mkdirSpy.mockImplementation(async () => undefined);
		accessSpy.mockResolvedValue(undefined);
		readFileSpy.mockResolvedValue(
			"const x = 1;" as unknown as Awaited<ReturnType<typeof fs.readFile>>,
		);
	});

	afterEach(() => {});

	it("deploys a single device successfully using uploadScript", async () => {
		await deploy({ device: "sensor-1" });

		expect(apiMocks.uploadScript).toHaveBeenCalledWith(
			"test-token",
			"test-project",
			"sensor-1",
			"const x = 1;",
			undefined,
			undefined,
			[],
		);
		expect(apiMocks.uploadScriptsBatch).not.toHaveBeenCalled();
		expect(exitSpy).not.toHaveBeenCalled();
	});

	it("reports a single-device deploy as updated when the device already has a version", async () => {
		const stdoutSpy = vi
			.spyOn(process.stdout, "write")
			.mockImplementation(() => true);

		await deploy({ device: "sensor-1", json: true });

		const printed = stdoutSpy.mock.calls.map((c) => String(c[0])).join("");
		const parsed = JSON.parse(printed.trim());
		expect(parsed.data.versions[0]).toMatchObject({
			deviceId: "sensor-1",
			status: "updated",
		});
		stdoutSpy.mockRestore();
	});

	it("reports a single-device deploy as created when the device has no version yet", async () => {
		apiMocks.upsertDeviceEntities.mockResolvedValue({ count: 1 });
		apiMocks.getDeviceStatus.mockResolvedValue({
			connected: false,
			connected_since: null,
			last_connected_at: null,
			current_version_id: null,
		});
		const stdoutSpy = vi
			.spyOn(process.stdout, "write")
			.mockImplementation(() => true);

		await deploy({ device: "sensor-1", json: true });

		const printed = stdoutSpy.mock.calls.map((c) => String(c[0])).join("");
		const parsed = JSON.parse(printed.trim());
		expect(parsed.data.versions[0]).toMatchObject({
			deviceId: "sensor-1",
			status: "created",
		});
		stdoutSpy.mockRestore();
	});

	it("creates the device before the upload when it does not exist", async () => {
		apiMocks.getDeviceStatus.mockRejectedValue(
			new DeviceSDKApiError("not found", 404),
		);
		await deploy({ device: "sensor-1" });
		expect(apiMocks.createDevice.mock.calls[0]?.[2]).toBe("sensor-1");
		expect(apiMocks.createDevice.mock.invocationCallOrder[0]).toBeLessThan(
			apiMocks.uploadScript.mock.invocationCallOrder[0],
		);
	});

	it("exits without uploading when the built script exceeds the size limit", async () => {
		buildDeviceMock.mockResolvedValueOnce({
			size: 5 * 1024 * 1024,
			outfile: "/project/.devicesdk/build/sensor-1.js",
		});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(deploy({ device: "sensor-1" })).rejects.toThrowError(/exit:6/);
		expect(exitSpy).toHaveBeenCalledWith(5);
		expect(apiMocks.uploadScript).not.toHaveBeenCalled();
		expect(errorSpy.mock.calls.flat().join("\n")).toContain(
			"exceeds maximum size",
		);
		errorSpy.mockRestore();
	});

	it("exits when config has no devices", async () => {
		const { loadConfig } = await import("../utils.js");
		vi.mocked(loadConfig).mockResolvedValueOnce({
			projectId: "test-project",
			devices: {},
		} as unknown as DeviceSDKConfig);

		await expect(deploy()).rejects.toThrowError(/exit:6/);
		expect(exitSpy).toHaveBeenCalledWith(EXIT.CONFIG_INVALID);
	});

	it("deploys all devices in batch when no device filter is specified", async () => {
		const { loadConfig } = await import("../utils.js");
		vi.mocked(loadConfig).mockResolvedValueOnce(
			createMultiDeviceConfig() as unknown as DeviceSDKConfig,
		);
		buildDeviceMock
			.mockResolvedValueOnce({
				size: 1024,
				outfile: "/project/.devicesdk/build/sensor-1.js",
			})
			.mockResolvedValueOnce({
				size: 512,
				outfile: "/project/.devicesdk/build/actuator-1.js",
			});

		await deploy();

		expect(apiMocks.uploadScriptsBatch).toHaveBeenCalledWith(
			"test-token",
			"test-project",
			expect.objectContaining({
				"sensor-1": expect.objectContaining({ script: "const x = 1;" }),
				"actuator-1": expect.objectContaining({
					script: "const x = 1;",
					entrypoint: "ActuatorOneDevice",
				}),
			}),
			undefined,
		);
		expect(apiMocks.uploadScript).not.toHaveBeenCalled();
		expect(exitSpy).not.toHaveBeenCalled();
	});

	it("on a partial batch failure, still uploads entities for published devices and reports versions", async () => {
		const { loadConfig } = await import("../utils.js");
		const config = createMultiDeviceConfig() as unknown as {
			projectId: string;
			devices: Record<string, Record<string, unknown>>;
		};
		config.devices["sensor-1"] = {
			...config.devices["sensor-1"],
			ha: { entities: [{ entity_id: "sensor.temp" }] },
		};
		config.devices["actuator-1"] = {
			...config.devices["actuator-1"],
			ha: { entities: [{ entity_id: "switch.relay" }] },
		};
		vi.mocked(loadConfig).mockResolvedValueOnce(
			config as unknown as DeviceSDKConfig,
		);
		buildDeviceMock
			.mockResolvedValueOnce({
				size: 1024,
				outfile: "/project/.devicesdk/build/sensor-1.js",
			})
			.mockResolvedValueOnce({
				size: 512,
				outfile: "/project/.devicesdk/build/actuator-1.js",
			});
		apiMocks.uploadScriptsBatch.mockResolvedValueOnce({
			status: "partial" as const,
			versions: [
				{
					device_id: "sensor-1",
					version_id: "v1",
					status: "created" as const,
					device_rebooted: false,
					reboot_reason: "Script unchanged",
				},
				{
					device_id: "actuator-1",
					version_id: "",
					status: "error" as const,
					error: "device offline",
					device_rebooted: false,
					reboot_reason: "",
				},
			],
		});
		const stdoutSpy = vi
			.spyOn(process.stdout, "write")
			.mockImplementation(() => true);

		await expect(deploy({ json: true })).rejects.toThrowError(/exit:6/);

		// Only the device that actually received a version gets entities.
		expect(apiMocks.upsertDeviceEntities).toHaveBeenCalledTimes(1);
		expect(apiMocks.upsertDeviceEntities).toHaveBeenCalledWith(
			"test-token",
			"test-project",
			"sensor-1",
			expect.any(Array),
		);

		const printed = stdoutSpy.mock.calls.map((c) => String(c[0])).join("");
		// process.exit is mocked to throw, so the outer catch emits a second
		// document in tests; find the partial-failure document.
		const parsed = printed
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line))
			.find((doc) => doc.error?.code === "deploy_partial_failure");
		expect(parsed.ok).toBe(false);
		expect(parsed.error.code).toBe("deploy_partial_failure");
		// The published versions are still reported alongside the failure.
		expect(parsed.data.versions).toEqual([
			expect.objectContaining({ deviceId: "sensor-1", versionId: "v1" }),
		]);
		expect(exitSpy).toHaveBeenCalledWith(EXIT.DEPLOY_ERROR);
		stdoutSpy.mockRestore();
	});

	it("creates project when it does not exist", async () => {
		apiMocks.getProject.mockRejectedValueOnce(
			new DeviceSDKApiError("not found", 404),
		);

		await deploy({ device: "sensor-1" });

		expect(apiMocks.createProject).toHaveBeenCalledWith(
			"test-token",
			"test-project",
		);
		expect(exitSpy).not.toHaveBeenCalled();
	});

	it("exits when specified device is not in config", async () => {
		await expect(deploy({ device: "non-existent" })).rejects.toThrowError(
			/exit:6/,
		);
		expect(exitSpy).toHaveBeenCalledWith(EXIT.CONFIG_INVALID);
	});

	it("exits when main file does not exist", async () => {
		accessSpy.mockRejectedValueOnce(new Error("ENOENT: no such file"));

		await expect(deploy({ device: "sensor-1" })).rejects.toThrowError(/exit:6/);
		expect(exitSpy).toHaveBeenCalledWith(5);
	});

	it("exits when build fails", async () => {
		buildDeviceMock.mockRejectedValueOnce(new Error("esbuild error"));

		await expect(deploy({ device: "sensor-1" })).rejects.toThrowError(/exit:6/);
		expect(exitSpy).toHaveBeenCalledWith(5);
	});

	it("exits when createProject fails", async () => {
		apiMocks.getProject.mockRejectedValueOnce(
			new DeviceSDKApiError("not found", 404),
		);
		apiMocks.createProject.mockRejectedValueOnce(
			new DeviceSDKApiError("forbidden", 403),
		);

		await expect(deploy({ device: "sensor-1" })).rejects.toThrowError(/exit:6/);
		expect(exitSpy).toHaveBeenCalledWith(6);
	});

	it("skips upload during dry run", async () => {
		await deploy({ device: "sensor-1", dryRun: true });

		expect(apiMocks.uploadScript).not.toHaveBeenCalled();
		expect(apiMocks.uploadScriptsBatch).not.toHaveBeenCalled();
		expect(exitSpy).not.toHaveBeenCalled();
	});

	it("passes message option to uploadScript", async () => {
		await deploy({ device: "sensor-1", message: "bump version" });

		expect(apiMocks.uploadScript).toHaveBeenCalledWith(
			"test-token",
			"test-project",
			"sensor-1",
			"const x = 1;",
			"bump version",
			undefined,
			[],
		);
	});

	it("sends the alerts of the config, and warns when the server ignores them", async () => {
		const { loadConfig } = await import("../utils.js");
		const alerts = [{ entity_id: "temp", condition: "above", value: 30 }];
		const config = createMultiDeviceConfig() as unknown as {
			devices: Record<string, Record<string, unknown>>;
		};
		config.devices["sensor-1"].alerts = alerts;
		vi.mocked(loadConfig).mockResolvedValue(
			config as unknown as DeviceSDKConfig,
		);
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const [sensor, actuator] = defaultBatchUploadResult.versions;
		apiMocks.uploadScriptsBatch.mockResolvedValueOnce({
			...defaultBatchUploadResult,
			versions: [
				{ ...sensor, alerts: 1 },
				{ ...actuator, alerts: 0 },
			],
		});

		await deploy();
		expect(apiMocks.uploadScriptsBatch.mock.calls[0][2]).toMatchObject({
			"sensor-1": { alerts },
			"actuator-1": { alerts: [] },
		});
		expect(errorSpy).not.toHaveBeenCalled();

		await deploy();
		await deploy({ device: "sensor-1" });
		expect(apiMocks.uploadScript.mock.calls[0][6]).toEqual(alerts);
		const warnings = errorSpy.mock.calls.flat().map(String);
		expect(warnings).toHaveLength(2);
		for (const warning of warnings) {
			expect(warning).toContain("sensor-1: the server is too old");
		}
		errorSpy.mockRestore();
		vi.mocked(loadConfig).mockImplementation(() =>
			Promise.resolve(createSingleDeviceConfig() as unknown as DeviceSDKConfig),
		);
	});

	it("passes message option to uploadScriptsBatch", async () => {
		await deploy({ message: "batch deploy" });

		expect(apiMocks.uploadScriptsBatch).toHaveBeenCalledWith(
			"test-token",
			"test-project",
			expect.any(Object),
			"batch deploy",
		);
	});

	it("exits on non-404 project API error", async () => {
		apiMocks.getProject.mockRejectedValueOnce(
			new DeviceSDKApiError("server error", 500),
		);

		await expect(deploy({ device: "sensor-1" })).rejects.toThrowError(/exit:6/);
		expect(exitSpy).toHaveBeenCalledWith(6);
	});

	it("exits when uploadScript fails", async () => {
		apiMocks.uploadScript.mockRejectedValueOnce(
			new DeviceSDKApiError("upload failed", 500),
		);

		await expect(deploy({ device: "sensor-1" })).rejects.toThrowError(/exit:6/);
		expect(exitSpy).toHaveBeenCalledWith(6);
	});

	it("exits when uploadScriptsBatch fails", async () => {
		const { loadConfig } = await import("../utils.js");
		vi.mocked(loadConfig).mockResolvedValueOnce(
			createMultiDeviceConfig() as unknown as DeviceSDKConfig,
		);
		buildDeviceMock
			.mockResolvedValueOnce({
				size: 1024,
				outfile: "/project/.devicesdk/build/sensor-1.js",
			})
			.mockResolvedValueOnce({
				size: 512,
				outfile: "/project/.devicesdk/build/actuator-1.js",
			});
		apiMocks.uploadScriptsBatch.mockRejectedValueOnce(
			new DeviceSDKApiError("batch upload failed", 500),
		);

		await expect(deploy()).rejects.toThrowError(/exit:6/);
		expect(exitSpy).toHaveBeenCalledWith(6);
	});

	it("exits non-zero when the batch result is partial (per-device errors)", async () => {
		const { loadConfig } = await import("../utils.js");
		vi.mocked(loadConfig).mockResolvedValueOnce(
			createMultiDeviceConfig() as unknown as DeviceSDKConfig,
		);
		buildDeviceMock
			.mockResolvedValueOnce({
				size: 1024,
				outfile: "/project/.devicesdk/build/sensor-1.js",
			})
			.mockResolvedValueOnce({
				size: 512,
				outfile: "/project/.devicesdk/build/actuator-1.js",
			});
		apiMocks.uploadScriptsBatch.mockResolvedValueOnce({
			status: "partial",
			versions: [
				{
					device_id: "sensor-1",
					version_id: "v1",
					status: "created",
					device_rebooted: false,
					reboot_reason: "Script unchanged",
				},
				{
					device_id: "actuator-1",
					version_id: "",
					status: "error",
					error: "Failed to store script for device actuator-1",
					device_rebooted: false,
					reboot_reason: "",
				},
			],
		});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(deploy()).rejects.toThrowError(/exit:6/);
		expect(exitSpy).toHaveBeenCalledWith(6);
		// the failing device's error is surfaced per-device
		const messages = errorSpy.mock.calls.flat().join("\n");
		expect(messages).toContain("actuator-1");
		expect(messages).toContain("Failed to store script");
		// the successful device is not reported as failed
		expect(messages).not.toContain("sensor-1:");
		errorSpy.mockRestore();
	});
	it("fails before uploading when typecheck reports errors", async () => {
		typecheckMock.mockResolvedValueOnce({
			skipped: false,
			errorCount: 1,
			diagnostics: [
				{
					file: "/project/src/device.ts",
					line: 3,
					column: 7,
					code: 2322,
					message: "bad",
				},
			],
		});
		await expect(deploy({ device: "sensor-1" })).rejects.toThrow(/exit:/);
		// The outer catch re-exits as 6 when process.exit is mocked to throw;
		// the first exit is the typecheck BUILD_ERROR, and nothing was uploaded.
		expect(exitSpy).toHaveBeenCalledWith(EXIT.BUILD_ERROR);
		expect(apiMocks.uploadScriptsBatch).not.toHaveBeenCalled();
		expect(apiMocks.uploadScript).not.toHaveBeenCalled();
	});
});
