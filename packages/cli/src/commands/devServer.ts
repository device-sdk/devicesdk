import { createReadStream, existsSync, realpathSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import {
	parseDeviceHandshake,
	WS_CLOSE_FIRMWARE_TOO_OLD,
	WS_MAX_PAYLOAD_BYTES,
} from "@devicesdk/core";
import { type WebSocket, WebSocketServer } from "ws";

/**
 * Local HTTP + WebSocket server for `devicesdk dev`.
 *
 * Serves the built simulation SPA (embedded in the CLI package) and speaks the
 * same protocol the simulation UI has always used:
 *   GET  /api/devices          -> { devices: string[] }
 *   WS   /ws/<deviceId>        -> UI sends device_connected, then answers commands
 *
 * User scripts run in a worker thread on @devicesdk/core/engine. The parent
 * only routes frames and watches the worker heartbeat, so a synchronous loop
 * can be terminated and restarted without killing the CLI or the server.
 */

export interface DevServerLog {
	log(message: string): void;
	warn(message: string): void;
	emit(event: string, data: Record<string, unknown>): void;
}

export interface DevServerOptions {
	port: number;
	assetsDir: string;
	devices: string[];
	workerBundle: string;
	devVars: Record<string, string>;
	json: boolean;
	/** A script blocking the worker event loop for this long is killed. */
	blockTimeoutMs?: number;
	logger: DevServerLog;
}

interface DevConnection {
	ws: WebSocket;
	deviceId: string;
	capabilities?: string[];
	connected: boolean;
}

interface WorkerCommand {
	type: "command";
	deviceId: string;
	command: unknown;
}

interface WorkerText {
	type: "log" | "state" | "script_error" | "ready" | "heartbeat" | "tick";
	deviceId?: string | null;
	level?: string;
	message?: string;
	entityId?: string;
	value?: unknown;
	source?: string;
	hook?: string;
	name?: string;
	devices?: string[];
	now?: number;
}

const DEFAULT_BLOCK_TIMEOUT_MS = 10_000;
const WATCHDOG_INTERVAL_MS = 1_000;
const RESTART_DELAY_MS = 500;

const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".ico": "image/x-icon",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".map": "application/json; charset=utf-8",
	".wasm": "application/wasm",
	".webmanifest": "application/manifest+json",
};

export class DevEngineServer {
	private readonly options: DevServerOptions;
	private assetsRoot = "";
	private readonly connections = new Map<string, DevConnection>();
	private http: Server | null = null;
	private wss: WebSocketServer | null = null;
	private worker: Worker | null = null;
	private watchdog: ReturnType<typeof setInterval> | null = null;
	private startupTimer: ReturnType<typeof setTimeout> | null = null;
	private lastHeartbeat = Date.now();
	private workerReady = false;
	private restarting = false;
	private stopping = false;
	private restartAttempts = 0;
	private restartTimer: ReturnType<typeof setTimeout> | null = null;
	private readyAt = 0;
	/** Reason for the next restart, used in the reload event. */
	private pendingRestartReason: "reload" | "crash" | "blocked" | null = null;
	private reloadPending = false;
	private readonly blockTimeoutMs: number;

	constructor(options: DevServerOptions) {
		this.options = options;
		this.blockTimeoutMs = options.blockTimeoutMs ?? DEFAULT_BLOCK_TIMEOUT_MS;
	}

	get port(): number {
		const address = this.http?.address();
		return typeof address === "object" && address
			? address.port
			: this.options.port;
	}

	/** Actual bound address (null before start/after close). */
	get address(): { address: string; port: number } | null {
		const address = this.http?.address();
		return typeof address === "object" && address
			? { address: address.address, port: address.port }
			: null;
	}

	async start(): Promise<number> {
		this.assetsRoot = realpathSync(this.options.assetsDir);
		await new Promise<void>((resolve, reject) => {
			const server = createServer((req, res) => {
				try {
					this.handleHttp(req, res);
				} catch {
					if (!res.headersSent) {
						res.writeHead(500, {
							"content-type": "text/plain; charset=utf-8",
						});
						res.end("Internal dev server error");
					} else {
						res.destroy();
					}
				}
			});
			this.http = server;
			server.once("error", reject);
			server.listen(this.options.port, "127.0.0.1", () => {
				server.off("error", reject);
				resolve();
			});
		});

		this.wss = new WebSocketServer({
			noServer: true,
			maxPayload: WS_MAX_PAYLOAD_BYTES,
		});
		this.http?.on("upgrade", (req, socket, head) => {
			if (!this.hostAllowed(req.headers.host)) {
				socket.write("HTTP/1.1 421 Misdirected Request\r\n\r\n");
				socket.destroy();
				return;
			}
			if (!this.originAllowed(req.headers.origin)) {
				socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
				socket.destroy();
				return;
			}
			let pathname: string;
			try {
				pathname = new URL(req.url ?? "/", "http://localhost").pathname;
			} catch {
				socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
				socket.destroy();
				return;
			}
			const match = /^\/ws\/([^/]+)$/.exec(pathname);
			let deviceId = "";
			try {
				deviceId = match ? decodeURIComponent(match[1]) : "";
			} catch {
				socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
				socket.destroy();
				return;
			}
			if (!deviceId || !this.options.devices.includes(deviceId)) {
				socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
				socket.destroy();
				return;
			}
			this.wss?.handleUpgrade(req, socket, head, (ws) => {
				this.attachSocket(ws, deviceId);
			});
		});

		this.startWatchdog();
		this.spawnWorker();
		return this.port;
	}

