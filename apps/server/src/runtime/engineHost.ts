import { pathToFileURL } from "node:url";
import type { DeviceCommand, DeviceCommandType } from "@devicesdk/core";
import {
	DeviceEngine,
	type EngineBridge,
	type EngineStorage,
	type EngineTransport,
	loadEntrypoint,
} from "@devicesdk/core/engine";
import { decryptEnvValue } from "../foundation/envSecrets";
import { installScriptLoader } from "../foundation/scriptLoader";
import type { FsBlobStore } from "../storage/fsBlobStore";
import type { ServerEngineSink } from "./consoleCapture";
import type { DeviceContext } from "./deviceContext";
import { engineLogger } from "./engineAdapters";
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
	makeBridge: (meta: DeviceMeta) => EngineBridge;
	transport: EngineTransport;
	storage: EngineStorage;
	/**
	 * Must stay the same object: the crash isolation counts the errors of a
	 * device by its sink.
	 */
	sink: ServerEngineSink;
	/** Commands the firmware announced, null before its first handshake. */
	capabilities: () => DeviceCommandType[] | null;
	/** Throws when the firmware does not support a command. */
	gateCommand: (type: DeviceCommand["type"]) => void;
	isConnectionAlive: () => boolean;
	recordUsage: (delta: { messagesOut?: number; cronFires?: number }) => void;
	onLoaded: (meta: DeviceMeta) => void;
	/** After onDeviceConnect, with the time of the next cron. */
	onConnected: (nextCronAt: number | null) => void;
}

/** Loads the script of a device and runs its connect and disconnect. */
export class EngineHost {
	/**
	 * Upper bound for waiting on a handshake's engine connect. A user
	 * onDeviceConnect that never resolves must not hang REST/MCP commands or
	 * block subsequent handshakes forever; the transport stays usable.
	 */
	private static readonly READY_TIMEOUT_MS = 5_000;

	/** Shared engine for the current script version (null before first load). */
	private current: DeviceEngine | null = null;
	private versionId: string | null = null;
	private loading: Promise<DeviceEngine> | null = null;
	/** A connect transition is in flight (collapses queued handshakes). */
	private connectInFlight = false;
	/** Resolves after the handshake's engine connect; orders early messages. */
	private ready: Promise<void> = Promise.resolve();

	constructor(
		private readonly context: DeviceContext,
		private readonly options: EngineHostOptions,
	) {}

	get engine(): DeviceEngine | null {
		return this.current;
	}

	/**
	 * Starts the script after a handshake. Connects are chained: two
	 * device_connected frames must not race (the second used to hit "already
	 * connected" and be logged as a false load error).
	 */
	connect(meta: DeviceMeta, onError: (error: unknown) => void): void {
		this.ready = this.ready
			.then(() => this.boundedConnect(meta))
			.catch(onError);
	}

	/** Runs `action` once the connect in progress ends. */
	whenReady(action: () => void): Promise<void> {
		return this.ready.then(action);
	}

	dispose(reason: string): void {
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
		// A hung onDeviceConnect keeps `connectInFlight` true; later handshakes
		// collapse instead of queueing disconnect/connect behind it forever.
		if (this.connectInFlight) {
			this.context.logger.warn(
				"Device connect already in progress; collapsing",
				{
					deviceId: this.context.deviceId,
				},
			);
			return;
		}
		this.connectInFlight = true;
		try {
			const engine = await this.get(meta);
			if (engine.isConnected) await engine.disconnect();
			await engine.connect();
			this.options.onConnected(await engine.nextCronFireAt());
		} finally {
			this.connectInFlight = false;
		}
	}

	/** The engine of a script version, loaded on first use. */
	async get(meta: DeviceMeta): Promise<DeviceEngine> {
		if (this.context.isDisposed()) throw new Error("Device deleted");
		if (this.current && this.versionId === meta.versionId) {
			return this.current;
		}
		if (this.loading) return this.loading;

		this.loading = this.load(meta).finally(() => {
			this.loading = null;
		});
		return this.loading;
	}

	private async load(meta: DeviceMeta): Promise<DeviceEngine> {
		const scriptKey = `${meta.userId}/${meta.projectSlug}/${meta.deviceSlug}/${meta.versionId}.js`;
		const scriptPath = this.options.scripts.filePath(scriptKey);
		let entrypoint: Awaited<ReturnType<typeof loadEntrypoint>>;
		try {
			installScriptLoader(this.options.scripts.root);
			entrypoint = await loadEntrypoint({
				bundle: pathToFileURL(scriptPath).href,
				className: meta.entrypointName,
			});
		} catch (error) {
			const wrapped = error instanceof Error ? error : new Error(String(error));
			(wrapped as Error & { code?: string }).code = "script_load_failed";
			throw wrapped;
		}

		if (this.context.isDisposed()) throw new Error("Device deleted");
		const previous = this.current;
		const engine = new DeviceEngine({
			name: meta.deviceSlug,
			entrypoint,
			transport: this.options.transport,
			storage: this.options.storage,
			logger: engineLogger(this.context.logger),
			sink: this.options.sink,
			hooks: {
				onUsage: (delta) =>
					this.options.recordUsage({
						messagesOut: delta.messagesOut,
						cronFires: delta.cronFires,
					}),
			},
			bridge: this.options.makeBridge(meta),
			getVars: () =>
				readEnvVars(this.context, meta.projectId, this.options.apiTokenSecret),
			gateCommand: this.options.gateCommand,
			isConnectionAlive: this.options.isConnectionAlive,
			echoConsole: true,
		});
		const capabilities = this.options.capabilities();
		if (capabilities) engine.setCapabilities(new Set(capabilities));

		previous?.dispose("Script version changed");
		this.current = engine;
		this.versionId = meta.versionId;
		this.options.onLoaded(meta);
		return engine;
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
