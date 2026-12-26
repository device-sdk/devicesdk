import { beforeEach, describe, expect, it, vi } from "vitest";
import { DeviceSDKApiError } from "../api.js";
import { EXIT } from "../exitCodes.js";
import rollback from "./rollback.js";

vi.mock("../credentials.js", () => ({
	requireAuth: vi.fn().mockResolvedValue("test-token"),
}));

const apiMocks = vi.hoisted(() => ({
	listScriptVersions: vi.fn(),
	deployScriptVersion: vi.fn(),
}));

vi.mock("../api.js", async (importOriginal) => {
	const original = await importOriginal<typeof import("../api.js")>();
	return {
		...original,
		listScriptVersions: apiMocks.listScriptVersions,
		deployScriptVersion: apiMocks.deployScriptVersion,
	};
});

vi.mock("../utils.js", () => ({
	loadConfig: vi.fn().mockResolvedValue({
		projectId: "test-project",
		devices: {
			"sensor-1": { main: "./devices/sensor.ts" },
		},
	}),
}));

function version(
	versionId: string,
	createdAt: number,
	isCurrent: boolean,
	message?: string,
) {
	return {
		version_id: versionId,
		message: message ?? null,
		is_current: isCurrent,
		created_at: createdAt,
	};
}

function deployed(versionId: string, overrides: Record<string, unknown> = {}) {
	return {
		version_id: versionId,
		device_id: "sensor-1",
		deployed_at: 4_000,
		device_rebooted: false,
		reboot_reason: "Device not connected",
		...overrides,
	};
}

