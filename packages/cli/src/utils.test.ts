import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXIT } from "./exitCodes";
import { getConfigDir, loadConfig } from "./utils";

describe("getConfigDir", () => {
	const originalEnv = process.env.DEVICESDK_CONFIG;

	beforeEach(() => {
		delete process.env.DEVICESDK_CONFIG;
	});

	afterEach(() => {
		if (originalEnv !== undefined) {
			process.env.DEVICESDK_CONFIG = originalEnv;
		} else {
			delete process.env.DEVICESDK_CONFIG;
		}
	});

	it("should return dirname when configPath ends with .ts", () => {
		const configPath = "/some/project/devicesdk.ts";
		const result = getConfigDir(configPath);
		expect(result).toBe("/some/project");
	});

	it("should return the resolved path when configPath is a directory", () => {
		const configPath = "/some/project";
		const result = getConfigDir(configPath);
		expect(result).toBe("/some/project");
	});

	it("should use DEVICESDK_CONFIG env var when no configPath is provided", () => {
		process.env.DEVICESDK_CONFIG = "/env/path/devicesdk.ts";
		const result = getConfigDir();
		expect(result).toBe("/env/path");
	});

	it("should use DEVICESDK_CONFIG env var directory when it does not end with .ts", () => {
		process.env.DEVICESDK_CONFIG = "/env/project";
		const result = getConfigDir();
		expect(result).toBe("/env/project");
	});

	it("should fall back to cwd when no configPath and no env var", () => {
		const result = getConfigDir();
		expect(result).toBe(process.cwd());
	});

	it("should prefer explicit configPath over DEVICESDK_CONFIG env var", () => {
		process.env.DEVICESDK_CONFIG = "/env/path/devicesdk.ts";
		const result = getConfigDir("/explicit/devicesdk.ts");
		expect(result).toBe("/explicit");
	});

	it("should resolve a relative .ts configPath against cwd", () => {
		const result = getConfigDir("myproject/devicesdk.ts");
		expect(result).toBe(path.resolve(process.cwd(), "myproject"));
	});

	it("should resolve a relative directory configPath against cwd", () => {
		const result = getConfigDir("myproject");
		expect(result).toBe(path.resolve(process.cwd(), "myproject"));
	});

	describe("parent-walk discovery", () => {
		const originalCwd = process.cwd();
		let tmpRoot: string;

		beforeEach(async () => {
			tmpRoot = await fs.mkdtemp(
				path.join(os.tmpdir(), "devicesdk-utils-test-"),
			);
		});

		afterEach(async () => {
			process.chdir(originalCwd);
			await fs.rm(tmpRoot, { recursive: true, force: true });
		});

		it("walks up from a sub-directory to find devicesdk.ts", async () => {
			const projectDir = path.join(tmpRoot, "project");
			const subDir = path.join(projectDir, "src", "deep");
			await fs.mkdir(subDir, { recursive: true });
			await fs.writeFile(path.join(projectDir, "devicesdk.ts"), "// test");

			process.chdir(subDir);
			expect(getConfigDir()).toBe(await fs.realpath(projectDir));
		});

		it("falls back to cwd when no devicesdk.ts is found", async () => {
			const lonelyDir = path.join(tmpRoot, "no-config");
			await fs.mkdir(lonelyDir, { recursive: true });
			process.chdir(lonelyDir);
			expect(getConfigDir()).toBe(await fs.realpath(lonelyDir));
		});

		it("does not walk up when --config / DEVICESDK_CONFIG is set", async () => {
			const explicit = path.join(tmpRoot, "explicit", "devicesdk.ts");
			await fs.mkdir(path.dirname(explicit), { recursive: true });
			await fs.writeFile(explicit, "// test");

			const cwdDir = path.join(tmpRoot, "elsewhere");
			await fs.mkdir(cwdDir, { recursive: true });
			process.chdir(cwdDir);

			expect(getConfigDir(explicit)).toBe(path.dirname(explicit));
		});

		it("stops walking at a foreign-project boundary (.git)", async () => {
			// tmpRoot/devicesdk.ts (would match if walk continued - must NOT)
			// tmpRoot/foreign-repo/.git (boundary)
			// tmpRoot/foreign-repo/sub (cwd)
			await fs.writeFile(path.join(tmpRoot, "devicesdk.ts"), "// stray");
			const foreignRepo = path.join(tmpRoot, "foreign-repo");
			const subDir = path.join(foreignRepo, "sub");
			await fs.mkdir(subDir, { recursive: true });
			await fs.mkdir(path.join(foreignRepo, ".git"));

			process.chdir(subDir);
			// No devicesdk.ts inside the boundary → fall back to cwd, not the stray.
			expect(getConfigDir()).toBe(await fs.realpath(subDir));
		});

		it("stops walking at a foreign-project boundary (package.json)", async () => {
			await fs.writeFile(path.join(tmpRoot, "devicesdk.ts"), "// stray");
			const foreignRepo = path.join(tmpRoot, "foreign-repo");
			const subDir = path.join(foreignRepo, "sub");
			await fs.mkdir(subDir, { recursive: true });
			await fs.writeFile(path.join(foreignRepo, "package.json"), "{}");

			process.chdir(subDir);
			expect(getConfigDir()).toBe(await fs.realpath(subDir));
		});

		it("still finds devicesdk.ts at a level that also has package.json", async () => {
			// Typical real-world layout - co-located devicesdk.ts and package.json.
			const projectDir = path.join(tmpRoot, "project");
			const subDir = path.join(projectDir, "src");
			await fs.mkdir(subDir, { recursive: true });
			await fs.writeFile(path.join(projectDir, "devicesdk.ts"), "// test");
			await fs.writeFile(path.join(projectDir, "package.json"), "{}");

			process.chdir(subDir);
			expect(getConfigDir()).toBe(await fs.realpath(projectDir));
		});
	});
});

