import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, unlink } from "node:fs/promises";
import { request as httpsRequest } from "node:https";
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
const PORT = 28443;
const API = `https://127.0.0.1:${PORT}`;

interface Child {
	stop: () => Promise<void>;
}

async function waitForHealth(): Promise<void> {
	const deadline = Date.now() + 30_000;
	while (Date.now() < deadline) {
		try {
			await httpsJson("GET", "/health");
			return;
		} catch {
			await new Promise((resolve) => setTimeout(resolve, 150));
		}
	}
	throw new Error("server did not become healthy");
}

function httpsJson(
	method: string,
	path: string,
	body?: unknown,
	token?: string,
): Promise<{
	data: unknown;
	headers: import("node:http").IncomingHttpHeaders;
}> {
	return new Promise((resolve, reject) => {
		const payload = body === undefined ? undefined : JSON.stringify(body);
		const req = httpsRequest(
			{
				host: "127.0.0.1",
				port: PORT,
				path,
				method,
				rejectUnauthorized: false,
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
			PORT: String(PORT),
			ENV: "production",
			TLS_ENABLED: "1",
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

async function runCli(home: string, token: string) {
	try {
		const { stdout, stderr } = await execFileAsync(
			bun,
			["src/index.ts", "tls", "status"],
			{
				cwd: cliDir,
				env: {
					...process.env,
					HOME: home,
					DEVICESDK_API_URL: API,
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

describe("CLI TLS status against a real configured server", () => {
	let home = "";
	let dataA = "";
	let dataB = "";
	let serverA: Child | null = null;
	let serverB: Child | null = null;
	let token = "";

	beforeAll(async () => {
		home = await mkdtemp(join(tmpdir(), "dsdk-cli-tls-home-"));
		dataA = await mkdtemp(join(tmpdir(), "dsdk-cli-tls-a-"));
		dataB = await mkdtemp(join(tmpdir(), "dsdk-cli-tls-b-"));
		serverA = await startServer(dataA);
		const registered = await httpsJson("POST", "/v1/auth/register", {
			email: `tls-cli-${Date.now()}@example.com`,
			password: "password123",
			name: "TLS CLI",
		});
		const cookie = registered.headers["set-cookie"]?.find((value) =>
			value.startsWith("devicesdk-session="),
		);
		expect(cookie).toBeDefined();
		token = String(cookie).split(";")[0].slice("devicesdk-session=".length);
	}, 60_000);

	afterAll(async () => {
		await serverB?.stop();
		await serverA?.stop();
		await rm(home, { recursive: true, force: true });
		await rm(dataA, { recursive: true, force: true });
		await rm(dataB, { recursive: true, force: true });
	});

	test("verifies the chain and pins the CA on first use", async () => {
		const first = await runCli(home, token);
		if (first.code !== 0) throw new Error(`CLI failed: ${first.stderr}`);
		expect(first.code).toBe(0);
		expect(first.stderr).toContain("Pinned 127.0.0.1:28443 CA (TOFU)");
		const known = JSON.parse(
			await readFile(join(home, ".devicesdk", "known_hosts.json"), "utf-8"),
		) as Record<string, string>;
		const status = (await httpsJson("GET", "/v1/admin/tls", undefined, token))
			.data as {
			result: { fingerprint: string };
		};
		expect(known["127.0.0.1:28443"]).toBe(status.result.fingerprint);

		const second = await runCli(home, token);
		expect(second.code).toBe(0);
		expect(second.stderr).not.toContain("Pinned");
		expect(second.stdout).toContain("peer CA");
	}, 30_000);

	test("refuses a different CA on the same host and port", async () => {
		await serverA?.stop();
		serverA = null;
		serverB = await startServer(dataB);
		const mismatch = await runCli(home, token);
		expect(mismatch.code).not.toBe(0);
		expect(mismatch.stderr).toContain("CA fingerprint changed");
	});

	test("a leaf rotation under the same CA keeps the pin", async () => {
		const before = JSON.parse(
			await readFile(join(home, ".devicesdk", "known_hosts.json"), "utf-8"),
		) as Record<string, string>;
		await serverB?.stop();
		serverB = null;
		for (const name of ["server.pem", "server-key.pem", "server.json"]) {
			await unlink(join(dataA, "tls", name)).catch(() => undefined);
		}
		serverA = await startServer(dataA);
		const rotated = await runCli(home, token);
		expect(rotated.code).toBe(0);
		expect(rotated.stderr).not.toContain("changed");
		const after = JSON.parse(
			await readFile(join(home, ".devicesdk", "known_hosts.json"), "utf-8"),
		) as Record<string, string>;
		expect(after["127.0.0.1:28443"]).toBe(before["127.0.0.1:28443"]);
	});
});