describe("rollback command", () => {
	const exitSpy = vi
		.spyOn(process, "exit")
		.mockImplementation((code?: number | string | null): never => {
			throw new Error(`exit:${code ?? 0}`);
		});
	const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
	const consoleErrorSpy = vi
		.spyOn(console, "error")
		.mockImplementation(() => {});
	let stdout: string[] = [];
	vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
		stdout.push(String(chunk));
		return true;
	}) as never);

	beforeEach(() => {
		vi.clearAllMocks();
		stdout = [];
	});

	function envelope(): Record<string, unknown> {
		return JSON.parse(stdout.join("").trim()) as Record<string, unknown>;
	}

	it("rolls back to the version created before the current one, even when current is not newest", async () => {
		apiMocks.listScriptVersions.mockResolvedValue([
			version("v3", 3_000, false, "newest but not current"),
			version("v2", 2_000, true, "current"),
			version("v1", 1_000, false, "older"),
		]);
		apiMocks.deployScriptVersion.mockResolvedValue(deployed("v1"));

		await rollback("sensor-1", { json: true });

		expect(apiMocks.listScriptVersions).toHaveBeenCalledWith(
			"test-token",
			"test-project",
			"sensor-1",
		);
		expect(apiMocks.deployScriptVersion).toHaveBeenCalledWith(
			"test-token",
			"test-project",
			"sensor-1",
			"v1",
		);
		const body = envelope();
		expect(body).toMatchObject({
			ok: true,
			data: {
				projectId: "test-project",
				deviceId: "sensor-1",
				versionId: "v1",
				previousVersionId: "v2",
				deployedAt: 4_000,
				deviceRebooted: false,
				rebootReason: "Device not connected",
			},
		});
		expect(typeof body.command).toBe("string");
		expect(exitSpy).not.toHaveBeenCalled();
	});

	it("activates an explicit --version without requiring it to be the previous one", async () => {
		apiMocks.listScriptVersions.mockResolvedValue([
			version("v3", 3_000, true),
			version("v2", 2_000, false),
			version("v1", 1_000, false),
		]);
		apiMocks.deployScriptVersion.mockResolvedValue(
			deployed("v1", {
				device_rebooted: true,
				reboot_reason: "Reboot command sent",
			}),
		);

		await rollback("sensor-1", { version: "v1", json: true });

		expect(apiMocks.deployScriptVersion).toHaveBeenCalledWith(
			"test-token",
			"test-project",
			"sensor-1",
			"v1",
		);
		const body = envelope();
		expect(body).toMatchObject({
			ok: true,
			data: {
				versionId: "v1",
				previousVersionId: "v3",
				deviceRebooted: true,
				rebootReason: "Reboot command sent",
			},
		});
	});

	it("honours --project over devicesdk.ts", async () => {
		apiMocks.listScriptVersions.mockResolvedValue([
			version("v2", 2_000, true),
			version("v1", 1_000, false),
		]);
		apiMocks.deployScriptVersion.mockResolvedValue(deployed("v1"));

		await rollback("sensor-1", { project: "other-project", json: true });

		expect(apiMocks.listScriptVersions).toHaveBeenCalledWith(
			"test-token",
			"other-project",
			"sensor-1",
		);
		expect(apiMocks.deployScriptVersion).toHaveBeenCalledWith(
			"test-token",
			"other-project",
			"sensor-1",
			"v1",
		);
	});

	it("fails with an actionable JSON error when there is no current version", async () => {
		apiMocks.listScriptVersions.mockResolvedValue([
			version("v1", 1_000, false),
		]);

		await expect(rollback("sensor-1", { json: true })).rejects.toThrow(
			/exit:6/,
		);

		expect(exitSpy).toHaveBeenCalledWith(EXIT.DEPLOY_ERROR);
		expect(apiMocks.deployScriptVersion).not.toHaveBeenCalled();
		const body = envelope();
		expect(body).toMatchObject({
			ok: false,
			error: { code: "no_current_version" },
		});
		const error = body.error as { hint?: string; docs?: string };
		expect(error.hint).toContain("devicesdk deploy");
		expect(error.docs).toContain("/cli/deploy/#rollback");
	});

	it("fails with an actionable JSON error when the current version is the oldest", async () => {
		apiMocks.listScriptVersions.mockResolvedValue([
			version("v2", 2_000, false),
			version("v1", 1_000, true),
		]);

		await expect(rollback("sensor-1", { json: true })).rejects.toThrow(
			/exit:6/,
		);

		expect(exitSpy).toHaveBeenCalledWith(EXIT.DEPLOY_ERROR);
		expect(apiMocks.deployScriptVersion).not.toHaveBeenCalled();
		const body = envelope();
		expect(body).toMatchObject({
			ok: false,
			error: { code: "no_previous_version" },
		});
		const error = body.error as { hint?: string; docs?: string };
		expect(error.hint).toContain("--version <id>");
		expect(error.docs).toContain("/cli/deploy/#rollback");
	});

	it("rejects an explicit --version that does not exist for the device", async () => {
		apiMocks.listScriptVersions.mockResolvedValue([
			version("v2", 2_000, true),
			version("v1", 1_000, false),
		]);

		await expect(
			rollback("sensor-1", { version: "missing", json: true }),
		).rejects.toThrow(/exit:6/);

		expect(exitSpy).toHaveBeenCalledWith(EXIT.DEPLOY_ERROR);
		expect(apiMocks.deployScriptVersion).not.toHaveBeenCalled();
		const body = envelope();
		expect(body).toMatchObject({
			ok: false,
			error: { code: "version_not_found" },
		});
		expect((body.error as { hint?: string }).hint).toContain("--version");
	});

	it("prints human-readable output on success", async () => {
		apiMocks.listScriptVersions.mockResolvedValue([
			version("v2", 2_000, true),
			version("v1", 1_000, false),
		]);
		apiMocks.deployScriptVersion.mockResolvedValue(deployed("v1"));

		await rollback("sensor-1", {});

		expect(exitSpy).not.toHaveBeenCalled();
		const output = consoleSpy.mock.calls.flat().join("\n");
		expect(output).toContain("Rolled back sensor-1 to version v1");
		expect(output).toContain("Project: test-project");
		expect(output).toContain("Previous version: v2");
		expect(output).toContain("Device not rebooted: Device not connected");
	});

	it("maps 401 API errors to NOT_AUTHENTICATED and preserves server details", async () => {
		apiMocks.listScriptVersions.mockRejectedValue(
			new DeviceSDKApiError(
				"Session expired",
				401,
				"invalid_token",
				"https://docs.devicesdk.com/errors/invalid_token/",
				undefined,
				"Run devicesdk login.",
			),
		);

		await expect(rollback("sensor-1", { json: true })).rejects.toThrow(
			/exit:3/,
		);

		expect(exitSpy).toHaveBeenCalledWith(EXIT.NOT_AUTHENTICATED);
		const body = envelope();
		expect(body).toMatchObject({
			ok: false,
			error: {
				code: "invalid_token",
				message: "Session expired",
				hint: "Run devicesdk login.",
				docs: "https://docs.devicesdk.com/errors/invalid_token/",
			},
		});
	});

	it("maps a deploy 404 to a not_found error with an actionable hint", async () => {
		apiMocks.listScriptVersions.mockResolvedValue([
			version("v2", 2_000, true),
			version("v1", 1_000, false),
		]);
		apiMocks.deployScriptVersion.mockRejectedValue(
			new DeviceSDKApiError("Version not found", 404),
		);

		await expect(rollback("sensor-1", { json: true })).rejects.toThrow(
			/exit:6/,
		);

		expect(exitSpy).toHaveBeenCalledWith(EXIT.DEPLOY_ERROR);
		const body = envelope();
		expect(body).toMatchObject({
			ok: false,
			error: { code: "not_found", message: "Version not found" },
		});
		const error = body.error as { hint?: string; docs?: string };
		expect(error.hint).toContain("Versions page");
		expect(error.docs).toContain("/cli/deploy/#rollback");
	});

	it("rejects an empty device or --version with CONFIG_INVALID", async () => {
		await expect(rollback("", { json: true })).rejects.toThrow(/exit:2/);
		expect(exitSpy).toHaveBeenCalledWith(EXIT.CONFIG_INVALID);

		vi.clearAllMocks();
		stdout = [];
		await expect(
			rollback("sensor-1", { version: "  ", json: true }),
		).rejects.toThrow(/exit:2/);
		expect(exitSpy).toHaveBeenCalledWith(EXIT.CONFIG_INVALID);
		expect(apiMocks.listScriptVersions).not.toHaveBeenCalled();
	});

	it("rethrows unexpected (non-API) errors", async () => {
		apiMocks.listScriptVersions.mockRejectedValue(new Error("boom"));

		await expect(rollback("sensor-1", { json: true })).rejects.toThrow("boom");
		expect(exitSpy).not.toHaveBeenCalled();
	});

	it("prints human-readable errors with hint and docs when not in JSON mode", async () => {
		apiMocks.listScriptVersions.mockResolvedValue([version("v1", 1_000, true)]);

		await expect(rollback("sensor-1", {})).rejects.toThrow(/exit:6/);

		const output = consoleErrorSpy.mock.calls.flat().join("\n");
		expect(output).toContain('Device "sensor-1" has no version older');
		expect(output).toContain("--version <id>");
		expect(output).toContain(
			"More: https://docs.devicesdk.com/cli/deploy/#rollback",
		);
	});
});
