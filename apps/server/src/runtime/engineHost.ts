import { pathToFileURL } from "node:url";
import type { DeviceCommand } from "@devicesdk/core";
import type { EngineBridge, EngineStorage } from "@devicesdk/core/engine";
import { DEFAULT_SCRIPT_BLOCK_TIMEOUT_MS } from "../foundation/consts";
import { decryptEnvValue } from "../foundation/envSecrets";
import type { FirmwareCapabilityMatrix } from "../foundation/firmwareCapabilities";
import type { FsBlobStore } from "../storage/fsBlobStore";
import type { ServerEngineSink } from "./consoleCapture";
import type { DeviceContext } from "./deviceContext";
import { type ScriptCrashedError, ScriptRunner } from "./scriptRunner";
import type { DeviceMeta } from "./types";

class EngineConnectTimeoutError extends Error {
	readonly code = "engine_connect_timeout";
	constructor() {
		super("Device connect handler did not finish within 5 seconds");
		this.name = "EngineConnectTimeoutError";
	}
}

export interface EngineHostOptions {
	scripts: FsBlobStore;
	apiTokenSecret?: string;
	blockTimeoutMs?: number;
	makeBridge: (meta: DeviceMeta) => EngineBridge;
	/** Sends a frame, or throws when the device is not connected. */
	send: (command: DeviceCommand, expectsResponse: boolean) => void;
	storage: EngineStorage;
	sink: ServerEngineSink;
	/** What the firmware announced, null before its first handshake. */
	firmware: () => FirmwareCapabilityMatrix | null;
	isConnectionAlive: () => boolean;
	recordUsage: (delta: { messagesOut?: number; cronFires?: number }) => void;
	onLoaded: (meta: DeviceMeta) => void;
	/** After onDeviceConnect, with the time of the next cron. */
	onConnected: (nextCronAt: number | null) => void;
	/** The script blocked or ended its thread; it restarts by itself. */
	onCrashed: (error: ScriptCrashedError) => void;
}

/**
 * Runs the script of a device: loads it, connects it after a handshake and
 * starts it again when it crashes.
 */
export class EngineHost {
	/**
	 * Upper bound for waiting on a handshake's engine connect. A user
	 * onDeviceConnect that never resolves must not hang REST/MCP commands or
	 * block subsequent handshakes forever; the transport stays usable.
	 */
	private static readonly READY_TIMEOUT_MS = 5_000;

	/** First wait before a crashed script starts again; it doubles each time. */
	private static readonly RESTART_DELAY_MS = 1_000;
	private static readonly MAX_RESTART_DELAY_MS = 5 * 60_000;
	/** A script that ran for this long starts again without a longer wait. */
	private static readonly STABLE_AFTER_MS = 10 * 60_000;

	/** The current script version (null before first load). */
	private current: ScriptRunner | null = null;
	private versionId: string | null = null;
	private loading: {
		versionId: string;
		runner: Promise<ScriptRunner>;
	} | null = null;
	/** The connect in progress (collapses queued handshakes). */
	private connecting: { versionId: string } | null = null;
	private startedAt = 0;
	private crashes = 0;
	private restartTimer: ReturnType<typeof setTimeout> | null = null;
	private onConnectError: (error: unknown) => void = () => {};
	/** Resolves after the handshake's engine connect; orders early messages. */
	private ready: Promise<void> = Promise.resolve();

	constructor(
		private readonly context: DeviceContext,
		private readonly options: EngineHostOptions,
	) {}

	get engine(): ScriptRunner | null {
		return this.current;
	}

	/**
	 * Starts the script after a handshake. Connects are chained: two
	 * device_connected frames must not race (the second used to hit "already
	 * connected" and be logged as a false load error).
	 */
	connect(meta: DeviceMeta, onError: (error: unknown) => void): void {
		this.onConnectError = onError;
		this.cancelRestart();
		this.ready = this.ready
			.then(() => this.boundedConnect(meta))
			.catch(onError);
	}

	/** Runs `action` once the connect in progress ends. */
	whenReady(action: () => void): Promise<void> {
		return this.ready.then(action);
	}

	dispose(reason: string): void {
		this.cancelRestart();
		this.current?.dispose(reason);
		this.current = null;
	}

	/** Waits up to READY_TIMEOUT_MS for the handshake transition. */
	waitUntilReady(): Promise<void> {
		return new Promise<void>((resolve) => {
			let settled = false;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const finish = () => {
				if (settled) return;
				settled = true;
				if (timer) clearTimeout(timer);
				resolve();
			};
			timer = setTimeout(finish, EngineHost.READY_TIMEOUT_MS);
			(timer as { unref?: () => void }).unref?.();
			this.ready.then(finish, finish);
		});
	}

