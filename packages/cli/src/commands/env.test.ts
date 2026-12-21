import { beforeEach, describe, expect, it, vi } from "vitest";
import { DeviceSDKApiError } from "../api.js";
import { EXIT } from "../exitCodes.js";
import { envList, envSet, envUnset } from "./env.js";

vi.mock("../credentials.js", () => ({
	requireAuth: vi.fn().mockResolvedValue("test-token"),
}));

const apiMocks = vi.hoisted(() => ({
	deleteEnvVar: vi.fn(),
	listEnvVars: vi.fn(),
	setEnvVars: vi.fn(),
}));

vi.mock("../api.js", async (importOriginal) => {
	const original = await importOriginal<typeof import("../api.js")>();
	return {
		...original,
		deleteEnvVar: apiMocks.deleteEnvVar,
		listEnvVars: apiMocks.listEnvVars,
		setEnvVars: apiMocks.setEnvVars,
	};
});

vi.mock("../utils.js", () => ({
	loadConfig: vi.fn().mockResolvedValue({ projectId: "test-project" }),
}));

describe("env commands", () => {
	const exitSpy = vi
		.spyOn(process, "exit")
		.mockImplementation((code?: number | string | null): never => {
			throw new Error(`exit:${code ?? 0}`);
		});
	const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
	const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
	let stdout: string[] = [];
	vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
		stdout.push(String(chunk));
		return true;
	}) as never);

	beforeEach(() => {
		vi.clearAllMocks();
		stdout = [];
		delete process.env.DEVICESDK_OUTPUT;
		apiMocks.listEnvVars.mockResolvedValue([]);
		apiMocks.setEnvVars.mockResolvedValue({
			count: 1,
			keys: ["API_KEY"],
			secret_keys: [],
		});
	});

	function envelope(): Record<string, unknown> {
		return JSON.parse(stdout.join("").trim()) as Record<string, unknown>;
	}

	it("omits the secret flag when neither --secret nor --no-secret is set", async () => {
		await envSet(["API_KEY=abc123"], { project: "proj", json: true });

		expect(apiMocks.setEnvVars).toHaveBeenCalledWith(
			"test-token",
			"proj",
			{ API_KEY: "abc123" },
			{ secret: undefined },
		);
		const body = envelope();
		expect(body).toMatchObject({
			ok: true,
			data: {
				projectId: "proj",
				count: 1,
				keys: ["API_KEY"],
				secretKeys: [],
			},
		});
		expect(stdout.join("")).not.toContain("abc123");
	});

	it("passes secret=true for --secret and reports secretKeys without values", async () => {
		apiMocks.setEnvVars.mockResolvedValue({
			count: 2,
			keys: ["API_KEY", "REGION"],
			secret_keys: ["API_KEY", "REGION"],
		});

		await envSet(["API_KEY=super-secret", "REGION=eu-west"], {
			project: "proj",
			secret: true,
			json: true,
		});

		expect(apiMocks.setEnvVars).toHaveBeenCalledWith(
			"test-token",
			"proj",
			{ API_KEY: "super-secret", REGION: "eu-west" },
			{ secret: true },
		);
		const body = envelope();
		expect(body).toMatchObject({
			ok: true,
			data: {
				count: 2,
				keys: ["API_KEY", "REGION"],
				secretKeys: ["API_KEY", "REGION"],
			},
		});
		const output = stdout.join("");
		expect(output).not.toContain("super-secret");
		expect(output).not.toContain("eu-west");
	});

	it("passes secret=false for --no-secret", async () => {
		await envSet(["API_KEY=plain"], {
			project: "proj",
			secret: false,
			json: true,
		});

		expect(apiMocks.setEnvVars).toHaveBeenCalledWith(
			"test-token",
			"proj",
			{ API_KEY: "plain" },
			{ secret: false },
		);
	});

	it("prints which keys were marked secret in human output", async () => {
		apiMocks.setEnvVars.mockResolvedValue({
			count: 2,
			keys: ["API_KEY", "REGION"],
			secret_keys: ["API_KEY"],
		});

		await envSet(["API_KEY=hidden", "REGION=eu-west"], {
			project: "proj",
			secret: true,
		});

		const output = logSpy.mock.calls.flat().join("\n");
		expect(output).toContain('Set 2 env vars for project "proj"');
		expect(output).toContain("1 secret: API_KEY");
		expect(output).not.toContain("hidden");
		expect(output).not.toContain("eu-west");
	});

	it("fails with exit 1 and a JSON error when both secret flags are present", async () => {
		await expect(
			envSet(["API_KEY=abc123"], {
				project: "proj",
				secret: true,
				secretConflict: true,
				json: true,
			}),
		).rejects.toThrow(/exit:1/);

		expect(exitSpy).toHaveBeenCalledWith(EXIT.GENERIC);
		expect(apiMocks.setEnvVars).not.toHaveBeenCalled();
		expect(envelope()).toMatchObject({
			ok: false,
			error: {
				code: "conflicting_secret_flags",
				message: "Cannot use --secret and --no-secret together.",
			},
		});
	});

	it("reports the secret state as unknown when the server omits secret_keys", async () => {
		apiMocks.setEnvVars.mockResolvedValue({
			count: 1,
			keys: ["API_KEY"],
		});

		await envSet(["API_KEY=hidden"], {
			project: "proj",
			secret: true,
			json: true,
		});

		expect(envelope()).toMatchObject({
			ok: true,
			data: {
				projectId: "proj",
				count: 1,
				keys: ["API_KEY"],
				secretKeys: null,
			},
		});
	});

	it("says the secret state is unknown in human output when secret_keys is missing", async () => {
		apiMocks.setEnvVars.mockResolvedValue({
			count: 1,
			keys: ["API_KEY"],
		});

		await envSet(["API_KEY=hidden"], { project: "proj", secret: true });

		const output = logSpy.mock.calls.flat().join("\n");
		expect(output).toContain("secret state unknown");
		expect(output).not.toContain("0 secret");
		expect(output).not.toContain("hidden");
	});

	it("does not echo a mistyped argument in the invalid-pair error", async () => {
		await expect(
			envSet(["mistyped-secret-value"], { project: "proj", json: true }),
		).rejects.toThrow(/exit:1/);

		expect(apiMocks.setEnvVars).not.toHaveBeenCalled();
		const output = stdout.join("");
		expect(output).toContain("invalid_pair_format");
		expect(output).toContain("Expected KEY=VALUE");
		expect(output).not.toContain("mistyped-secret-value");
	});

	it("does not echo a value in invalid-key errors", async () => {
		await expect(
			envSet(["bad-key=top-secret-value"], { project: "proj" }),
		).rejects.toThrow(/exit:1/);

		expect(errorSpy.mock.calls.flat().join("\n")).not.toContain(
			"top-secret-value",
		);
	});

	it("maps 404 project errors on env set without printing values", async () => {
		apiMocks.setEnvVars.mockRejectedValue(
			new DeviceSDKApiError("Project not found", 404),
		);

		await expect(
			envSet(["API_KEY=hidden-value"], { project: "missing", json: true }),
		).rejects.toThrow(/exit:1/);

		const output = stdout.join("");
		expect(envelope()).toMatchObject({
			ok: false,
			error: { code: "command_failed", message: "Project not found" },
		});
		expect(output).not.toContain("hidden-value");
	});

	it("env list --json includes secret flags and never values", async () => {
		apiMocks.listEnvVars.mockResolvedValue([
			{ key: "API_KEY", updated_at: 1_700_000_000_000, secret: true },
			{ key: "REGION", updated_at: 1_700_000_000_000, secret: false },
		]);

		await envList({ project: "proj", json: true });

		expect(apiMocks.listEnvVars).toHaveBeenCalledWith("test-token", "proj");
		expect(envelope()).toMatchObject({
			ok: true,
			data: {
				projectId: "proj",
				vars: [
					{
						key: "API_KEY",
						updatedAt: 1_700_000_000_000,
						secret: true,
					},
					{
						key: "REGION",
						updatedAt: 1_700_000_000_000,
						secret: false,
					},
				],
			},
		});
	});

	it("env list human output shows the SECRET column", async () => {
		apiMocks.listEnvVars.mockResolvedValue([
			{ key: "API_KEY", updated_at: 1_700_000_000_000, secret: true },
			{ key: "REGION", updated_at: 1_700_000_000_000, secret: false },
		]);

		await envList({ project: "proj" });

		const output = logSpy.mock.calls.flat().join("\n");
		expect(output).toContain("SECRET");
		expect(output).toMatch(/API_KEY\s+yes\s+2023-11-14 22:13:20/);
		expect(output).toMatch(/REGION\s+no\s+2023-11-14 22:13:20/);
	});

	it("env unset still reports deletion", async () => {
		apiMocks.deleteEnvVar.mockResolvedValue({ deleted: true, key: "OLD" });

		await envUnset("OLD", { project: "proj", json: true });

		expect(apiMocks.deleteEnvVar).toHaveBeenCalledWith(
			"test-token",
			"proj",
			"OLD",
		);
		expect(envelope()).toMatchObject({
			ok: true,
			data: { projectId: "proj", key: "OLD", deleted: true },
		});
	});
});
