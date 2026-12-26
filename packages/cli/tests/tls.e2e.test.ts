import { execFile } from "node:child_process";
import { createCipheriv, randomBytes, scryptSync } from "node:crypto";
import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createServer as createTlsServer } from "node:tls";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ensureTlsMaterial } from "../../../apps/server/src/foundation/tlsCerts";
import { classifyTransportError } from "../src/api/shared.js";

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const cliDir = resolve(here, "..");
const repoRoot = resolve(cliDir, "../..");
const bun = process.env.BUN_BINARY ?? "bun";
const PORT = 28443;
const API = `https://127.0.0.1:${PORT}`;
const PLAIN_PORT = 28445;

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

async function waitForPlainHealth(port: number): Promise<void> {
	const deadline = Date.now() + 30_000;
	while (Date.now() < deadline) {
		try {
			const res = await fetch(`http://127.0.0.1:${port}/health`);
			if (res.ok) return;
		} catch {
			// retry until the plaintext server is ready
		}
		await new Promise((resolve) => setTimeout(resolve, 150));
	}
	throw new Error("plaintext server did not become healthy");
}

function plainJson(
	method: string,
	port: number,
	path: string,
	body?: unknown,
	token?: string,
): Promise<{
	data: unknown;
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

async function startPlainServer(dataDir: string, port: number): Promise<Child> {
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
		await waitForPlainHealth(port);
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

function makeEncryptedStandbyBlob(passphrase: string) {
	const salt = randomBytes(16);
	const iv = randomBytes(12);
	const key = scryptSync(passphrase, salt, 32);
	const cipher = createCipheriv("aes-256-gcm", key, iv);
	const ciphertext = Buffer.concat([
		cipher.update(
			"-----BEGIN PRIVATE KEY-----\nstub\n-----END PRIVATE KEY-----\n",
			"utf-8",
		),
		cipher.final(),
	]);
	return {
		format: 1 as const,
		type: "tls_standby_ca_key" as const,
		key_id: "a".repeat(64),
		kdf: "scrypt" as const,
		salt: salt.toString("base64"),
		iv: iv.toString("base64"),
		tag: cipher.getAuthTag().toString("base64"),
		ciphertext: ciphertext.toString("base64"),
	};
}

async function runCli(home: string, token: string) {
	try {
		// The published CLI runs on Node (bin shebang); Node exposes the full
		// TLS chain via getPeerCertificate(true), unlike older Bun runtimes.
		const { stdout, stderr } = await execFileAsync(
			process.execPath,
			["--import", "tsx", "src/index.ts", "tls", "status"],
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

async function runCliArgs(
	home: string,
	args: string[],
	envOverrides: Record<string, string | undefined> = {},
) {
	try {
		const env: Record<string, string | undefined> = {
			...process.env,
			HOME: home,
			DEVICESDK_API_URL: API,
			...envOverrides,
		};
		if (!("NODE_EXTRA_CA_CERTS" in envOverrides)) {
			delete env.NODE_EXTRA_CA_CERTS;
		}
		if (!("DEVICESDK_TOKEN" in envOverrides)) {
			delete env.DEVICESDK_TOKEN;
		}
		const { stdout, stderr } = await execFileAsync(
			process.execPath,
			["--import", "tsx", "src/index.ts", ...args],
			{
				cwd: cliDir,
				env,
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

describe("CLI TLS error codes and hints against a real TLS server", () => {
	let home = "";
	let dataDir = "";
	let server: Child | null = null;
	let token = "";
	let email = "";
	const project = "cli-tls-errors";

	beforeAll(async () => {
		home = await mkdtemp(join(tmpdir(), "dsdk-cli-tls-errors-home-"));
		dataDir = await mkdtemp(join(tmpdir(), "dsdk-cli-tls-errors-data-"));
		server = await startServer(dataDir);
		email = `tls-errors-${Date.now()}@example.com`;
		const registered = await httpsJson("POST", "/v1/auth/register", {
			email,
			password: "password123",
			name: "TLS Errors",
		});
		const cookie = registered.headers["set-cookie"]?.find((value) =>
			value.startsWith("devicesdk-session="),
		);
		expect(cookie).toBeDefined();
		token = String(cookie).split(";")[0].slice("devicesdk-session=".length);
		await httpsJson("POST", "/v1/projects", { project_slug: project }, token);
	}, 60_000);

	afterAll(async () => {
		await server?.stop();
		await rm(home, { recursive: true, force: true });
		await rm(dataDir, { recursive: true, force: true });
	});

	test("reports tls_untrusted_ca with code and hint in JSON for whoami and env list", async () => {
		const whoami = await runCliArgs(home, ["whoami", "--json"], {
			DEVICESDK_TOKEN: token,
		});
		expect(whoami.code).toBe(1);
		expect(whoami.stderr).toBe("");
		const whoamiJson = JSON.parse(whoami.stdout.trim()) as {
			ok: boolean;
			command: string;
			error: { code: string; message: string; hint: string };
		};
		expect(whoamiJson).toMatchObject({
			ok: false,
			command: "whoami",
			error: { code: "tls_untrusted_ca" },
		});
		expect(whoamiJson.error.message).toContain("not trusted");
		expect(whoamiJson.error.hint).toContain("DATA_DIR/tls/ca.pem");
		expect(whoamiJson.error.hint).toContain("NODE_EXTRA_CA_CERTS");
		expect(whoamiJson.error.hint).toContain("before the Node process starts");

		const envList = await runCliArgs(
			home,
			["env", "list", "--project", project, "--json"],
			{ DEVICESDK_TOKEN: token },
		);
		expect(envList.code).toBe(1);
		const envJson = JSON.parse(envList.stdout.trim()) as {
			ok: boolean;
			command: string;
			error: { code: string; hint: string };
		};
		expect(envJson).toMatchObject({
			ok: false,
			command: "env list",
			error: { code: "tls_untrusted_ca" },
		});
		expect(envJson.error.hint).toContain("DATA_DIR/tls/ca.pem");
		expect(envJson.error.hint).toContain("NODE_EXTRA_CA_CERTS");
	}, 30_000);

	test("reports tls_untrusted_ca with the hint in human text", async () => {
		const result = await runCliArgs(home, ["whoami"], {
			DEVICESDK_TOKEN: token,
		});
		expect(result.code).toBe(1);
		expect(result.stderr).toContain(
			"Could not verify the server's TLS certificate",
		);
		expect(result.stderr).toContain("DATA_DIR/tls/ca.pem");
		expect(result.stderr).toContain("NODE_EXTRA_CA_CERTS");
		expect(result.stderr).toContain("before the Node process starts");
	}, 30_000);

	test("succeeds when NODE_EXTRA_CA_CERTS points at the server CA", async () => {
		const caPath = join(dataDir, "tls", "ca.pem");
		const whoami = await runCliArgs(home, ["whoami", "--json"], {
			DEVICESDK_TOKEN: token,
			NODE_EXTRA_CA_CERTS: caPath,
		});
		expect(whoami.code).toBe(0);
		const whoamiJson = JSON.parse(whoami.stdout.trim()) as {
			ok: boolean;
			command: string;
			data: { email: string };
		};
		expect(whoamiJson).toMatchObject({ ok: true, command: "whoami" });
		expect(whoamiJson.data.email).toBe(email);

		const envList = await runCliArgs(
			home,
			["env", "list", "--project", project, "--json"],
			{
				DEVICESDK_TOKEN: token,
				NODE_EXTRA_CA_CERTS: caPath,
			},
		);
		expect(envList.code).toBe(0);
		const envJson = JSON.parse(envList.stdout.trim()) as {
			ok: boolean;
			data: { projectId: string; vars: unknown[] };
		};
		expect(envJson).toMatchObject({
			ok: true,
			data: { projectId: project, vars: [] },
		});
	}, 30_000);

	test("http:// against the TLS server reports tls_required and an https hint", async () => {
		const plainApi = `http://127.0.0.1:${PORT}`;
		const result = await runCliArgs(home, ["whoami", "--json"], {
			DEVICESDK_TOKEN: token,
			DEVICESDK_API_URL: plainApi,
		});
		expect(result.code).toBe(1);
		const json = JSON.parse(result.stdout.trim()) as {
			ok: boolean;
			error: { code: string; message: string; hint: string };
		};
		expect(json).toMatchObject({
			ok: false,
			error: { code: "tls_required" },
		});
		expect(json.error.message).toContain("speaking TLS");
		expect(json.error.hint).toContain(`https://127.0.0.1:${PORT}`);
		expect(json.error.hint).toContain("DATA_DIR/tls/ca.pem");
		expect(json.error.hint).toContain("NODE_EXTRA_CA_CERTS");
		expect(json.error.hint).toContain("revoke/rotate the token");

		const human = await runCliArgs(home, ["whoami"], {
			DEVICESDK_TOKEN: token,
			DEVICESDK_API_URL: plainApi,
		});
		expect(human.code).toBe(1);
		expect(human.stderr).toContain(`https://127.0.0.1:${PORT}`);
		expect(human.stderr).toContain("NODE_EXTRA_CA_CERTS");
	}, 30_000);

	test("tls status and tls fingerprint against http:// return tls_required with hint", async () => {
		const plainApi = `http://127.0.0.1:${PORT}`;
		for (const [args, command] of [
			[["tls", "status", "--json"], "tls status"],
			[["tls", "fingerprint", "--json"], "tls fingerprint"],
		] as const) {
			const result = await runCliArgs(home, [...args], {
				DEVICESDK_TOKEN: token,
				DEVICESDK_API_URL: plainApi,
			});
			expect(result.code).not.toBe(0);
			expect(result.stderr).toBe("");
			const json = JSON.parse(result.stdout.trim()) as {
				ok: boolean;
				command: string;
				error: { code: string; hint: string };
			};
			expect(json).toMatchObject({
				ok: false,
				command,
				error: { code: "tls_required" },
			});
			expect(json.error.hint).toContain(`https://127.0.0.1:${PORT}`);
			expect(json.error.hint).toContain("DATA_DIR/tls/ca.pem");
			expect(json.error.hint).toContain("NODE_EXTRA_CA_CERTS");
		}

		const human = await runCliArgs(home, ["tls", "status"], {
			DEVICESDK_TOKEN: token,
			DEVICESDK_API_URL: plainApi,
		});
		expect(human.code).not.toBe(0);
		expect(human.stderr).toContain("is speaking TLS");
		expect(human.stderr).toContain(`https://127.0.0.1:${PORT}`);
		expect(human.stderr).toContain("NODE_EXTRA_CA_CERTS");
	}, 30_000);

	test("tls export-standby, confirm-standby and status --insecure over http:// keep origin/main flows", async () => {
		const plainApi = `http://127.0.0.1:${PORT}`;
		const passPath = join(home, "tls-pass.txt");
		const shortPassPath = join(home, "tls-short-pass.txt");
		const outPath = join(home, "tls-standby-out.json");
		const blobPath = join(home, "tls-standby-blob.json");
		await writeFile(passPath, "correct horse battery\n");
		await writeFile(shortPassPath, "short\n");
		await writeFile(
			blobPath,
			JSON.stringify(makeEncryptedStandbyBlob("correct horse battery")),
		);

		const noAuthHome = await mkdtemp(
			join(tmpdir(), "dsdk-cli-tls-noauth-home-"),
		);
		try {
			const exportNoAuth = await runCliArgs(
				noAuthHome,
				[
					"tls",
					"export-standby",
					"--passphrase-file",
					passPath,
					"--out",
					outPath,
					"--json",
				],
				{ DEVICESDK_API_URL: plainApi },
			);
			expect(exportNoAuth.code).toBe(3);
			const exportNoAuthJson = JSON.parse(exportNoAuth.stdout.trim()) as {
				error: { code: string };
			};
			expect(exportNoAuthJson.error.code).toBe("not_authenticated");

			const confirmNoAuth = await runCliArgs(
				noAuthHome,
				[
					"tls",
					"confirm-standby",
					"--file",
					blobPath,
					"--passphrase-file",
					passPath,
					"--json",
				],
				{ DEVICESDK_API_URL: plainApi },
			);
			expect(confirmNoAuth.code).toBe(3);
			const confirmNoAuthJson = JSON.parse(confirmNoAuth.stdout.trim()) as {
				error: { code: string };
			};
			expect(confirmNoAuthJson.error.code).toBe("not_authenticated");
		} finally {
			await rm(noAuthHome, { recursive: true, force: true });
		}

		const shortPass = await runCliArgs(
			home,
			[
				"tls",
				"export-standby",
				"--passphrase-file",
				shortPassPath,
				"--out",
				outPath,
				"--json",
			],
			{ DEVICESDK_TOKEN: token, DEVICESDK_API_URL: plainApi },
		);
		expect(shortPass.code).toBe(2);
		expect(JSON.parse(shortPass.stdout.trim()).error.message).toContain(
			"passphrase must be at least 12 characters",
		);

		const exported = await runCliArgs(
			home,
			[
				"tls",
				"export-standby",
				"--passphrase-file",
				passPath,
				"--out",
				outPath,
				"--json",
			],
			{ DEVICESDK_TOKEN: token, DEVICESDK_API_URL: plainApi },
		);
		expect(exported.code).toBe(1);
		const exportedJson = JSON.parse(exported.stdout.trim()) as {
			error: { code: string; hint: string };
		};
		expect(exportedJson.error.code).toBe("tls_required");
		expect(exportedJson.error.hint).toContain(`https://127.0.0.1:${PORT}`);
		expect(exportedJson.error.hint).toContain("revoke/rotate the token");

		const confirmed = await runCliArgs(
			home,
			[
				"tls",
				"confirm-standby",
				"--file",
				blobPath,
				"--passphrase-file",
				passPath,
				"--json",
			],
			{ DEVICESDK_TOKEN: token, DEVICESDK_API_URL: plainApi },
		);
		expect(confirmed.code).toBe(1);
		const confirmedJson = JSON.parse(confirmed.stdout.trim()) as {
			error: { code: string; hint: string };
		};
		expect(confirmedJson.error.code).toBe("tls_required");
		expect(confirmedJson.error.hint).toContain("revoke/rotate the token");

		const insecure = await runCliArgs(
			home,
			["tls", "status", "--insecure", "--json"],
			{ DEVICESDK_TOKEN: token, DEVICESDK_API_URL: plainApi },
		);
		expect(insecure.code).toBe(1);
		expect(insecure.stderr).toContain("Warning: Cannot verify the TLS peer CA");
		const insecureJson = JSON.parse(insecure.stdout.trim()) as {
			ok: boolean;
			command: string;
			error: { code: string; hint: string };
		};
		expect(insecureJson).toMatchObject({
			ok: false,
			command: "tls status",
			error: { code: "tls_required" },
		});
		expect(insecureJson.error.hint).toContain(`https://127.0.0.1:${PORT}`);
	}, 30_000);

	test("tls_required probe sends no application bytes or Authorization", async () => {
		const probeDir = await mkdtemp(join(tmpdir(), "dsdk-cli-tls-probe-"));
		const material = await ensureTlsMaterial(probeDir, {
			hostname: "127.0.0.1",
			mdnsHostname: "devicesdk",
		});
		const received: Buffer[] = [];
		let connections = 0;
		const server = createTlsServer(
			{ cert: material.leafPem, key: material.leafKeyPem },
			(socket) => {
				connections++;
				socket.on("data", (chunk: Buffer) => {
					received.push(Buffer.from(chunk));
				});
			},
		);
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		const address = server.address();
		const port = typeof address === "object" && address ? address.port : 0;
		try {
			const fetchError = Object.assign(new TypeError("fetch failed"), {
				cause: Object.assign(new Error("socket hang up"), {
					code: "ECONNRESET",
				}),
			});
			const classified = await classifyTransportError(
				fetchError,
				`http://127.0.0.1:${port}/v1/user/me?token=must-not-leak`,
			);
			expect(classified?.code).toBe("tls_required");
			await new Promise((resolve) => setTimeout(resolve, 100));
			expect(connections).toBe(1);
			expect(Buffer.concat(received).toString("utf-8")).toBe("");
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
			await rm(probeDir, { recursive: true, force: true });
		}
	}, 30_000);

	test("login against the TLS server without the CA reports tls_untrusted_ca", async () => {
		const result = await runCliArgs(
			home,
			["login", "--host", API, "--json"],
			{},
		);
		expect(result.code).toBe(1);
		const json = JSON.parse(result.stdout.trim()) as {
			ok: boolean;
			command: string;
			error: { code: string; hint: string };
		};
		expect(json).toMatchObject({
			ok: false,
			command: "login",
			error: { code: "tls_untrusted_ca" },
		});
		expect(json.error.hint).toContain("NODE_EXTRA_CA_CERTS");
	}, 30_000);

	test("logs WebSocket over WSS without the CA reports tls_untrusted_ca", async () => {
		const result = await runCliArgs(home, ["logs", project, "dev1", "--json"], {
			DEVICESDK_TOKEN: token,
		});
		expect(result.code).toBe(1);
		const json = JSON.parse(result.stdout.trim()) as {
			ok: boolean;
			command: string;
			error: { code: string; hint: string };
		};
		expect(json).toMatchObject({
			ok: false,
			command: "logs",
			error: { code: "tls_untrusted_ca" },
		});
		expect(json.error.hint).toContain("NODE_EXTRA_CA_CERTS");
	}, 30_000);
});

describe("CLI TLS peer without a CA chain", () => {
	test("refuses a leaf-only server instead of guessing an anchor", async () => {
		const material = await ensureTlsMaterial(
			await mkdtemp(join(tmpdir(), "dsdk-cli-tls-leaf-")),
			{ hostname: "127.0.0.1", mdnsHostname: "devicesdk" },
		);
		const server = createTlsServer(
			{ cert: material.leafPem, key: material.leafKeyPem },
			(socket) => {
				socket.end(
					"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
				);
			},
		);
		await new Promise<void>((resolve) =>
			server.listen(28444, "127.0.0.1", resolve),
		);
		try {
			const home = await mkdtemp(join(tmpdir(), "dsdk-cli-leaf-home-"));
			const result = await runCliAgainst(
				"https://127.0.0.1:28444",
				home,
				"bogus",
			);
			expect(result.code).not.toBe(0);
			expect(result.stderr).toContain("Cannot verify the TLS peer CA");
			await rm(home, { recursive: true, force: true });
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	}, 30_000);
});

async function runCliAgainst(api: string, home: string, token: string) {
	try {
		// The published CLI runs on Node (bin shebang); Node exposes the full
		// TLS chain via getPeerCertificate(true), unlike older Bun runtimes.
		const { stdout, stderr } = await execFileAsync(
			process.execPath,
			["--import", "tsx", "src/index.ts", "tls", "status"],
			{
				cwd: cliDir,
				env: {
					...process.env,
					HOME: home,
					DEVICESDK_API_URL: api,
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

describe("CLI TLS subcommands over real plaintext HTTP and closed ports", () => {
	let home = "";
	let dataDir = "";
	let plainServer: Child | null = null;
	let token = "";
	let passPath = "";
	let blobPath = "";

	beforeAll(async () => {
		home = await mkdtemp(join(tmpdir(), "dsdk-cli-tls-plain-home-"));
		dataDir = await mkdtemp(join(tmpdir(), "dsdk-cli-tls-plain-data-"));
		plainServer = await startPlainServer(dataDir, PLAIN_PORT);
		const email = `tls-plain-${Date.now()}@example.com`;
		const registered = await plainJson(
			"POST",
			PLAIN_PORT,
			"/v1/auth/register",
			{
				email,
				password: "password123",
				name: "TLS Plain",
			},
		);
		const cookie = registered.headers["set-cookie"]?.find((value) =>
			value.startsWith("devicesdk-session="),
		);
		expect(cookie).toBeDefined();
		token = String(cookie).split(";")[0].slice("devicesdk-session=".length);
		passPath = join(home, "tls-pass.txt");
		blobPath = join(home, "tls-standby-blob.json");
		await writeFile(passPath, "correct horse battery\n");
		await writeFile(
			blobPath,
			JSON.stringify(makeEncryptedStandbyBlob("correct horse battery")),
		);
	}, 60_000);

	afterAll(async () => {
		await plainServer?.stop();
		await rm(home, { recursive: true, force: true });
		await rm(dataDir, { recursive: true, force: true });
	});

	test("tls status and tls fingerprint over plain http:// return tls_identity_unavailable", async () => {
		const plainApi = `http://127.0.0.1:${PLAIN_PORT}`;
		for (const [args, command] of [
			[["tls", "status", "--json"], "tls status"],
			[["tls", "fingerprint", "--json"], "tls fingerprint"],
		] as const) {
			const result = await runCliArgs(home, [...args], {
				DEVICESDK_TOKEN: token,
				DEVICESDK_API_URL: plainApi,
			});
			expect(result.code).toBe(6);
			expect(result.stderr).toBe("");
			const json = JSON.parse(result.stdout.trim()) as {
				ok: boolean;
				command: string;
				error: { code: string; message: string; hint: string };
			};
			expect(json).toMatchObject({
				ok: false,
				command,
				error: { code: "tls_identity_unavailable" },
			});
			expect(json.error.message).toContain("does not speak TLS");
			expect(json.error.hint).toContain("https://");
			expect(json.error.hint).toContain(
				"plain HTTP endpoint has no TLS identity to inspect",
			);
			expect(json.error.hint).not.toContain(
				`Use https://127.0.0.1:${PLAIN_PORT} for this server`,
			);
		}

		const human = await runCliArgs(home, ["tls", "status"], {
			DEVICESDK_TOKEN: token,
			DEVICESDK_API_URL: plainApi,
		});
		expect(human.code).toBe(6);
		expect(human.stderr).toContain("does not speak TLS");
		expect(human.stderr).toContain(
			"TLS identity commands require an https:// URL",
		);
		expect(human.stderr).not.toContain("is speaking TLS");
	}, 30_000);

	test("tls status --insecure over plain http:// works like origin/main", async () => {
		const plainApi = `http://127.0.0.1:${PLAIN_PORT}`;
		const result = await runCliArgs(
			home,
			["tls", "status", "--insecure", "--json"],
			{ DEVICESDK_TOKEN: token, DEVICESDK_API_URL: plainApi },
		);
		expect(result.code).toBe(0);
		expect(result.stderr).toContain("Warning: Cannot verify the TLS peer CA");
		const json = JSON.parse(result.stdout.trim()) as {
			ok: boolean;
			command: string;
			data: { fingerprint: string; tls: { allow_plaintext: boolean } };
		};
		expect(json).toMatchObject({
			ok: true,
			command: "tls status",
			data: { fingerprint: "" },
		});
		expect(json.data.tls.allow_plaintext).toBe(true);

		const human = await runCliArgs(home, ["tls", "status", "--insecure"], {
			DEVICESDK_TOKEN: token,
			DEVICESDK_API_URL: plainApi,
		});
		expect(human.code).toBe(0);
		expect(human.stderr).toContain("Warning: Cannot verify the TLS peer CA");
		expect(human.stdout).toContain("plaintext      : true");
	}, 30_000);

	test("tls confirm-standby and export-standby over plain http:// match origin/main", async () => {
		const plainApi = `http://127.0.0.1:${PLAIN_PORT}`;
		const confirmed = await runCliArgs(
			home,
			[
				"tls",
				"confirm-standby",
				"--file",
				blobPath,
				"--passphrase-file",
				passPath,
				"--json",
			],
			{ DEVICESDK_TOKEN: token, DEVICESDK_API_URL: plainApi },
		);
		expect(confirmed.code).toBe(1);
		const confirmedJson = JSON.parse(confirmed.stdout.trim()) as {
			error: { code: string; message: string };
		};
		expect(confirmedJson.error.code).not.toBe("tls_required");
		expect(confirmedJson.error.code).not.toBe("tls_identity_unavailable");
		expect(confirmedJson.error.message).toContain(
			"no pending standby CA export",
		);

		const outPath = join(home, "tls-standby-export.json");
		const exported = await runCliArgs(
			home,
			[
				"tls",
				"export-standby",
				"--passphrase-file",
				passPath,
				"--out",
				outPath,
			],
			{ DEVICESDK_TOKEN: token, DEVICESDK_API_URL: plainApi },
		);
		expect(exported.code).toBe(0);
		expect(exported.stdout).toContain("standby CA key");
		const raw = JSON.parse(await readFile(outPath, "utf-8")) as {
			type: string;
		};
		expect(raw.type).toBe("tls_standby_ca_key");
	}, 30_000);

	test("closed http port reports unreachable without claiming TLS", async () => {
		const netServer = createNetServer();
		const port = await new Promise<number>((resolve, reject) => {
			netServer.once("error", reject);
			netServer.listen(0, "127.0.0.1", () => {
				const address = netServer.address();
				netServer.close(() => {
					resolve(typeof address === "object" && address ? address.port : 1);
				});
			});
		});
		const plainApi = `http://127.0.0.1:${port}`;
		const result = await runCliArgs(home, ["tls", "status", "--json"], {
			DEVICESDK_TOKEN: token,
			DEVICESDK_API_URL: plainApi,
		});
		expect(result.code).toBe(6);
		const json = JSON.parse(result.stdout.trim()) as {
			ok: boolean;
			command: string;
			error: { code: string; message: string; hint: string };
		};
		expect(json).toMatchObject({
			ok: false,
			command: "tls status",
			error: { code: "tls_identity_unavailable" },
		});
		expect(json.error.message).toContain("Could not reach");
		expect(json.error.message).not.toContain("speaking TLS");
		expect(json.error.message).not.toContain("plain HTTP");
		expect(json.error.hint).toContain("https://");
		expect(json.error.hint).not.toContain("is speaking TLS");
		expect(json.error.hint).not.toContain("answered plain");

		const human = await runCliArgs(home, ["tls", "fingerprint"], {
			DEVICESDK_TOKEN: token,
			DEVICESDK_API_URL: plainApi,
		});
		expect(human.code).toBe(6);
		expect(human.stderr).toContain("Could not reach");
		expect(human.stderr).not.toContain("speaking TLS");
	}, 30_000);
});
