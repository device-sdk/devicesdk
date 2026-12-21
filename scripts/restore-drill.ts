#!/usr/bin/env bun
import { Database } from "bun:sqlite";
import {
	createHash,
	createVerify,
	randomBytes,
	X509Certificate,
} from "node:crypto";
import { existsSync, statSync } from "node:fs";
import {
	chmod,
	mkdir,
	readdir,
	readFile,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEVICE_COMMAND_TYPES } from "@devicesdk/core";
import { verifyBackupArchive } from "@devicesdk/core/backup";

/**
 * Automated offline backup/restore drill (plans/016 F6.1).
 *
 * Boots two disposable real server processes (source + restored) against
 * separate DATA_DIRs under one run directory, seeds synthetic state through
 * the public API/runtime, takes an encrypted backup through the admin endpoint,
 * restores it with the documented offline `bun run restore` command, then
 * checks database integrity/digests, secret ciphertexts and runtime decryption,
 * OTA/TLS key material and signatures, API tokens, script versions, KV and a
 * simulated device reconnecting with its old credentials.
 *
 * Never touches production DATA_DIRs, /srv/apps or /var. The run directory is
 * removed at the end unless `--keep` is passed.
 */

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SERVER_DIR = join(REPO_ROOT, "apps", "server");
const BUN_BIN = process.versions.bun
	? process.execPath
	: (Bun.which("bun") ?? "bun");

const PROJECT_SLUG = "drillhome";
const SENSOR = "sensor";
const RELAY = "relay";
const PUBLIC_VALUE = "public-env-value-drill";
const RELAY_SCRIPT_MARKER = "relay-script-connect";
const SENSOR_V1_MARKER = "sensor-script-v1-connect";
const SENSOR_V2_MARKER = "sensor-script-v2-connect";

const RELEVANT_TABLES = [
	"user",
	"user_sessions",
	"projects",
	"devices",
	"device_scripts",
	"project_env_vars",
	"tokens",
	"device_kv",
	"device_entity_configs",
	"device_entity_state_latest",
	"device_entity_states",
	"ota_trust_documents",
	"ota_manifests",
	"ota_attempts",
	"ota_audit_log",
	"cli_tokens",
	"oauth_clients",
	"migrations",
] as const;

export interface RestoreDrillOptions {
	/** Base directory that receives the per-run disposable directory. */
	root?: string;
	/** Keep the run directory for inspection (default false; always cleaned). */
	keep?: boolean;
	/** Sink for progress lines. Pass a no-op to silence the drill. */
	log?: (line: string) => void;
}

export interface RestoreDrillResult {
	ok: true;
	runId: string;
	runDir: string;
	runDirRemoved: boolean;
	backupId: string;
	backupSha256: string;
	archiveFiles: number;
	archiveBytes: number;
	manifestCounts: Record<string, number>;
	tableDigests: Record<string, { count: number; sha256: string }>;
	checks: string[];
	negativeCases: {
		missingPassphrase: { exitCode: number; matched: string };
		truncatedArchive: { exitCode: number; matched: string };
		tamperedArchive: { exitCode: number; matched: string };
		wrongPassphrase: { exitCode: number; matched: string };
	};
}

interface SpawnResult {
	exitCode: number;
	stdout: string;
	stderr: string;
}

interface ServerHandle {
	dataDir: string;
	port: number;
	caPem: string;
	baseUrl: string;
	proc: ReturnType<typeof Bun.spawn>;
	logs: () => string;
	stop: () => Promise<void>;
}

interface ApiResponse<T = unknown> {
	status: number;
	headers: Headers;
	text: string;
	body: T;
}

function sha256Hex(data: Uint8Array | string): string {
	return createHash("sha256")
		.update(typeof data === "string" ? Buffer.from(data, "utf8") : data)
		.digest("hex");
}

function check(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(message);
}

export function defaultDrillRoot(): string {
	const envRoot = process.env.DEVICESDK_RESTORE_DRILL_ROOT;
	if (envRoot) return resolve(envRoot);
	if (existsSync("/srv/dev") && statSync("/srv/dev").isDirectory()) {
		return "/srv/dev/devicesdk-restore-drill";
	}
	// CI checkouts usually do not have /srv/dev; keep scratch inside the repo
	// checkout (never /tmp) and remove it after the run.
	return join(REPO_ROOT, ".restore-drill");
}

function childEnv(extra: Record<string, string>): Record<string, string> {
	const path = process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin";
	return {
		PATH: `${dirname(BUN_BIN)}:${path}`,
		HOME: process.env.HOME ?? REPO_ROOT,
		LANG: "C.UTF-8",
		TZ: "UTC",
		...(process.env.XDG_RUNTIME_DIR
			? { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR }
			: {}),
		...extra,
	};
}

async function readStream(
	stream: ReadableStream<Uint8Array>,
	append: (text: string) => void,
): Promise<void> {
	const decoder = new TextDecoder();
	try {
		for await (const chunk of stream) {
			append(decoder.decode(chunk, { stream: true }));
		}
		append(decoder.decode());
	} catch {
		// Process exited while the reader was draining; nothing to add.
	}
}

async function runCommand(
	cmd: string,
	args: string[],
	opts: { cwd: string; env: Record<string, string>; timeoutMs?: number },
): Promise<SpawnResult> {
	const proc = Bun.spawn([cmd, ...args], {
		cwd: opts.cwd,
		env: opts.env,
		stdout: "pipe",
		stderr: "pipe",
		stdin: "ignore",
	});
	let stdout = "";
	let stderr = "";
	const outP = readStream(proc.stdout as ReadableStream<Uint8Array>, (t) => {
		stdout += t;
	});
	const errP = readStream(proc.stderr as ReadableStream<Uint8Array>, (t) => {
		stderr += t;
	});
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		proc.kill();
	}, opts.timeoutMs ?? 60_000);
	const exitCode = await proc.exited;
	clearTimeout(timer);
	await Promise.all([outP, errP]);
	if (timedOut) {
		throw new Error(
			`Command timed out: ${cmd} ${args.join(" ")}\nstdout:\n${stdout}\nstderr:\n${stderr}`,
		);
	}
	return { exitCode, stdout, stderr };
}

async function findFreePort(): Promise<number> {
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: () => new Response("ok"),
	});
	const port = server.port;
	server.stop(true);
	return port;
}

