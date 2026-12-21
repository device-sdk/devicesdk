import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sleep, tailText } from "./util.ts";

export const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export interface RunningServer {
	baseUrl: string;
	wsBase: string;
	port: number;
	dataDir: string;
	logFile: string;
	stop: () => Promise<void>;
}

function existingBunCandidates(): string[] {
	const candidates: string[] = [];
	if (process.env.EVALS_BUN) candidates.push(process.env.EVALS_BUN);
	candidates.push("/srv/dev/bun-1.3.14/bun-linux-x64/bun");
	const onPath = Bun.which("bun");
	if (onPath) candidates.push(onPath);
	candidates.push(process.execPath);
	return candidates;
}

export function resolveBun(): string {
	for (const candidate of existingBunCandidates()) {
		if (candidate && existsSync(candidate)) return candidate;
	}
	return process.execPath;
}

export function resolveNode(): string {
	if (process.env.EVALS_NODE) return process.env.EVALS_NODE;
	return Bun.which("node") ?? "node";
}

export function cliEntryPath(): string {
	return join(REPO_ROOT, "packages", "cli", "dist", "index.js");
}

async function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			if (!address || typeof address === "string") {
				server.close();
				reject(new Error("Could not allocate a loopback port"));
				return;
			}
			const port = address.port;
			server.close((error) => {
				if (error) reject(error);
				else resolve(port);
			});
		});
	});
}

function firmwareVersions(): { esp32: string; pico: string } {
	const readVersion = (family: string): string => {
		const path = join(REPO_ROOT, "firmware", family, "package.json");
		const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
		if (
			typeof parsed === "object" &&
			parsed !== null &&
			"version" in parsed &&
			typeof (parsed as { version?: unknown }).version === "string"
		) {
			return (parsed as { version: string }).version;
		}
		throw new Error(`Missing version in ${path}`);
	};
	return { esp32: readVersion("esp32"), pico: readVersion("pico") };
}

/**
 * Boots the real server and returns a helper that takes a token (register +
 * admin API token) - equivalent to the dashboard precondition, not an agent
 * action. The server is offline: mDNS disabled, firmware sync pre-seeded so
 * it never fetches GitHub, plaintext loopback only, simulation unsafe fixture.
 */
export async function startServer(options: {
	workspace: string;
	docsIndexPath: string;
	bunBinary: string;
}): Promise<RunningServer> {
	const dataDir = join(options.workspace, "data");
	const home = join(options.workspace, "home");
	const tmp = join(options.workspace, "tmp");
	mkdirSync(join(dataDir, "firmwares"), { recursive: true });
	mkdirSync(home, { recursive: true });
	mkdirSync(tmp, { recursive: true });

	const versions = firmwareVersions();
	writeFileSync(join(dataDir, "firmwares", ".version-esp32"), versions.esp32);
	writeFileSync(join(dataDir, "firmwares", ".version-pico"), versions.pico);

	const port = await freePort();
	const logFile = join(dataDir, "server.log");
	const env: Record<string, string> = {
		PATH: process.env.PATH ?? "/usr/bin:/bin",
		HOME: home,
		TMPDIR: tmp,
		LANG: "C.UTF-8",
		DATA_DIR: dataDir,
		PORT: String(port),
		ENV: "local",
		TLS_ENABLED: "false",
		DEVICESDK_ALLOW_PLAINTEXT: "1",
		MDNS_ENABLED: "0",
		ALLOW_REGISTRATION: "true",
		SIMULATE_SANDBOX: "unsafe",
		DOCS_INDEX_PATH: options.docsIndexPath,
		LOG_FILE: logFile,
		PUBLIC_DIR: "",
	};
	const proc = Bun.spawn({
		cmd: [
			options.bunBinary,
			"run",
			join(REPO_ROOT, "apps", "server", "src", "server.ts"),
		],
		cwd: REPO_ROOT,
		env,
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	const stdoutPromise = new Response(proc.stdout).text().catch(() => "");
	const stderrPromise = new Response(proc.stderr).text().catch(() => "");
	const baseUrl = `http://127.0.0.1:${port}`;

	const stop = async (): Promise<void> => {
		try {
			proc.kill("SIGTERM");
		} catch {
			// Already exited.
		}
		const outcome = await Promise.race([
			proc.exited.then(() => "exited"),
			sleep(5_000).then(() => "timeout"),
		]);
		if (outcome === "timeout") {
			try {
				proc.kill("SIGKILL");
			} catch {
				// Already exited.
			}
			await proc.exited.catch(() => undefined);
		}
		await Promise.allSettled([stdoutPromise, stderrPromise]);
	};

	const deadline = Date.now() + 20_000;
	while (Date.now() < deadline) {
		if (proc.exitCode !== null) {
			const [stdout, stderr] = await Promise.all([
				stdoutPromise,
				stderrPromise,
			]);
			throw new Error(
				`Server exited early (code ${proc.exitCode}): ${tailText(`${stderr}\n${stdout}`, 2_000)}`,
			);
		}
		try {
			const res = await fetch(`${baseUrl}/v1/auth/status`);
			if (res.ok) {
				await res.body?.cancel();
				return {
					baseUrl,
					wsBase: `ws://127.0.0.1:${port}`,
					port,
					dataDir,
					logFile,
					stop,
				};
			}
			await res.body?.cancel();
		} catch {
			// Server not listening yet.
		}
		await sleep(50);
	}

	await stop();
	throw new Error("Timed out waiting for the evaluator server to become ready");
}

export async function provisionAgentToken(
	baseUrl: string,
): Promise<{ token: string; email: string }> {
	const email = `eval-${crypto.randomUUID()}@example.com`;
	const password = "eval-password-123";
	const register = await fetch(`${baseUrl}/v1/auth/register`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email, password, name: "Eval Agent" }),
	});
	const registerText = await register.text();
	if (!register.ok) {
		throw new Error(
			`Evaluation setup register failed (${register.status}): ${registerText}`,
		);
	}
	const cookie = register.headers.get("set-cookie") ?? "";
	const match = cookie.match(/devicesdk-session=([^;]+)/);
	if (!match) {
		throw new Error("Evaluation setup register returned no session cookie");
	}
	const sessionToken = decodeURIComponent(match[1]);
	const tokenRes = await fetch(`${baseUrl}/v1/tokens`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${sessionToken}`,
		},
		body: JSON.stringify({ description: "agent-evals", scopes: ["admin"] }),
	});
	const tokenText = await tokenRes.text();
	if (!tokenRes.ok) {
		throw new Error(
			`Evaluation setup token create failed (${tokenRes.status}): ${tokenText}`,
		);
	}
	const parsed: unknown = JSON.parse(tokenText);
	const token =
		typeof parsed === "object" &&
		parsed !== null &&
		"result" in parsed &&
		typeof (parsed as { result?: { token?: unknown } }).result?.token ===
			"string"
			? (parsed as { result: { token: string } }).result.token
			: null;
	if (!token) {
		throw new Error("Evaluation setup token response did not include a token");
	}
	return { token, email };
}

export function defaultHomeDir(): string {
	return process.env.HOME ?? homedir();
}