	/**
	 * Bounds one connect transition. The engine sets `connected` before running
	 * onDeviceConnect, so after a timeout commands still have a usable
	 * transport; a later handshake is not blocked behind the hung handler.
	 */
	private boundedConnect(meta: DeviceMeta): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			let settled = false;
			const timer = setTimeout(() => {
				if (settled) return;
				settled = true;
				reject(new EngineConnectTimeoutError());
			}, EngineHost.READY_TIMEOUT_MS);
			(timer as { unref?: () => void }).unref?.();
			this.connectEngine(meta).then(
				() => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					resolve();
				},
				(error) => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					reject(error);
				},
			);
		});
	}

	private async connectEngine(meta: DeviceMeta): Promise<void> {
		// An onDeviceConnect that hangs keeps `connecting` set; later handshakes
		// collapse instead of queueing disconnect/connect behind it forever. A
		// new version replaces the script, and with it the handler that hangs.
		if (this.connecting?.versionId === meta.versionId) {
			this.context.logger.warn(
				"Device connect already in progress; collapsing",
				{
					deviceId: this.context.deviceId,
				},
			);
			return;
		}
		const connecting = { versionId: meta.versionId };
		this.connecting = connecting;
		try {
			const runner = await this.get(meta);
			if (runner.isConnected) await runner.disconnect();
			await runner.connect();
			this.options.onConnected(await runner.nextCronFireAt());
		} finally {
			if (this.connecting === connecting) this.connecting = null;
		}
	}

	/** The script of a version, loaded on first use. */
	async get(meta: DeviceMeta): Promise<ScriptRunner> {
		if (this.context.isDisposed()) throw new Error("Device deleted");
		if (this.current && this.versionId === meta.versionId) {
			return this.current;
		}
		if (this.loading) {
			if (this.loading.versionId === meta.versionId) return this.loading.runner;
			await this.loading.runner.catch(() => {});
			return this.get(meta);
		}
		const runner = this.load(meta).finally(() => {
			this.loading = null;
		});
		this.loading = { versionId: meta.versionId, runner };
		return runner;
	}

	private async load(meta: DeviceMeta): Promise<ScriptRunner> {
		const scriptKey = `${meta.userId}/${meta.projectSlug}/${meta.deviceSlug}/${meta.versionId}.js`;
		this.startedAt = Date.now();
		let loaded: ScriptRunner | null = null;
		const runner = await ScriptRunner.start({
			scriptsRoot: this.options.scripts.root,
			url: pathToFileURL(this.options.scripts.filePath(scriptKey)).href,
			className: meta.entrypointName,
			name: meta.deviceSlug,
			firmware: this.options.firmware(),
			alive: this.options.isConnectionAlive(),
			blockTimeoutMs:
				this.options.blockTimeoutMs ?? DEFAULT_SCRIPT_BLOCK_TIMEOUT_MS,
			storage: this.options.storage,
			vars: () =>
				readEnvVars(this.context, meta.projectId, this.options.apiTokenSecret),
			bridge: this.options.makeBridge(meta),
			sink: this.options.sink,
			logger: this.context.logger,
			send: this.options.send,
			recordUsage: this.options.recordUsage,
			onCrashed: (error) => this.handleCrash(loaded, meta, error),
		});
		loaded = runner;
		if (this.context.isDisposed()) {
			runner.dispose("Device deleted");
			throw new Error("Device deleted");
		}
		// They may have changed while the script was loading.
		runner.setFirmware(this.options.firmware());
		runner.setAlive(this.options.isConnectionAlive());

		this.current?.dispose("Script version changed");
		this.current = runner;
		if (this.versionId !== meta.versionId) this.crashes = 0;
		this.versionId = meta.versionId;
		this.options.onLoaded(meta);
		return runner;
	}

	/** `runner` is null when the script crashed while it was loading. */
	private handleCrash(
		runner: ScriptRunner | null,
		meta: DeviceMeta,
		error: ScriptCrashedError,
	): void {
		if (runner) {
			if (this.current !== runner) return;
			this.current = null;
		}
		if (Date.now() - this.startedAt >= EngineHost.STABLE_AFTER_MS) {
			this.crashes = 0;
		}
		const delay = Math.min(
			EngineHost.RESTART_DELAY_MS * 2 ** this.crashes,
			EngineHost.MAX_RESTART_DELAY_MS,
		);
		this.crashes++;
		this.options.onCrashed(error);
		// Without a device, the next connection or call loads the script again.
		this.restartTimer = setTimeout(() => {
			this.restartTimer = null;
			if (this.current?.isConnected && this.versionId === meta.versionId)
				return;
			if (!this.options.isConnectionAlive()) return;
			this.connect(meta, this.onConnectError);
		}, delay);
		this.restartTimer.unref?.();
	}

	private cancelRestart(): void {
		if (this.restartTimer) clearTimeout(this.restartTimer);
		this.restartTimer = null;
	}
}

/** The project variables a script sees, with the secret ones decrypted. */
export function readEnvVars(
	context: Pick<DeviceContext, "db" | "logger">,
	projectId: string,
	apiTokenSecret?: string,
): Record<string, string> {
	const rows = context.db
		.query(
			"SELECT key, value, secret FROM project_env_vars WHERE project_id = ?1",
		)
		.all(projectId) as { key: string; value: string; secret: number }[];
	const vars: Record<string, string> = {};
	for (const r of rows) {
		if (!r.secret) {
			vars[r.key] = r.value;
			continue;
		}
		try {
			if (!apiTokenSecret) {
				throw new Error("API token secret is unavailable");
			}
			vars[r.key] = decryptEnvValue(r.value, apiTokenSecret, projectId, r.key);
		} catch {
			// One unreadable secret must not hide every other variable from
			// the device; log only the key name, never the stored value.
			context.logger.warn("Failed to decrypt secret env var; omitting it", {
				key: r.key,
			});
		}
	}
	return vars;
}