async function startServer(
	dataDir: string,
	label: string,
	runDir: string,
): Promise<ServerHandle> {
	const port = await findFreePort();
	const proc = Bun.spawn([BUN_BIN, "run", "src/server.ts"], {
		cwd: SERVER_DIR,
		env: childEnv({
			DATA_DIR: dataDir,
			PORT: String(port),
			ENV: "production",
			TLS_ENABLED: "1",
			MDNS_ENABLED: "0",
			SECURE_COOKIES: "true",
			ALLOW_REGISTRATION: "true",
			BACKUP_KEEP: "5",
			BACKUP_KEEP_PRE_RESTORE: "3",
			TMPDIR: join(runDir, "tmp"),
		}),
		stdout: "pipe",
		stderr: "pipe",
		stdin: "ignore",
	});
	let logs = "";
	const append = (text: string) => {
		logs = `${logs}${text}`.slice(-64_000);
	};
	const outP = readStream(proc.stdout as ReadableStream<Uint8Array>, append);
	const errP = readStream(proc.stderr as ReadableStream<Uint8Array>, append);
	const baseUrl = `https://127.0.0.1:${port}`;
	const deadline = Date.now() + 30_000;
	let caPem = "";
	while (Date.now() < deadline) {
		if (proc.exitCode !== null) {
			await Promise.all([outP, errP]);
			throw new Error(
				`${label} server exited before becoming healthy (code ${proc.exitCode}).\n${logs.slice(-4000)}`,
			);
		}
		const caPath = join(dataDir, "tls", "ca.pem");
		if (!caPem && existsSync(caPath)) {
			caPem = await readFile(caPath, "utf-8");
		}
		if (caPem) {
			try {
				const res = await fetch(`${baseUrl}/health`, {
					tls: { ca: caPem },
				} as unknown as RequestInit);
				if (res.status === 200) {
					let stopped = false;
					const stop = async () => {
						if (stopped) return;
						stopped = true;
						if (proc.exitCode === null) {
							proc.kill();
							const killTimer = setTimeout(() => {
								if (proc.exitCode === null) proc.kill("SIGKILL");
							}, 5000);
							await proc.exited.catch(() => undefined);
							clearTimeout(killTimer);
						}
						await Promise.all([outP, errP]);
					};
					return {
						dataDir,
						port,
						caPem,
						baseUrl,
						proc,
						logs: () => logs,
						stop,
					};
				}
			} catch {
				// Not ready yet.
			}
		}
		await Bun.sleep(100);
	}
	proc.kill();
	await proc.exited.catch(() => undefined);
	await Promise.all([outP, errP]);
	throw new Error(
		`${label} server did not become healthy within 30s.\n${logs.slice(-4000)}`,
	);
}

class ApiClient {
	constructor(
		readonly baseUrl: string,
		readonly caPem: string,
	) {}

	async request<T = unknown>(
		method: string,
		path: string,
		opts: {
			token?: string;
			body?: unknown;
			headers?: Record<string, string>;
		} = {},
	): Promise<ApiResponse<T>> {
		const headers: Record<string, string> = { ...opts.headers };
		if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
		let body: string | undefined;
		if (opts.body !== undefined) {
			body = JSON.stringify(opts.body);
			headers["Content-Type"] ??= "application/json";
		}
		const res = await fetch(`${this.baseUrl}${path}`, {
			method,
			headers,
			body,
			tls: { ca: this.caPem },
		} as unknown as RequestInit);
		const text = await res.text();
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch {
			parsed = undefined;
		}
		return {
			status: res.status,
			headers: res.headers,
			text,
			body: parsed as T,
		};
	}

	get<T = unknown>(
		path: string,
		opts?: { token?: string; headers?: Record<string, string> },
	): Promise<ApiResponse<T>> {
		return this.request("GET", path, opts);
	}

	post<T = unknown>(
		path: string,
		opts?: {
			token?: string;
			body?: unknown;
			headers?: Record<string, string>;
		},
	): Promise<ApiResponse<T>> {
		return this.request("POST", path, opts);
	}

	put<T = unknown>(
		path: string,
		opts?: {
			token?: string;
			body?: unknown;
			headers?: Record<string, string>;
		},
	): Promise<ApiResponse<T>> {
		return this.request("PUT", path, opts);
	}
}

function expectStatus(
	res: ApiResponse<unknown>,
	expected: number,
	label: string,
): void {
	if (res.status !== expected) {
		throw new Error(
			`${label}: expected HTTP ${expected}, got ${res.status}: ${res.text.slice(0, 500)}`,
		);
	}
}

class DeviceConnection {
	private constructor(private readonly ws: WebSocket) {}

	static async open(
		url: string,
		token: string,
		caPem: string,
	): Promise<DeviceConnection> {
		const ws = new WebSocket(url, {
			headers: { Authorization: `Bearer ${token}` },
			tls: { ca: caPem },
		} as unknown as string[]);
		await new Promise<void>((resolvePromise, reject) => {
			const timer = setTimeout(
				() => reject(new Error("device WebSocket open timeout")),
				5000,
			);
			ws.addEventListener("open", () => {
				clearTimeout(timer);
				resolvePromise();
			});
			ws.addEventListener("error", () => {
				clearTimeout(timer);
				reject(new Error("device WebSocket error"));
			});
		});
		return new DeviceConnection(ws);
	}

	send(frame: Record<string, unknown>): void {
		this.ws.send(JSON.stringify(frame));
	}

	sendConnected(): void {
		this.send({
			type: "device_connected",
			payload: {
				protocol: 1,
				firmware_version: "0.4.0",
				device_type: "esp32c61",
				capabilities: [...DEVICE_COMMAND_TYPES],
				limits: { max_frame_bytes: 4608, max_command_payload_bytes: 4096 },
				flash_size: 8_388_608,
			},
		});
	}

	async close(): Promise<void> {
		if (this.ws.readyState === WebSocket.CLOSED) return;
		await new Promise<void>((resolvePromise) => {
			let done = false;
			const finish = () => {
				if (done) return;
				done = true;
				resolvePromise();
			};
			this.ws.addEventListener("close", finish);
			this.ws.close(1000, "drill done");
			setTimeout(finish, 1000);
		});
	}
}

function scriptSource(marker: string, full: boolean): string {
	const probe = full
		? `
	async onMessage(message) {
		const payload = message.payload ?? {};
		const hex = async (value) => {
			const data = new TextEncoder().encode(String(value ?? ""));
			const digest = await crypto.subtle.digest("SHA-256", data);
			return Array.from(new Uint8Array(digest))
				.map((b) => b.toString(16).padStart(2, "0"))
				.join("");
		};
		if (message.type === "probe_env") {
			const one = await this.env.VARS.get("SECRET_TOKEN");
			const all = await this.env.VARS.getAll();
			console.log(
				"env-probe",
				await hex(one),
				await hex(all.SECRET_TOKEN),
				await hex(all.SECOND_SECRET),
				all.PUBLIC_VAR ?? "",
				one === all.SECRET_TOKEN,
			);
		} else if (message.type === "kv_put") {
			await this.env.DEVICE.kv.put(payload.key, payload.value);
			console.log("kv-put", payload.key);
		} else if (message.type === "kv_read") {
			const value = await this.env.DEVICE.kv.get(payload.key);
			console.log("kv-read", payload.key, JSON.stringify(value));
		} else {
			console.log("msg-probe", message.type);
		}
	}`
		: `
	async onMessage(message) { console.log("msg-probe", message.type); }`;
	return `
export class DrillDeviceScript {
	constructor(ctx, env) { this.env = env; }
	async onDeviceConnect() { console.log(${JSON.stringify(marker)}); }
	async onDeviceDisconnect() {}
${probe}
	get crons() { return {}; }
}
`;
}

function tableDigests(
	db: Database,
): Record<string, { count: number; sha256: string }> {
	const existing = new Set(
		(
			db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
				name: string;
			}[]
		).map((row) => row.name),
	);
	const result: Record<string, { count: number; sha256: string }> = {};
	for (const table of RELEVANT_TABLES) {
		if (!existing.has(table)) {
			result[table] = { count: 0, sha256: sha256Hex("") };
			continue;
		}
		const rows = db.query(`SELECT * FROM "${table}"`).all() as Record<
			string,
			unknown
		>[];
		const lines = rows.map((row) => JSON.stringify(row)).sort();
		const hash = createHash("sha256");
		for (const line of lines) {
			hash.update(line);
			hash.update("\n");
		}
		result[table] = { count: rows.length, sha256: hash.digest("hex") };
	}
	return result;
}