	/**
	 * Test/internal hook: advances the worker engines to `now` and fires due
	 * crons. The dev UI never sends this; it keeps cron tests fast and
	 * deterministic without faking wall-clock timers in the parent.
	 */
	tick(now: number, deviceId?: string): void {
		this.worker?.postMessage({ type: "tick", now, deviceId });
	}

	/** Replaces the worker after a rebuild (same bundle path). */
	async reloadWorker(): Promise<void> {
		if (this.restarting) {
			this.reloadPending = true;
			return;
		}
		await this.restart("reload");
	}

	async close(): Promise<void> {
		this.stopping = true;
		if (this.restartTimer) {
			clearTimeout(this.restartTimer);
			this.restartTimer = null;
		}
		if (this.watchdog) {
			clearInterval(this.watchdog);
			this.watchdog = null;
		}
		if (this.startupTimer) {
			clearTimeout(this.startupTimer);
			this.startupTimer = null;
		}
		for (const connection of this.connections.values()) {
			try {
				connection.ws.close(1001, "dev server shutting down");
			} catch {
				/* already closed */
			}
		}
		this.connections.clear();
		const worker = this.worker;
		this.worker = null;
		if (worker) await worker.terminate().catch(() => undefined);
		await new Promise<void>((resolve) => {
			if (!this.wss) return resolve();
			for (const client of this.wss.clients) client.terminate();
			this.wss.close(() => resolve());
		});
		await new Promise<void>((resolve) => {
			const http = this.http;
			if (!http) return resolve();
			http.close(() => resolve());
			http.closeAllConnections?.();
		});
	}

