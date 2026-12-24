import { beforeEach, describe, expect, it, vi } from "vitest";
import { DeviceSDKApiError } from "../api.js";
import { callCommand, parseArgument, webhookCreate } from "./call.js";

vi.mock("../credentials.js", () => ({
	requireAuth: vi.fn().mockResolvedValue("test-token"),
}));
vi.mock("../utils.js", () => ({
	loadConfig: vi.fn().mockResolvedValue({ projectId: "home", devices: {} }),
}));
const api = vi.hoisted(() => ({
	callDeviceMethod: vi.fn(),
	createWebhook: vi.fn(),
	getApiUrl: vi.fn().mockResolvedValue("https://server:8080"),
}));
vi.mock("../api.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../api.js")>()),
	...api,
}));

describe("call command", () => {
	vi.spyOn(process, "exit").mockImplementation((code): never => {
		throw new Error(`exit:${code}`);
	});
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	let stdout = "";
	vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
		stdout += String(chunk);
		return true;
	}) as never);

	beforeEach(() => {
		vi.clearAllMocks();
		stdout = "";
	});

	it("parses JSON arguments and falls back to strings", () => {
		expect(
			["21.5", "true", '{"a":1}', '"5"', "hello", "007"].map(parseArgument),
		).toEqual([21.5, true, { a: 1 }, "5", "hello", "007"]);
	});

	it("calls the method and prints the value", async () => {
		api.callDeviceMethod.mockResolvedValue({ on: true });
		await callCommand("lamp", "set", ["true", "red"], {});
		expect(api.callDeviceMethod).toHaveBeenCalledWith(
			"test-token",
			"home",
			"lamp",
			"set",
			[true, "red"],
		);
		expect(log.mock.calls[0][0]).toBe('{\n  "on": true\n}');
	});

	it("reports server errors with their code", async () => {
		api.callDeviceMethod.mockRejectedValue(
			new DeviceSDKApiError("no such method", 404, "method_not_found"),
		);
		await expect(
			callCommand("lamp", "ghost", [], { json: true }),
		).rejects.toThrow("exit:6");
		expect(JSON.parse(stdout)).toMatchObject({
			ok: false,
			error: { code: "method_not_found" },
		});
	});

	it("shows a new webhook's full URL and secret", async () => {
		api.createWebhook.mockResolvedValue({
			id: "abc",
			method: "ring",
			path: "/v1/hooks/abc",
			created_at: 1,
			last_used_at: null,
			secret: "shh",
		});
		await webhookCreate("bell", "ring", { json: true });
		expect(JSON.parse(stdout).data).toMatchObject({
			url: "https://server:8080/v1/hooks/abc",
			secret: "shh",
		});
	});
});