function digestsEqual(
	a: Record<string, { count: number; sha256: string }>,
	b: Record<string, { count: number; sha256: string }>,
	label: string,
): void {
	for (const table of RELEVANT_TABLES) {
		const left = a[table];
		const right = b[table];
		check(left && right, `${label}: missing digest for table ${table}`);
		check(
			left.count === right.count && left.sha256 === right.sha256,
			`${label}: table ${table} differs (count ${left.count} vs ${right.count}, hash ${left.sha256} vs ${right.sha256})`,
		);
	}
}

function verifyEcdsaDer(
	publicPem: string,
	message: string,
	signatureHex: string,
): boolean {
	const verifier = createVerify("sha256");
	verifier.update(message, "utf8");
	verifier.end();
	try {
		return verifier.verify(publicPem, Buffer.from(signatureHex, "hex"));
	} catch {
		return false;
	}
}

function pemToDer(pem: string): Uint8Array {
	const base64 = pem
		.replace(/-----BEGIN [^-]+-----/g, "")
		.replace(/-----END [^-]+-----/g, "")
		.replace(/\s+/g, "");
	return new Uint8Array(Buffer.from(base64, "base64"));
}

async function waitForDeviceStatus(
	client: ApiClient,
	token: string,
	device: string,
	connected: boolean,
	timeoutMs = 8000,
): Promise<Record<string, unknown>> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const res = await client.get<{
			result: Record<string, unknown>;
		}>(`/v1/projects/${PROJECT_SLUG}/devices/${device}/status`, {
			token,
		});
		if (
			res.status === 200 &&
			Boolean(res.body?.result?.connected) === connected
		) {
			return res.body.result;
		}
		await Bun.sleep(75);
	}
	throw new Error(
		`device ${device} did not become ${connected ? "connected" : "disconnected"}`,
	);
}

async function waitForLog(
	client: ApiClient,
	token: string,
	device: string,
	predicate: (parsed: unknown, message: string) => boolean,
	timeoutMs = 8000,
): Promise<{ message: string; parsed: unknown }> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const res = await client.get<{
			result: { logs: { message: string }[] };
		}>(`/v1/projects/${PROJECT_SLUG}/devices/${device}/logs?limit=100`, {
			token,
		});
		if (res.status === 200) {
			for (const log of res.body?.result?.logs ?? []) {
				let parsed: unknown;
				try {
					parsed = JSON.parse(log.message);
				} catch {
					parsed = undefined;
				}
				if (predicate(parsed, log.message)) {
					return { message: log.message, parsed };
				}
			}
		}
		await Bun.sleep(75);
	}
	throw new Error(`timed out waiting for log on device ${device}`);
}

async function waitForKv(
	client: ApiClient,
	token: string,
	device: string,
	expected: Map<string, unknown>,
	timeoutMs = 8000,
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const res = await client.get<{
			result: {
				entries: { key: string; value: string | null }[];
			};
		}>(`/v1/projects/${PROJECT_SLUG}/devices/${device}/kv`, {
			token,
		});
		if (res.status === 200) {
			const entries = new Map(
				(res.body?.result?.entries ?? []).map((entry) => [
					entry.key,
					entry.value,
				]),
			);
			let allPresent = true;
			for (const [key, value] of expected) {
				const raw = entries.get(key);
				if (raw === undefined) {
					allPresent = false;
					break;
				}
				try {
					if (JSON.stringify(JSON.parse(raw)) !== JSON.stringify(value)) {
						allPresent = false;
						break;
					}
				} catch {
					allPresent = false;
					break;
				}
			}
			if (allPresent) return;
		}
		await Bun.sleep(75);
	}
	throw new Error("timed out waiting for KV entries on source device");
}

async function extractArchiveDb(
	archivePath: string,
	passphrase: string,
	dest: string,
): Promise<{
	manifest: Record<string, unknown>;
	files: number;
	bytes: number;
}> {
	let saved = false;
	const verified = await verifyBackupArchive({
		path: archivePath,
		passphrase,
		onEntry: async (entry, stream) => {
			if (entry.path !== "data/devicesdk.sqlite") return;
			const chunks: Uint8Array[] = [];
			let total = 0;
			for await (const chunk of stream.chunks()) {
				chunks.push(chunk);
				total += chunk.byteLength;
			}
			const data = new Uint8Array(total);
			let offset = 0;
			for (const chunk of chunks) {
				data.set(chunk, offset);
				offset += chunk.byteLength;
			}
			await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
			await writeFile(dest, data, { mode: 0o600 });
			saved = true;
		},
	});
	check(saved, "archive did not contain data/devicesdk.sqlite");
	return {
		manifest: verified.manifest as unknown as Record<string, unknown>,
		files: verified.verified.files,
		bytes: verified.verified.bytes,
	};
}

async function assertArchiveDbMatchesManifest(
	archiveDbPath: string,
	manifest: {
		counts: Record<string, number>;
	},
): Promise<void> {
	const db = new Database(archiveDbPath, { readonly: true });
	try {
		const rows = db.query("PRAGMA integrity_check").all() as {
			integrity_check: string;
		}[];
		const integrity = rows.map((row) => row.integrity_check).join("; ");
		check(
			integrity === "ok",
			`archive DB integrity_check failed: ${integrity}`,
		);
		for (const [table, expected] of Object.entries(manifest.counts)) {
			const row = db
				.query(`SELECT COUNT(*) AS count FROM "${table}"`)
				.get() as {
				count: number;
			};
			check(
				row.count === expected,
				`archive DB table ${table} has ${row.count} rows, manifest says ${expected}`,
			);
		}
	} finally {
		db.close();
	}
}