	private allowedHosts(): Set<string> {
		const port = this.port;
		return new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]);
	}

	private hostAllowed(host: string | undefined): boolean {
		return host ? this.allowedHosts().has(host.toLowerCase()) : false;
	}

	private originAllowed(origin: string | undefined): boolean {
		if (!origin) return true; // non-browser clients omit Origin
		const port = this.port;
		return new Set([
			`http://localhost:${port}`,
			`http://127.0.0.1:${port}`,
			`http://[::1]:${port}`,
		]).has(origin.toLowerCase());
	}

	private isWithin(root: string, file: string): boolean {
		const normalize = (value: string) =>
			process.platform === "win32" ? value.toLowerCase() : value;
		const normalizedRoot = normalize(root);
		const normalizedFile = normalize(file);
		return (
			normalizedFile === normalizedRoot ||
			normalizedFile.startsWith(`${normalizedRoot}${path.sep}`)
		);
	}

	// ----------------------------------------------------------------- HTTP

	private handleHttp(
		req: import("node:http").IncomingMessage,
		res: import("node:http").ServerResponse,
	): void {
		if (!this.hostAllowed(req.headers.host)) {
			res.writeHead(421, { "content-type": "text/plain; charset=utf-8" });
			res.end("Misdirected request (host not allowed)");
			return;
		}
		let url: URL;
		try {
			url = new URL(req.url ?? "/", "http://localhost");
		} catch {
			res.writeHead(400);
			res.end("Bad request");
			return;
		}
		if (req.method !== "GET" && req.method !== "HEAD") {
			res.writeHead(405, { allow: "GET, HEAD" });
			res.end();
			return;
		}
		if (url.pathname === "/api/devices") {
			const body = JSON.stringify({ devices: this.options.devices });
			res.writeHead(200, {
				"content-type": "application/json; charset=utf-8",
				"cache-control": "no-store",
			});
			res.end(req.method === "HEAD" ? undefined : body);
			return;
		}
		if (url.pathname === "/health") {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ ok: true, app: "dev" }));
			return;
		}

		let relative: string;
		try {
			relative = decodeURIComponent(url.pathname).replace(/^\/+/, "");
		} catch {
			res.writeHead(400);
			res.end("Bad request");
			return;
		}
		const root = this.assetsRoot;
		let file = path.resolve(root, relative || "index.html");
		if (!this.isWithin(root, file)) {
			res.writeHead(403);
			res.end("Forbidden");
			return;
		}
		if (existsSync(file) && statSync(file).isDirectory()) {
			file = path.join(file, "index.html");
		}
		if (!existsSync(file)) {
			// SPA fallback for client-side routes.
			file = path.join(root, "index.html");
		}
		if (!existsSync(file)) {
			res.writeHead(404);
			res.end("Not found");
			return;
		}
		let real: string;
		try {
			real = realpathSync(file);
		} catch {
			res.writeHead(404);
			res.end("Not found");
			return;
		}
		if (!this.isWithin(this.assetsRoot, real)) {
			res.writeHead(403);
			res.end("Forbidden");
			return;
		}
		file = real;
		const type =
			MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
		res.writeHead(200, {
			"content-type": type,
			"cache-control": "no-store",
		});
		if (req.method === "HEAD") {
			res.end();
			return;
		}
		createReadStream(file)
			.on("error", () => res.destroy())
			.pipe(res);
	}

	// ------------------------------------------------------------------ WS

	private attachSocket(ws: WebSocket, deviceId: string): void {
		const previous = this.connections.get(deviceId);
		if (previous && previous.ws !== ws) {
			try {
				previous.ws.close(4001, "Replaced by a new dev connection");
			} catch {
				/* already closing */
			}
		}
		const connection: DevConnection = {
			ws,
			deviceId,
			connected: false,
		};
		this.connections.set(deviceId, connection);

		ws.on("message", (data) => {
			let frame: Record<string, unknown>;
			try {
				frame = JSON.parse(String(data)) as Record<string, unknown>;
			} catch {
				return;
			}
			if (typeof frame.type !== "string") return;

			if (frame.type === "device_connected" && !connection.connected) {
				if (this.connections.get(deviceId) !== connection) return;
				const parsed = parseDeviceHandshake(frame.payload);
				if (!parsed.ok) {
					this.options.logger.warn(parsed.message);
					try {
						ws.close(
							WS_CLOSE_FIRMWARE_TOO_OLD,
							parsed.message.slice(0, 120) || "firmware too old: reflash",
						);
					} catch {
						/* socket already closing/closed */
					}
					return;
				}
				connection.capabilities = [...parsed.matrix.capabilities];
				connection.connected = true;
				this.connectDevice(connection);
				return;
			}
			if (connection.connected) {
				this.worker?.postMessage({
					type: "response",
					deviceId,
					message: frame,
				});
			}
		});

		ws.on("close", () => {
			// A replaced socket closing must not tear down the engine that the
			// new connection already owns (the server guards with ws === deviceWs).
			if (this.connections.get(deviceId) !== connection) return;
			this.connections.delete(deviceId);
			this.worker?.postMessage({ type: "disconnect", deviceId });
		});
		ws.on("error", (error) => {
			if (
				(error as Error & { code?: string }).code ===
				"WS_ERR_UNSUPPORTED_MESSAGE_LENGTH"
			) {
				this.options.logger.warn(
					`[${deviceId}] WebSocket frame exceeded max payload (${WS_MAX_PAYLOAD_BYTES} bytes); closing connection`,
				);
			}
			/* close follows */
		});
	}

	private connectDevice(connection: DevConnection): void {
		if (!this.workerReady) return;
		this.worker?.postMessage({
			type: "connect",
			deviceId: connection.deviceId,
			capabilities: connection.capabilities,
			vars: this.options.devVars,
		});
	}

	private reconnectSockets(): void {
		for (const connection of this.connections.values()) {
			if (connection.connected) this.connectDevice(connection);
		}
	}

	// -------------------------------------------------------------- worker

	private spawnWorker(): void {
		const worker = new Worker(pathToFileURL(this.options.workerBundle), {
			execArgv: [],
		});
		this.worker = worker;
		this.workerReady = false;
		this.lastHeartbeat = Date.now();

		worker.on("message", (message: WorkerText) => {
			this.lastHeartbeat = Date.now();
			this.handleWorkerMessage(message);
		});
		worker.on("error", (error) => {
			this.options.logger.emit("worker_error", { message: error.message });
			if (!this.stopping && !this.restarting) {
				void this.restart("crash");
			}
		});
		// Bundle/import code that never reaches startDevWorker (a top-level
		// infinite loop) never sends `ready`, so the heartbeat watchdog alone
		// would not fire.
		if (this.startupTimer) clearTimeout(this.startupTimer);
		this.startupTimer = setTimeout(() => {
			if (this.stopping || this.restarting || this.workerReady) return;
			this.options.logger.emit("script_blocked", {
				message: "A script blocked worker startup; restarting the dev worker.",
			});
			void this.restart("blocked");
		}, this.blockTimeoutMs);
		(this.startupTimer as { unref?: () => void }).unref?.();
		worker.on("exit", (code) => {
			if (this.stopping || this.restarting) return;
			if (code !== 0) {
				this.options.logger.emit("worker_exit", { code });
			}
			void this.restart("crash");
		});
	}

	private handleWorkerMessage(message: WorkerText | WorkerCommand): void {
		if (message.type === "heartbeat") return;
		if (message.type === "ready") {
			if (this.startupTimer) {
				clearTimeout(this.startupTimer);
				this.startupTimer = null;
			}
			this.workerReady = true;
			this.readyAt = Date.now();
			this.restartAttempts = 0;
			const reason = this.pendingRestartReason;
			this.pendingRestartReason = null;
			if (reason === "reload") {
				this.options.logger.emit("dev_reloaded", {
					devices: message.devices ?? this.options.devices,
				});
			}
			this.reconnectSockets();
			return;
		}
		if (message.type === "command") {
			const connection = this.connections.get(message.deviceId);
			if (connection?.ws.readyState === 1) {
				connection.ws.send(JSON.stringify(message.command));
			}
			return;
		}
		if (message.type === "log") {
			const line = `[${message.deviceId}] ${message.level}: ${message.message}`;
			this.options.logger.emit("dev_log", {
				device: message.deviceId,
				level: message.level,
				message: message.message,
			});
			if (!this.options.json) this.options.logger.log(line);
			return;
		}
		if (message.type === "state") {
			this.options.logger.emit("dev_state", {
				device: message.deviceId,
				entity: message.entityId,
				value: message.value,
				source: message.source,
			});
			if (!this.options.json) {
				this.options.logger.log(
					`[${message.deviceId}] state ${message.entityId}=${JSON.stringify(message.value)}`,
				);
			}
			return;
		}
		if (message.type === "script_error") {
			this.options.logger.emit("dev_error", {
				device: message.deviceId,
				hook: message.hook,
				name: message.name,
				message: message.message,
			});
			this.options.logger.warn(
				`[${message.deviceId ?? "worker"}] error: ${message.message}`,
			);
		}
	}

	private startWatchdog(): void {
		if (this.watchdog) clearInterval(this.watchdog);
		this.watchdog = setInterval(() => {
			if (this.stopping || this.restarting || !this.worker) return;
			if (!this.workerReady) return;
			if (Date.now() - this.lastHeartbeat > this.blockTimeoutMs) {
				this.options.logger.emit("script_blocked", {
					message:
						"A script blocked the worker event loop; restarting the dev worker.",
				});
				void this.restart("blocked");
			}
		}, WATCHDOG_INTERVAL_MS);
		this.watchdog.unref?.();
	}

	private async restart(reason: "reload" | "crash" | "blocked"): Promise<void> {
		if (this.stopping || this.restarting) return;
		this.restarting = true;
		this.pendingRestartReason = reason;
		const worker = this.worker;
		this.worker = null;
		this.workerReady = false;
		if (this.startupTimer) {
			clearTimeout(this.startupTimer);
			this.startupTimer = null;
		}
		if (worker) await worker.terminate().catch(() => undefined);

		if (reason === "reload") {
			// A reload means the source changed: give it a fresh crash budget.
			this.restartAttempts = 0;
		} else {
			this.restartAttempts++;
			this.options.logger.emit("worker_restart", {
				reason,
				attempt: this.restartAttempts,
			});
		}
		if (this.restartAttempts > 10) {
			this.options.logger.emit("error", {
				code: "worker_gave_up",
				message: "dev worker crashed too many times; check the script.",
			});
			this.restarting = false;
			return;
		}
		const delay =
			reason === "reload"
				? 0
				: Math.min(RESTART_DELAY_MS * this.restartAttempts, 5_000);
		await new Promise<void>((resolve) => {
			this.restartTimer = setTimeout(() => {
				this.restartTimer = null;
				resolve();
			}, delay);
		});
		if (this.stopping) {
			this.restarting = false;
			return;
		}
		this.spawnWorker();
		this.restarting = false;
		if (this.reloadPending && !this.stopping) {
			this.reloadPending = false;
			void this.restart("reload");
		}
	}

	/** Used by tests: whether a worker is currently alive. */
	get workerAlive(): boolean {
		return this.worker !== null;
	}

	get readySince(): number {
		return this.readyAt;
	}
}
