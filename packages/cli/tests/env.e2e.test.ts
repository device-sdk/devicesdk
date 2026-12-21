import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const cliDir = resolve(here, "..");
const repoRoot = resolve(cliDir, "../..");
const bun = process.env.BUN_BINARY ?? "bun";
const PROJECT = "env-cli-e2e";

let port = 0;
let apiUrl = "";

async function getFreePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createNetServer();
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const freePort =
				typeof address === "object" && address ? address.port : 0;
			server.close((error) => {
				if (error) reject(error);
				else resolve(freePort);
			});
		});
	});
}

interface Child {
	stop: () => Promise<void>;
}

async function waitForHealth(): Promise<void> {
	const deadline = Date.now() + 30_000;
	while (Date.now() < deadline) {
		try {
			await httpJson("GET", "/health");
			return;
		} catch {
			await new Promise((resolve) => setTimeout(resolve, 150));
		}
	}
	throw new Error("server did not become healthy");
}

function httpJson(
	method: string,
	path: string,
	body?: unknown,
	token?: string,
): Promise<{
	data: unknown;
	text: string;
	headers: import("node:http").IncomingHttpHeaders;
}> {
	return new Promise((resolve, reject) => {
		const payload = body === undefined ? undefined : JSON.stringify(body);
		const req = httpRequest(
			{
				host: "127.0.0.1",
				port,
				path,
				method,
				headers: {
					"Content-Type": "application/json",
					...(token ? { Authorization: `Bearer ${token}` } : {}),
					...(payload
						? { "Content-Length": String(Buffer.byteLength(payload)) }
						: {}),
				},
			},
			(res) => {
				const chunks: Buffer[] = [];
				res.on("data", (chunk) => chunks.push(chunk as Buffer));
				res.on("end", () => {
					const text = Buffer.concat(chunks).toString("utf-8");
					if (!res.statusCode || res.statusCode >= 400) {
						reject(new Error(`${res.statusCode}: ${text}`));
						return;
					}
					resolve({
						data: text ? JSON.parse(text) : null,
						text,
						headers: res.headers,
					});
				});
			},
		);
		req.on("error", reject);
		if (payload) req.write(payload);
		req.end();
	});
}

async function startServer(dataDir: string): Promise<Child> {
	const { spawn } = await import("node:child_process");
	const child = spawn(bun, ["run", "src/server.ts"], {
		cwd: join(repoRoot, "apps/server"),
		env: {
			...process.env,
			DATA_DIR: dataDir,
			PORT: String(port),
			ENV: "local",
			TLS_ENABLED: "0",
			DEVICESDK_ALLOW_PLAINTEXT: "1",
			MDNS_ENABLED: "0",
		},
		stdio: ["ignore", "ignore", "pipe"],
	});
	let stderr = "";
	child.stderr?.on("data", (chunk) => {
		stderr += String(chunk);
	});
	try {
		await waitForHealth();
	} catch (error) {
		child.kill("SIGKILL");
		throw new Error(`${String(error)}\n${stderr}`);
	}
	return {
		stop: async () => {
			if (child.exitCode !== null) return;
			child.kill("SIGTERM");
			await new Promise((resolve) => child.once("exit", resolve));
		},
	};
}

async function runCli(home: string, token: string, args: string[]) {
	try {
		const { stdout, stderr } = await execFileAsync(
			process.execPath,
			["--import", "tsx", "src/index.ts", ...args],
			{
				cwd: cliDir,
				env: {
					...process.env,
					HOME: home,
					DEVICESDK_API_URL: apiUrl,
					DEVICESDK_TOKEN: token,
				},
				timeout: 20_000,
			},
		);
		return { code: 0, stdout, stderr };
	} catch (error) {
		const err = error as { code?: number; stdout?: string; stderr?: string };
		return {
			code: err.code ?? 1,
			stdout: err.stdout ?? "",
			stderr: err.stderr ?? "",
		};
	}
}