export async function runRestoreDrill(
	options: RestoreDrillOptions = {},
): Promise<RestoreDrillResult> {
	const log = options.log ?? ((line: string) => console.log(line));
	const root = resolve(options.root ?? defaultDrillRoot());
	const runId = `run-${new Date()
		.toISOString()
		.replace(/[-:]/g, "")
		.replace(/\.\d{3}Z$/, "Z")}-${randomBytes(4).toString("hex")}`;
	const runDir = join(root, runId);
	const sourceDir = join(runDir, "source");
	const targetDir = join(runDir, "target");
	const tmpDir = join(runDir, "tmp");
	const inspectDir = join(runDir, "inspect");
	const artifactsDir = join(runDir, "artifacts");
	const rootExisted = existsSync(root);
	let sourceServer: ServerHandle | undefined;
	let targetServer: ServerHandle | undefined;
	let removed = false;
	const checks: string[] = [];
	let result: RestoreDrillResult | undefined;

	try {
		await mkdir(root, { recursive: true, mode: 0o700 });
		await mkdir(runDir, { recursive: true, mode: 0o700 });
		await chmod(runDir, 0o700);
		await mkdir(tmpDir, { recursive: true, mode: 0o700 });
		await mkdir(inspectDir, { recursive: true, mode: 0o700 });
		await mkdir(artifactsDir, { recursive: true, mode: 0o700 });
		await mkdir(sourceDir, { recursive: true, mode: 0o700 });
		await mkdir(targetDir, { recursive: true, mode: 0o700 });

		const passphrase = randomBytes(24).toString("base64url");
		const passFile = join(artifactsDir, "passphrase.txt");
		await writeFile(passFile, `${passphrase}\n`, { mode: 0o600 });
		const secretValue = `secret-token-${runId}-9f2a`;
		const secondSecretValue = `second-secret-${runId}-7c1b`;
		const kvSeed = new Map<string, unknown>([
			["setpoint", { target: 22.5, mode: "auto", label: "sala" }],
			["boot-count", 7],
			["helpers/note", `restored-kv-${runId}`],
		]);

		log(`[restore-drill] run ${runId} in ${runDir}`);
		log("[restore-drill] booting source server (TLS + OTA keys)");
		sourceServer = await startServer(sourceDir, "source", runDir);
		const source = new ApiClient(sourceServer.baseUrl, sourceServer.caPem);

		// --- seed synthetic state through the public API/runtime -------------
		const email = `drill-${runId}@example.com`;
		const reg = await source.post<{
			result: { user: { id: string; email: string } };
		}>("/v1/auth/register", {
			body: { email, password: "password123", name: "Drill Owner" },
		});
		expectStatus(reg, 200, "register");
		const setCookie = reg.headers.get("set-cookie") ?? "";
		const sessionMatch = setCookie.match(/devicesdk-session=([^;]+)/);
		check(sessionMatch, "register did not return a session cookie");
		const sessionToken = decodeURIComponent(sessionMatch[1] as string);

		const createAdmin = await source.post<{
			result: { token: string; scopes: string[] };
		}>("/v1/tokens", {
			token: sessionToken,
			body: { description: "drill-admin", scopes: ["admin"] },
		});
		expectStatus(createAdmin, 201, "create admin token");
		const adminToken = createAdmin.body.result.token;
		const createRead = await source.post<{
			result: { token: string; scopes: string[] };
		}>("/v1/tokens", {
			token: sessionToken,
			body: { description: "drill-read", scopes: ["read"] },
		});
		expectStatus(createRead, 201, "create read token");
		const readToken = createRead.body.result.token;

		expectStatus(
			await source.post("/v1/projects", {
				token: adminToken,
				body: {
					project_slug: PROJECT_SLUG,
					name: "Drill Home",
					description: "disposable restore drill project",
				},
			}),
			201,
			"create project",
		);
		for (const device of [SENSOR, RELAY]) {
			expectStatus(
				await source.post(`/v1/projects/${PROJECT_SLUG}/devices`, {
					token: adminToken,
					body: { device_id: device, name: device },
				}),
				201,
				`create device ${device}`,
			);
		}

		const sensorTokenRes = await source.post<{
			result: { token: string };
		}>(`/v1/projects/${PROJECT_SLUG}/devices/${SENSOR}/token`, {
			token: adminToken,
		});
		expectStatus(sensorTokenRes, 200, "rotate sensor token");
		const sensorDeviceToken = sensorTokenRes.body.result.token;
		const relayTokenRes = await source.post<{
			result: { token: string };
		}>(`/v1/projects/${PROJECT_SLUG}/devices/${RELAY}/token`, {
			token: adminToken,
		});
		expectStatus(relayTokenRes, 200, "rotate relay token");
		const relayDeviceToken = relayTokenRes.body.result.token;

		const envSet = await source.put<{
			result: { secret_keys: string[] };
		}>(`/v1/projects/${PROJECT_SLUG}/env`, {
			token: adminToken,
			body: {
				vars: {
					PUBLIC_VAR: PUBLIC_VALUE,
					SECRET_TOKEN: { value: secretValue, secret: true },
					SECOND_SECRET: { value: secondSecretValue, secret: true },
				},
			},
		});
		expectStatus(envSet, 200, "set env vars");
		check(
			envSet.body.result.secret_keys.includes("SECRET_TOKEN") &&
				envSet.body.result.secret_keys.includes("SECOND_SECRET"),
			"secret env flags were not recorded",
		);

		const uploadV1 = await source.put<{
			result: { version_id: string };
		}>(`/v1/projects/${PROJECT_SLUG}/devices/${SENSOR}/script`, {
			token: adminToken,
			body: {
				script: scriptSource(SENSOR_V1_MARKER, false),
				entrypoint: "DrillDeviceScript",
				message: "v1",
			},
		});
		expectStatus(uploadV1, 201, "upload sensor script v1");
		const sensorV1 = uploadV1.body.result.version_id;
		const sensorV2Script = scriptSource(SENSOR_V2_MARKER, true);
		const uploadV2 = await source.put<{
			result: { version_id: string };
		}>(`/v1/projects/${PROJECT_SLUG}/devices/${SENSOR}/script`, {
			token: adminToken,
			body: {
				script: sensorV2Script,
				entrypoint: "DrillDeviceScript",
				message: "v2",
			},
		});
		expectStatus(uploadV2, 201, "upload sensor script v2");
		const sensorV2 = uploadV2.body.result.version_id;
		const relayScript = scriptSource(RELAY_SCRIPT_MARKER, false);
		const uploadRelay = await source.put<{
			result: { version_id: string };
		}>(`/v1/projects/${PROJECT_SLUG}/devices/${RELAY}/script`, {
			token: adminToken,
			body: {
				script: relayScript,
				entrypoint: "DrillDeviceScript",
				message: "relay-v1",
			},
		});
		expectStatus(uploadRelay, 201, "upload relay script");
		const relayV1 = uploadRelay.body.result.version_id;

		const sourcePort = sourceServer.port;
		const wsUrl = (device: string) =>
			`wss://127.0.0.1:${sourcePort}/v1/projects/${PROJECT_SLUG}/devices/${device}/connect/websocket?versionId=latest`;
		const sensorSource = await DeviceConnection.open(
			wsUrl(SENSOR),
			sensorDeviceToken,
			sourceServer.caPem,
		);
		try {
			sensorSource.sendConnected();
			const status = await waitForDeviceStatus(
				source,
				adminToken,
				SENSOR,
				true,
			);
			check(
				status.firmware_version === "0.4.0" &&
					status.protocol === 1 &&
					status.device_type === "esp32c61",
				"source sensor handshake was not persisted",
			);
			await waitForLog(
				source,
				adminToken,
				SENSOR,
				(parsed) => Array.isArray(parsed) && parsed[0] === SENSOR_V2_MARKER,
			);
			for (const [key, value] of kvSeed) {
				sensorSource.send({
					type: "kv_put",
					payload: { key, value },
				});
			}
			await waitForKv(source, adminToken, SENSOR, kvSeed);
		} finally {
			await sensorSource.close();
		}
		await waitForDeviceStatus(source, adminToken, SENSOR, false);

		const relaySource = await DeviceConnection.open(
			wsUrl(RELAY),
			relayDeviceToken,
			sourceServer.caPem,
		);
		try {
			relaySource.sendConnected();
			await waitForDeviceStatus(source, adminToken, RELAY, true);
			await waitForLog(
				source,
				adminToken,
				RELAY,
				(parsed) => Array.isArray(parsed) && parsed[0] === RELAY_SCRIPT_MARKER,
			);
		} finally {
			await relaySource.close();
		}
		await waitForDeviceStatus(source, adminToken, RELAY, false);
		checks.push("source-seeded");

		const sourceKeys = await source.get<{
			result: {
				active: { key_id: string; public_pem: string };
				standby: { key_id: string; public_pem: string };
				trust_seq: number;
			};
		}>("/v1/admin/ota/keys", { token: adminToken });
		expectStatus(sourceKeys, 200, "source OTA keys");
		const sourceTrust = await source.get<{
			result: { items: Record<string, unknown>[] };
		}>("/v1/admin/ota/trust", { token: adminToken });
		expectStatus(sourceTrust, 200, "source OTA trust");
		const sourceTls = await source.get<{
			result: Record<string, unknown>;
		}>("/v1/admin/tls", { token: adminToken });
		expectStatus(sourceTls, 200, "source TLS status");
		const sourceEnv = await source.get<{
			result: { vars: { key: string; secret: boolean }[] };
		}>(`/v1/projects/${PROJECT_SLUG}/env`, { token: readToken });
		expectStatus(sourceEnv, 200, "source env list");
		check(
			!sourceEnv.text.includes(secretValue) &&
				!sourceEnv.text.includes(secondSecretValue),
			"source env list leaked a secret value",
		);

		// --- backup through the real admin endpoint --------------------------
		log("[restore-drill] creating encrypted backup via POST /v1/admin/backup");
		const backupRes = await source.post<{
			result: {
				backup: {
					id: string;
					file: string;
					sha256: string;
					size: number;
					encrypted: boolean;
					counts: Record<string, number>;
				};
			};
		}>("/v1/admin/backup", {
			token: adminToken,
			body: { passphrase, note: "restore drill fixture" },
		});
		expectStatus(backupRes, 201, "create backup");
		const backup = backupRes.body.result.backup;
		check(backup.encrypted, "backup should be encrypted with the passphrase");
		check(
			!JSON.stringify(backup).includes(secretValue) &&
				!JSON.stringify(backup).includes(secondSecretValue),
			"backup metadata leaked a secret env value",
		);

		const download = await fetch(
			`${sourceServer.baseUrl}/v1/admin/backups/${backup.id}`,
			{
				headers: { Authorization: `Bearer ${adminToken}` },
				tls: { ca: sourceServer.caPem },
			} as unknown as RequestInit,
		);
		check(
			download.status === 200,
			`backup download failed: HTTP ${download.status}`,
		);
		const archiveBytes = new Uint8Array(await download.arrayBuffer());
		check(
			download.headers.get("x-backup-sha256") === backup.sha256,
			"download sha256 header differs from backup metadata",
		);
		check(
			sha256Hex(archiveBytes) === backup.sha256,
			"downloaded archive bytes do not match backup sha256",
		);
		const archivePath = join(artifactsDir, "backup.tar.gz");
		await writeFile(archivePath, archiveBytes, { mode: 0o600 });

		const archiveDbPath = join(inspectDir, "archive-devicesdk.sqlite");
		const verify = await extractArchiveDb(
			archivePath,
			passphrase,
			archiveDbPath,
		);
		const manifest = verify.manifest as unknown as {
			entries: { path: string; kind: string; sha256: string; size: number }[];
			counts: Record<string, number>;
			totals: { files: number; bytes: number };
			missing_files?: string[];
		};
		check(
			verify.files === manifest.totals.files &&
				verify.bytes === manifest.totals.bytes,
			"manifest totals do not match verified archive bytes",
		);
		check(
			!JSON.stringify(manifest).includes(secretValue) &&
				!JSON.stringify(manifest).includes(secondSecretValue),
			"manifest JSON leaked a secret env value",
		);
		const entryPaths = new Set(manifest.entries.map((entry) => entry.path));
		for (const requiredPath of [
			"data/devicesdk.sqlite",
			"data/.api-token-secret",
			"data/.ota-signing-key",
			"data/.ota-signing-key.pub",
			"data/.ota-signing-key.standby",
			"data/.ota-signing-key.standby.pub",
			"data/tls/ca.pem",
			"data/tls/ca-standby.pem",
			"data/tls/ca-standby-cross.pem",
			"data/tls/server.pem",
		]) {
			check(
				entryPaths.has(requiredPath),
				`backup archive is missing ${requiredPath}`,
			);
		}
		for (const [version, device] of [
			[sensorV1, SENSOR],
			[sensorV2, SENSOR],
			[relayV1, RELAY],
		] as const) {
			check(
				[...entryPaths].some(
					(path) =>
						path.startsWith("scripts/") &&
						path.endsWith(`/${device}/${version}.js`),
				),
				`backup archive is missing script version ${version} for ${device}`,
			);
		}
		check(
			![...entryPaths].some(
				(path) => path.startsWith("firmwares/") || path.startsWith("backups/"),
			),
			"backup archive unexpectedly contains caches or nested backups",
		);
		await assertArchiveDbMatchesManifest(archiveDbPath, manifest);
		checks.push("backup-archive-verified");

		// Source DB digests are taken once the server is stopped (consistent WAL).
		log("[restore-drill] stopping source server");
		await sourceServer.stop();
		sourceServer = undefined;
		const sourceDbPath = join(sourceDir, "devicesdk.sqlite");
		const sourceDb = new Database(sourceDbPath);
		let sourceDigests: Record<string, { count: number; sha256: string }>;
		try {
			const rows = sourceDb.query("PRAGMA integrity_check").all() as {
				integrity_check: string;
			}[];
			const integrity = rows.map((row) => row.integrity_check).join("; ");
			check(
				integrity === "ok",
				`source DB integrity_check failed: ${integrity}`,
			);
			sourceDigests = tableDigests(sourceDb);
		} finally {
			sourceDb.close();
		}
		const archiveDb = new Database(archiveDbPath, { readonly: true });
		let archiveDigests: Record<string, { count: number; sha256: string }>;
		try {
			archiveDigests = tableDigests(archiveDb);
		} finally {
			archiveDb.close();
		}
		digestsEqual(sourceDigests, archiveDigests, "source vs archive");
		checks.push("source-equals-archive");

		// --- negative restore cases on fresh disposable targets --------------
		log("[restore-drill] checking negative restore cases");
		const restoreEnv = (dataDir: string) =>
			childEnv({
				DATA_DIR: dataDir,
				MIGRATIONS_DIR: join(SERVER_DIR, "migrations"),
				TMPDIR: tmpDir,
			});
		const restoreArgs = (args: string[], dataDir: string) =>
			runCommand(BUN_BIN, ["run", "restore", "--", ...args], {
				cwd: SERVER_DIR,
				env: restoreEnv(dataDir),
				timeoutMs: 60_000,
			});
		const assertRejected = async (
			label: string,
			args: string[],
			pattern: RegExp,
		): Promise<{ exitCode: number; matched: string }> => {
			const target = join(runDir, `negative-${label}`);
			await mkdir(target, { recursive: true, mode: 0o700 });
			const res = await restoreArgs(args, target);
			check(
				res.exitCode !== 0,
				`negative case ${label}: restore unexpectedly succeeded\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
			);
			const combined = `${res.stdout}\n${res.stderr}`;
			const match = combined.match(pattern);
			check(
				match,
				`negative case ${label}: output did not match ${pattern}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
			);
			const leftovers = existsSync(target) ? await readdir(target) : [];
			check(
				leftovers.length === 0,
				`negative case ${label}: partial state left in target: ${leftovers.join(", ")}`,
			);
			return { exitCode: res.exitCode, matched: match[0] };
		};

		const missingPassphrase = await assertRejected(
			"missing-passphrase",
			[archivePath],
			/Error \[passphrase_required\]|passphrase_required/i,
		);
		check(
			missingPassphrase.exitCode === 3,
			`missing-passphrase should exit 3, got ${missingPassphrase.exitCode}`,
		);
		const passBody = await readFile(passFile, "utf-8");
		const wrongPassFile = join(artifactsDir, "wrong-passphrase.txt");
		await writeFile(wrongPassFile, "wrong-passphrase-not-it\n", {
			mode: 0o600,
		});
		const wrongPassphrase = await assertRejected(
			"wrong-passphrase",
			[archivePath, "--passphrase-file", wrongPassFile],
			/Error \[passphrase_failed\]|passphrase_failed/i,
		);

		const truncatedPath = join(artifactsDir, "truncated.tar.gz");
		await writeFile(
			truncatedPath,
			archiveBytes.subarray(
				0,
				Math.max(1, Math.floor(archiveBytes.length / 2)),
			),
			{ mode: 0o600 },
		);
		const truncatedArchive = await assertRejected(
			"truncated",
			[truncatedPath, "--passphrase-file", passFile],
			/Error \[(?:passphrase_failed|corrupt_archive|checksum_mismatch|invalid_format)\]/,
		);
		const tamperedBytes = new Uint8Array(archiveBytes);
		const tamperIndex = Math.min(
			tamperedBytes.length - 17,
			60 + Math.floor((tamperedBytes.length - 80) / 2),
		);
		tamperedBytes[tamperIndex] = (tamperedBytes[tamperIndex] as number) ^ 0xff;
		const tamperedPath = join(artifactsDir, "tampered.tar.gz");
		await writeFile(tamperedPath, tamperedBytes, { mode: 0o600 });
		const tamperedArchive = await assertRejected(
			"tampered",
			[tamperedPath, "--passphrase-file", passFile],
			/Error \[(?:passphrase_failed|corrupt_archive|checksum_mismatch)\]/,
		);
		check(
			passBody.trim() === passphrase,
			"passphrase file was not written intact",
		);

		const dryRunTarget = join(runDir, "negative-dry-run");
		await mkdir(dryRunTarget, { recursive: true, mode: 0o700 });
		const dryRun = await restoreArgs(
			[archivePath, "--dry-run", "--passphrase-file", passFile],
			dryRunTarget,
		);
		check(dryRun.exitCode === 0, `dry-run failed: ${dryRun.stderr}`);
		check(
			/dry run/i.test(dryRun.stdout),
			`dry-run output did not mention dry run:\n${dryRun.stdout}`,
		);
		check(
			(await readdir(dryRunTarget)).length === 0,
			"dry-run wrote to the target DATA_DIR",
		);
		checks.push("negative-cases-rejected");
		checks.push("dry-run-write-free");

		// --- real offline restore into the second DATA_DIR -------------------
		log("[restore-drill] restoring archive into fresh target DATA_DIR");
		const restore = await restoreArgs(
			[archivePath, "--passphrase-file", passFile],
			targetDir,
		);
		if (restore.exitCode !== 0) {
			throw new Error(
				`restore failed with exit ${restore.exitCode}\nstdout:\n${restore.stdout}\nstderr:\n${restore.stderr}`,
			);
		}
		check(
			/Verified \d+ files/.test(restore.stdout) &&
				restore.stdout.includes("Restore complete"),
			`restore output did not report verification/completion:\n${restore.stdout}`,
		);
		const targetEntries = await readdir(targetDir);
		const debris = targetEntries.filter(
			(name) =>
				name.startsWith(".restore-") ||
				name === "server.pid" ||
				name === ".restore.lock",
		);
		check(
			debris.length === 0,
			`restore left transient files behind: ${debris.join(", ")}`,
		);

		// Compare every restored file to the manifest hash (before boot can touch anything).
		for (const entry of manifest.entries) {
			const relative = entry.path.startsWith("data/")
				? entry.path.slice("data/".length)
				: entry.path;
			const abs = join(targetDir, relative);
			const info = await stat(abs);
			check(info.isFile(), `restored path is not a file: ${relative}`);
			check(
				(info.mode & 0o777) === 0o600,
				`restored file ${relative} mode is ${(info.mode & 0o777).toString(8)}, expected 600`,
			);
			const data = await readFile(abs);
			check(
				sha256Hex(data) === entry.sha256,
				`restored file ${relative} sha256 differs from manifest`,
			);
		}
		const restoredDb = new Database(join(targetDir, "devicesdk.sqlite"));
		let restoredDigests: Record<string, { count: number; sha256: string }>;
		try {
			const rows = restoredDb.query("PRAGMA integrity_check").all() as {
				integrity_check: string;
			}[];
			const integrity = rows.map((row) => row.integrity_check).join("; ");
			check(
				integrity === "ok",
				`restored DB integrity_check failed: ${integrity}`,
			);
			for (const [table, expected] of Object.entries(manifest.counts)) {
				const row = restoredDb
					.query(`SELECT COUNT(*) AS count FROM "${table}"`)
					.get() as { count: number };
				check(
					row.count === expected,
					`restored DB table ${table} has ${row.count} rows, manifest says ${expected}`,
				);
			}
			restoredDigests = tableDigests(restoredDb);

			const envRows = restoredDb
				.query(
					`SELECT key, value, secret FROM project_env_vars
					 WHERE project_id = (SELECT id FROM projects WHERE project_slug = ?1)`,
				)
				.all(PROJECT_SLUG) as { key: string; value: string; secret: number }[];
			const byKey = new Map(envRows.map((row) => [row.key, row]));
			check(
				byKey.get("PUBLIC_VAR")?.value === PUBLIC_VALUE &&
					byKey.get("PUBLIC_VAR")?.secret === 0,
				"public env var was not preserved in plaintext",
			);
			for (const [key, plaintext] of [
				["SECRET_TOKEN", secretValue],
				["SECOND_SECRET", secondSecretValue],
			] as const) {
				const row = byKey.get(key);
				check(row && row.secret === 1, `${key} is not marked secret`);
				check(
					row.value.startsWith("enc:v1:"),
					`${key} is not encrypted at rest in the restored DB`,
				);
				check(
					!row.value.includes(plaintext),
					`${key} ciphertext contains the plaintext value`,
				);
			}
		} finally {
			restoredDb.close();
		}
		digestsEqual(archiveDigests, restoredDigests, "restored vs archive");
		checks.push("restored-files-and-db-verified");

		// --- boot the restored instance --------------------------------------
		log("[restore-drill] booting restored server on the second DATA_DIR");
		targetServer = await startServer(targetDir, "restored", runDir);
		const restored = new ApiClient(targetServer.baseUrl, targetServer.caPem);

		const health = await restored.get("/health");
		expectStatus(health, 200, "restored health");
		const restoredProject = await restored.get<{
			result: { projects?: unknown[]; items?: unknown[] };
		}>("/v1/projects", { token: adminToken });
		expectStatus(restoredProject, 200, "restored projects with admin token");
		check(
			restoredProject.text.includes(PROJECT_SLUG),
			"restored admin API token did not see the project",
		);
		const restoredRead = await restored.get("/v1/projects", {
			token: readToken,
		});
		expectStatus(restoredRead, 200, "restored projects with read token");
		const readAdmin = await restored.get("/v1/admin/ota/keys", {
			token: readToken,
		});
		expectStatus(readAdmin, 403, "read token denied admin route");
		checks.push("api-tokens-restored");

		// Env vars API still hides values, while the DB keeps only ciphertext.
		const restoredEnv = await restored.get<{
			result: { vars: { key: string; secret: boolean }[] };
		}>(`/v1/projects/${PROJECT_SLUG}/env`, { token: readToken });
		expectStatus(restoredEnv, 200, "restored env list");
		check(
			!restoredEnv.text.includes(secretValue) &&
				!restoredEnv.text.includes(secondSecretValue),
			"restored env list leaked a secret value",
		);
		const envVars = restoredEnv.body.result.vars;
		check(
			envVars.find((v) => v.key === "PUBLIC_VAR")?.secret === false &&
				envVars.find((v) => v.key === "SECRET_TOKEN")?.secret === true &&
				envVars.find((v) => v.key === "SECOND_SECRET")?.secret === true,
			"restored env var secret flags changed",
		);
		checks.push("env-secrets-hidden-and-encrypted");

		// OTA keys + trust history are identical and every signature verifies.
		const restoredKeys = await restored.get<{
			result: {
				active: { key_id: string; public_pem: string };
				standby: { key_id: string; public_pem: string };
				trust_seq: number;
			};
		}>("/v1/admin/ota/keys", { token: adminToken });
		expectStatus(restoredKeys, 200, "restored OTA keys");
		check(
			JSON.stringify(restoredKeys.body.result) ===
				JSON.stringify(sourceKeys.body.result),
			"OTA signing keys changed across restore",
		);
		const restoredTrust = await restored.get<{
			result: { items: Record<string, unknown>[] };
		}>("/v1/admin/ota/trust", { token: adminToken });
		expectStatus(restoredTrust, 200, "restored OTA trust");
		check(
			JSON.stringify(restoredTrust.body.result.items) ===
				JSON.stringify(sourceTrust.body.result.items),
			"OTA trust history changed across restore",
		);
		check(
			restoredTrust.body.result.items.length > 0,
			"no OTA trust documents were restored",
		);
		const publicKeys = new Map<string, string>([
			[
				restoredKeys.body.result.active.key_id,
				restoredKeys.body.result.active.public_pem,
			],
			[
				restoredKeys.body.result.standby.key_id,
				restoredKeys.body.result.standby.public_pem,
			],
		]);
		const activeSpkiB64 = Buffer.from(
			pemToDer(restoredKeys.body.result.active.public_pem),
		).toString("base64");
		const standbySpkiB64 = Buffer.from(
			pemToDer(restoredKeys.body.result.standby.public_pem),
		).toString("base64");
		for (const row of restoredTrust.body.result.items) {
			const keyId = String(row.key_id);
			const doc = String(row.doc);
			const signature = String(row.signature);
			const publicPem = publicKeys.get(keyId);
			check(publicPem, `trust doc references unknown key ${keyId}`);
			check(
				verifyEcdsaDer(publicPem, doc, signature),
				`trust_seq ${String(row.trust_seq)} signature failed verification`,
			);
			const parsed = JSON.parse(doc) as {
				type: string;
				key_id: string;
				trust_seq: number;
				ota_keys: string[];
				cas: string[];
			};
			check(
				parsed.type === "trust_update" &&
					parsed.key_id === keyId &&
					parsed.trust_seq === row.trust_seq,
				`trust doc ${String(row.trust_seq)} metadata does not match row`,
			);
			check(
				parsed.ota_keys.includes(activeSpkiB64) &&
					parsed.ota_keys.includes(standbySpkiB64),
				"trust doc does not carry the active + standby OTA keys",
			);
			check(parsed.cas.length > 0, "trust doc has no TLS CA slots");
		}
		const restoredReleases = await restored.get("/v1/admin/ota/releases", {
			token: adminToken,
		});
		expectStatus(restoredReleases, 200, "restored OTA availability");
		checks.push("ota-keys-trust-signatures-restored");

		// TLS material is preserved and the certificate chain validates.
		const restoredTls = await restored.get<{
			result: Record<string, unknown>;
		}>("/v1/admin/tls", { token: adminToken });
		expectStatus(restoredTls, 200, "restored TLS status");
		check(
			JSON.stringify(restoredTls.body.result) ===
				JSON.stringify(sourceTls.body.result),
			"TLS identity changed across restore",
		);
		const caPem = String(restoredTls.body.result.ca_pem);
		const leafPem = String(restoredTls.body.result.leaf_pem);
		const standbyCaPem = String(restoredTls.body.result.standby_ca_pem);
		const leafCert = new X509Certificate(leafPem);
		const caCert = new X509Certificate(caPem);
		const standbyCaCert = new X509Certificate(standbyCaPem);
		check(
			leafCert.verify(caCert.publicKey),
			"restored leaf is not signed by restored CA",
		);
		check(caCert.verify(caCert.publicKey), "restored CA is not self-signed");
		check(
			standbyCaCert.verify(standbyCaCert.publicKey),
			"restored standby CA is not self-signed",
		);
		const caDers = [
			caCert.raw.toString("base64"),
			standbyCaCert.raw.toString("base64"),
		];
		const latestDocRow = restoredTrust.body.result.items.at(-1) as
			| Record<string, unknown>
			| undefined;
		const latestDoc = JSON.parse(String(latestDocRow?.doc)) as {
			cas: string[];
		};
		for (const caDer of caDers) {
			check(
				latestDoc.cas.includes(caDer),
				"latest trust_update omits an active/standby TLS CA",
			);
		}
		checks.push("tls-identity-and-chain-restored");

		// Scripts and every version blob survived.
		const listVersions = await restored.get<{
			result: { version_id: string; is_current: boolean; message: string }[];
		}>(`/v1/projects/${PROJECT_SLUG}/devices/${SENSOR}/script/versions`, {
			token: readToken,
		});
		expectStatus(listVersions, 200, "restored sensor versions");
		const versions = listVersions.body.result;
		check(
			versions.length === 2 &&
				versions.some((v) => v.version_id === sensorV1 && !v.is_current) &&
				versions.some((v) => v.version_id === sensorV2 && v.is_current),
			"restored sensor script versions do not match",
		);
		const currentScript = await restored.get<{
			result: { version_id: string; script: string };
		}>(`/v1/projects/${PROJECT_SLUG}/devices/${SENSOR}/script`, {
			token: readToken,
		});
		expectStatus(currentScript, 200, "restored current script");
		check(
			currentScript.body.result.version_id === sensorV2 &&
				currentScript.body.result.script === sensorV2Script,
			"restored sensor current script content changed",
		);
		const relayVersions = await restored.get<{
			result: { version_id: string; is_current: boolean }[];
		}>(`/v1/projects/${PROJECT_SLUG}/devices/${RELAY}/script/versions`, {
			token: readToken,
		});
		expectStatus(relayVersions, 200, "restored relay versions");
		check(
			relayVersions.body.result.length === 1 &&
				relayVersions.body.result[0]?.version_id === relayV1 &&
				relayVersions.body.result[0]?.is_current === true,
			"restored relay script version does not match",
		);
		checks.push("scripts-and-versions-restored");

		// KV rows are preserved through both REST and the restored runtime.
		const restoredKv = await restored.get<{
			result: { entries: { key: string; value: string }[] };
		}>(`/v1/projects/${PROJECT_SLUG}/devices/${SENSOR}/kv`, {
			token: readToken,
		});
		expectStatus(restoredKv, 200, "restored KV list");
		const kvEntries = new Map(
			restoredKv.body.result.entries.map((entry) => [
				entry.key,
				JSON.parse(entry.value) as unknown,
			]),
		);
		for (const [key, value] of kvSeed) {
			check(
				JSON.stringify(kvEntries.get(key)) === JSON.stringify(value),
				`restored KV key ${key} changed`,
			);
		}
		checks.push("kv-restored");

		// --- simulated device reconnects with its old token ------------------
		log("[restore-drill] reconnecting simulated device to restored instance");
		const restoredWsUrl = `wss://127.0.0.1:${targetServer.port}/v1/projects/${PROJECT_SLUG}/devices/${SENSOR}/connect/websocket?versionId=latest`;
		const sensorRestored = await DeviceConnection.open(
			restoredWsUrl,
			sensorDeviceToken,
			targetServer.caPem,
		);
		try {
			sensorRestored.sendConnected();
			const status = await waitForDeviceStatus(
				restored,
				adminToken,
				SENSOR,
				true,
			);
			check(
				status.firmware_version === "0.4.0" &&
					status.protocol === 1 &&
					status.device_type === "esp32c61",
				"restored device handshake was not persisted",
			);
			const probeType = `drill-restored-${runId}`;
			sensorRestored.send({ type: probeType, payload: {} });
			await waitForLog(
				restored,
				adminToken,
				SENSOR,
				(parsed) =>
					Array.isArray(parsed) &&
					parsed[0] === "msg-probe" &&
					parsed[1] === probeType,
			);
			sensorRestored.send({ type: "probe_env", payload: {} });
			const envLog = await waitForLog(
				restored,
				adminToken,
				SENSOR,
				(parsed) => Array.isArray(parsed) && parsed[0] === "env-probe",
			);
			const parsedEnv = envLog.parsed as unknown[];
			check(
				parsedEnv[1] === sha256Hex(secretValue) &&
					parsedEnv[2] === sha256Hex(secretValue) &&
					parsedEnv[3] === sha256Hex(secondSecretValue) &&
					parsedEnv[4] === PUBLIC_VALUE &&
					parsedEnv[5] === true,
				`restored runtime decrypted env vars incorrectly: ${envLog.message}`,
			);
			for (const [key, value] of kvSeed) {
				sensorRestored.send({
					type: "kv_read",
					payload: { key },
				});
				const kvLog = await waitForLog(
					restored,
					adminToken,
					SENSOR,
					(parsed) =>
						Array.isArray(parsed) &&
						parsed[0] === "kv-read" &&
						parsed[1] === key,
				);
				const parsedKv = kvLog.parsed as unknown[];
				const loaded = JSON.parse(String(parsedKv[2])) as unknown;
				check(
					JSON.stringify(loaded) === JSON.stringify(value),
					`restored runtime read wrong KV value for ${key}`,
				);
			}
		} finally {
			await sensorRestored.close();
		}
		await waitForDeviceStatus(restored, adminToken, SENSOR, false);

		const relayRestored = await DeviceConnection.open(
			`wss://127.0.0.1:${targetServer.port}/v1/projects/${PROJECT_SLUG}/devices/${RELAY}/connect/websocket?versionId=latest`,
			relayDeviceToken,
			targetServer.caPem,
		);
		try {
			relayRestored.sendConnected();
			await waitForDeviceStatus(restored, adminToken, RELAY, true);
			const relayProbe = `drill-restored-relay-${runId}`;
			relayRestored.send({ type: relayProbe, payload: {} });
			await waitForLog(
				restored,
				adminToken,
				RELAY,
				(parsed) =>
					Array.isArray(parsed) &&
					parsed[0] === "msg-probe" &&
					parsed[1] === relayProbe,
			);
		} finally {
			await relayRestored.close();
		}
		await waitForDeviceStatus(restored, adminToken, RELAY, false);

		// Device logs never contain the plaintext secret values.
		const logRes = await restored.get<{
			result: { logs: { message: string }[] };
		}>(`/v1/projects/${PROJECT_SLUG}/devices/${SENSOR}/logs?limit=100`, {
			token: adminToken,
		});
		expectStatus(logRes, 200, "restored sensor logs");
		check(
			!logRes.text.includes(secretValue) &&
				!logRes.text.includes(secondSecretValue),
			"restored device logs leaked a secret env value",
		);
		checks.push("restored-device-env-probe");
		checks.push("restored-device-kv-read");
		checks.push("restored-device-reconnect-old-credentials");

		log(`[restore-drill] OK: ${checks.length} checks passed`);

		result = {
			ok: true,
			runId,
			runDir,
			runDirRemoved: false,
			backupId: backup.id,
			backupSha256: backup.sha256,
			archiveFiles: verify.files,
			archiveBytes: verify.bytes,
			manifestCounts: manifest.counts,
			tableDigests: restoredDigests,
			checks,
			negativeCases: {
				missingPassphrase,
				truncatedArchive,
				tamperedArchive,
				wrongPassphrase,
			},
		};
	} finally {
		await sourceServer?.stop().catch(() => undefined);
		await targetServer?.stop().catch(() => undefined);
		if (!options.keep) {
			await rm(runDir, { recursive: true, force: true }).catch(() => undefined);
			removed = !existsSync(runDir);
			if (!rootExisted) {
				await rm(root).catch(() => undefined);
			}
		}
		if (result) result.runDirRemoved = removed;
	}
	if (!result) throw new Error("restore drill produced no result");
	return result;
}

