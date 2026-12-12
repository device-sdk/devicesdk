import { beforeEach, describe, expect, it, vi } from "vitest";
import { EXIT } from "../exitCodes.js";
import { setCurrentCommand } from "../output.js";
import testCommand from "./test.js";

const configMock = vi.hoisted(() => ({
	projectId: "demo",
	devices: {
		device: {
			main: "./src/device.ts",
			className: "Device",
			deviceType: "pico-w",
			wifi: { ssid: "s", password: "p" },
		},
	},
}));
const buildDeviceMock = vi.hoisted(() => vi.fn());
const typecheckMock = vi.hoisted(() => vi.fn());
const isolatedMock = vi.hoisted(() => vi.fn());

vi.mock("../utils.js", () => ({
	loadConfig: vi.fn().mockResolvedValue(configMock),
	getConfigDir: vi.fn().mockReturnValue("/project"),
}));
vi.mock("./build.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("./build.js")>()),
	buildDevice: buildDeviceMock,
}));
vi.mock("./dev.js", () => ({ loadDevVars: vi.fn().mockResolvedValue(null) }));
vi.mock("../typecheck.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../typecheck.js")>()),
	runProjectTypecheck: typecheckMock,
}));
vi.mock("./testRunner.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("./testRunner.js")>()),
	harnessModuleUrl: () => "file:///harness.js",
	runDeviceIsolated: isolatedMock,
}));

describe("devicesdk test --json", () => {
	const exitSpy = vi
		.spyOn(process, "exit")
		.mockImplementation((code?: number | string | null): never => {
			throw new Error(`exit:${code ?? 0}`);
		});

	beforeEach(() => {
		vi.clearAllMocks();
		typecheckMock.mockResolvedValue({
			skipped: true,
			reason: "disabled",
			diagnostics: [],
			errorCount: 0,
		});
		buildDeviceMock.mockResolvedValue({
			size: 10,
			outfile: "/project/.devicesdk/build/device.js",
		});
	});

	it("emits a test_failed envelope and exit 7 without printing human output", async () => {
		setCurrentCommand("test");
		isolatedMock.mockResolvedValue({
			ok: true,
			report: {
				errors: [{ step: 0, description: "onDeviceConnect", message: "boom" }],
			},
		});
		const stdout = vi
			.spyOn(process.stdout, "write")
			.mockImplementation(() => true);
		await expect(testCommand("device", { json: true })).rejects.toThrow(
			/exit:7/,
		);
		const envelope = JSON.parse(
			stdout.mock.calls.map((c) => String(c[0])).join(""),
		);
		expect(envelope).toMatchObject({
			ok: false,
			command: "test",
			error: { code: "test_failed" },
			data: { failed: 1 },
		});
		expect(exitSpy).toHaveBeenCalledWith(EXIT.TEST_FAILED);
		stdout.mockRestore();
	});
});