function parseEnvelope(result: {
	code: number;
	stdout: string;
	stderr: string;
}) {
	if (result.code !== 0) {
		throw new Error(`CLI failed (${result.code}): ${result.stderr}`);
	}
	return JSON.parse(result.stdout.trim()) as {
		ok: boolean;
		command: string;
		data: Record<string, unknown>;
	};
}

describe("CLI env secret flags against a real server", () => {
	let home = "";
	let dataDir = "";
	let server: Child | null = null;
	let token = "";

	beforeAll(async () => {
		port = await getFreePort();
		apiUrl = `http://127.0.0.1:${port}`;
		home = await mkdtemp(join(tmpdir(), "dsdk-cli-env-home-"));
		dataDir = await mkdtemp(join(tmpdir(), "dsdk-cli-env-data-"));
		server = await startServer(dataDir);
		const registered = await httpJson("POST", "/v1/auth/register", {
			email: `env-cli-${Date.now()}@example.com`,
			password: "password123",
			name: "Env CLI",
		});
		const cookie = registered.headers["set-cookie"]?.find((value) =>
			value.startsWith("devicesdk-session="),
		);
		expect(cookie).toBeDefined();
		token = String(cookie).split(";")[0].slice("devicesdk-session=".length);
		await httpJson("POST", "/v1/projects", { project_slug: PROJECT }, token);
	}, 60_000);

	afterAll(async () => {
		await server?.stop();
		await rm(home, { recursive: true, force: true });
		await rm(dataDir, { recursive: true, force: true });
	});

	test.each([
		["--secret then --no-secret", ["--secret", "--no-secret"]],
		["--no-secret then --secret", ["--no-secret", "--secret"]],
	])("rejects %s with exit 1 and a JSON error", async (_name, secretFlags) => {
		const result = await runCli(home, token, [
			"env",
			"set",
			"API_KEY=abc123",
			"--project",
			PROJECT,
			...secretFlags,
			"--json",
		]);
		expect(result.code).toBe(1);
		expect(result.stderr).toBe("");
		const body = JSON.parse(result.stdout.trim()) as {
			ok: boolean;
			command: string;
			error: { code: string; message: string; hint?: string };
		};
		expect(body).toMatchObject({
			ok: false,
			command: "env set",
			error: {
				code: "conflicting_secret_flags",
				message: "Cannot use --secret and --no-secret together.",
			},
		});
		expect(body.error.hint).toContain("--secret");
		expect(result.stdout).not.toContain("abc123");
	});

	test("creates a secret and a normal var, lists flags without values, and preserves on update", async () => {
		const secretValue = "super-secret-marker-4f2a";
		const publicValue = "https://example.test/public";

		const normal = parseEnvelope(
			await runCli(home, token, [
				"env",
				"set",
				`PUBLIC_URL=${publicValue}`,
				"--project",
				PROJECT,
				"--json",
			]),
		);
		expect(normal.ok).toBe(true);
		expect(normal.data).toMatchObject({
			projectId: PROJECT,
			count: 1,
			keys: ["PUBLIC_URL"],
			secretKeys: [],
		});
		expect(JSON.stringify(normal)).not.toContain(publicValue);

		const secret = await runCli(home, token, [
			"env",
			"set",
			`API_TOKEN=${secretValue}`,
			"--secret",
			"--project",
			PROJECT,
			"--json",
		]);
		const secretEnvelope = parseEnvelope(secret);
		expect(secretEnvelope.data).toMatchObject({
			projectId: PROJECT,
			count: 1,
			keys: ["API_TOKEN"],
			secretKeys: ["API_TOKEN"],
		});
		expect(secret.stdout).not.toContain(secretValue);
		expect(secret.stderr).not.toContain(secretValue);

		// Raw API list: secret flags correct, never values.
		const rawList = await httpJson(
			"GET",
			`/v1/projects/${PROJECT}/env`,
			undefined,
			token,
		);
		expect(rawList.text).not.toContain(secretValue);
		expect(rawList.text).not.toContain(publicValue);
		const rawVars = (
			rawList.data as {
				result: {
					vars: { key: string; updated_at: number; secret: boolean }[];
				};
			}
		).result.vars;
		expect(rawVars.find((v) => v.key === "API_TOKEN")?.secret).toBe(true);
		expect(rawVars.find((v) => v.key === "PUBLIC_URL")?.secret).toBe(false);
		for (const v of rawVars) {
			expect(v).not.toHaveProperty("value");
		}

		// CLI list --json: secret flags and no values.
		const listed = await runCli(home, token, [
			"env",
			"list",
			"--project",
			PROJECT,
			"--json",
		]);
		const listEnvelope = parseEnvelope(listed);
		const vars = listEnvelope.data.vars as {
			key: string;
			updatedAt: number;
			secret: boolean;
		}[];
		expect(vars.find((v) => v.key === "API_TOKEN")?.secret).toBe(true);
		expect(vars.find((v) => v.key === "PUBLIC_URL")?.secret).toBe(false);
		for (const v of vars) {
			expect(v).not.toHaveProperty("value");
		}
		expect(listed.stdout).not.toContain(secretValue);
		expect(listed.stdout).not.toContain(publicValue);

		// CLI list human output: SECRET column, never values.
		const human = await runCli(home, token, [
			"env",
			"list",
			"--project",
			PROJECT,
		]);
		expect(human.code).toBe(0);
		expect(human.stdout).toContain("SECRET");
		expect(human.stdout).toMatch(/API_TOKEN\s+yes\s+/);
		expect(human.stdout).toMatch(/PUBLIC_URL\s+no\s+/);
		expect(human.stdout).not.toContain(secretValue);
		expect(human.stdout).not.toContain(publicValue);

		// Update without any flag preserves the secret state.
		const rotatedValue = "rotated-secret-marker-91bc";
		const updated = await runCli(home, token, [
			"env",
			"set",
			`API_TOKEN=${rotatedValue}`,
			"--project",
			PROJECT,
			"--json",
		]);
		const updatedEnvelope = parseEnvelope(updated);
		expect(updatedEnvelope.data).toMatchObject({
			count: 1,
			keys: ["API_TOKEN"],
			secretKeys: ["API_TOKEN"],
		});
		expect(updated.stdout).not.toContain(rotatedValue);
		expect(updated.stderr).not.toContain(rotatedValue);

		const listedAfter = parseEnvelope(
			await runCli(home, token, [
				"env",
				"list",
				"--project",
				PROJECT,
				"--json",
			]),
		);
		const varsAfter = listedAfter.data.vars as {
			key: string;
			secret: boolean;
		}[];
		expect(varsAfter.find((v) => v.key === "API_TOKEN")?.secret).toBe(true);
		expect(varsAfter.find((v) => v.key === "PUBLIC_URL")?.secret).toBe(false);

		// --no-secret clears the flag explicitly.
		const plainValue = "plain-marker-7c31";
		const cleared = parseEnvelope(
			await runCli(home, token, [
				"env",
				"set",
				`API_TOKEN=${plainValue}`,
				"--no-secret",
				"--project",
				PROJECT,
				"--json",
			]),
		);
		expect(cleared.data).toMatchObject({
			keys: ["API_TOKEN"],
			secretKeys: [],
		});
		const listedCleared = parseEnvelope(
			await runCli(home, token, [
				"env",
				"list",
				"--project",
				PROJECT,
				"--json",
			]),
		);
		const varsCleared = listedCleared.data.vars as {
			key: string;
			secret: boolean;
		}[];
		expect(varsCleared.find((v) => v.key === "API_TOKEN")?.secret).toBe(false);
	}, 60_000);
});