function parseCli(argv: string[]): RestoreDrillOptions {
	const opts: RestoreDrillOptions = {};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i] as string;
		if (arg === "--keep") {
			opts.keep = true;
		} else if (arg === "--root") {
			const value = argv[++i];
			if (!value) throw new Error("--root needs a directory");
			opts.root = value;
		} else if (arg.startsWith("--root=")) {
			opts.root = arg.slice("--root=".length);
		} else if (arg === "--quiet") {
			opts.log = () => {};
		} else if (arg === "--help" || arg === "-h") {
			console.log(
				"Usage: bun scripts/restore-drill.ts [--root <dir>] [--keep] [--quiet]\n\n" +
					"Boots two disposable DeviceSDK servers, seeds synthetic state, takes an\n" +
					"encrypted backup, restores it offline into the second DATA_DIR and checks\n" +
					"integrity, secrets, OTA/TLS trust, tokens, scripts, KV and device runtime.\n" +
					"Run directory is deleted at the end unless --keep is passed.",
			);
			process.exit(0);
		} else {
			throw new Error(`Unknown option: ${arg}`);
		}
	}
	return opts;
}

if (import.meta.main) {
	runRestoreDrill(parseCli(process.argv.slice(2)))
		.then((result) => {
			console.log(
				JSON.stringify(
					{
						ok: result.ok,
						checks: result.checks,
						backupId: result.backupId,
						backupSha256: result.backupSha256,
						archiveFiles: result.archiveFiles,
						archiveBytes: result.archiveBytes,
						runDirRemoved: result.runDirRemoved,
					},
					null,
					2,
				),
			);
		})
		.catch((error) => {
			console.error(
				`[restore-drill] FAILED: ${error instanceof Error ? error.message : String(error)}`,
			);
			process.exit(1);
		});
}