describe("loadConfig", () => {
	it("allows scaffold wifi placeholders only when opted in for offline commands", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "devicesdk-config-"));
		const configPath = path.join(dir, "devicesdk.ts");
		await fs.writeFile(
			configPath,
			`export default {
				projectId: "demo",
				devices: {
					device: {
						className: "Device",
						main: "./src/device.ts",
						deviceType: "pico-w",
						wifi: { ssid: "YOUR_WIFI_SSID", password: "YOUR_WIFI_PASSWORD" },
					},
				},
			};`,
		);
		try {
			const config = await loadConfig(configPath, {
				allowScaffoldWifi: true,
			});
			expect(config.devices.device.wifi.ssid).toBe("YOUR_WIFI_SSID");
			expect(config.devices.device.wifi.password).toBe("YOUR_WIFI_PASSWORD");
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});

	it("rejects scaffold wifi placeholders by default", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "devicesdk-config-"));
		const configPath = path.join(dir, "devicesdk.ts");
		await fs.writeFile(
			configPath,
			`export default {
				projectId: "demo",
				devices: {
					device: {
						className: "Device",
						main: "./src/device.ts",
						deviceType: "pico-w",
						wifi: { ssid: "YOUR_WIFI_SSID", password: "YOUR_WIFI_PASSWORD" },
					},
				},
			};`,
		);
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation((code?: number | string | null): never => {
				throw new Error(`exit:${code ?? 0}`);
			});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			await expect(loadConfig(configPath)).rejects.toThrow(/exit:4/);
			expect(exitSpy).toHaveBeenCalledWith(EXIT.CONFIG_LOAD_FAILED);
			const output = errorSpy.mock.calls.flat().join("\n");
			expect(output).toContain("scaffold placeholder");
		} finally {
			exitSpy.mockRestore();
			errorSpy.mockRestore();
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
});
