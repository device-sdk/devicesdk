import type { Database } from "bun:sqlite";
import type {
	DeviceCommand,
	FirmwareLimits,
	FirmwareTelemetry,
} from "@devicesdk/core";
import type { AlertSink } from "../alerts/service";
import type { ServerLogger } from "../foundation/logger";
import type { FsBlobStore } from "../storage/fsBlobStore";
import { DeviceSession } from "./deviceSession";
import { makeBridge } from "./devicesBridge";

/**
 * The per-device surface the REST endpoints call - the same method names the
 * Durable Object stub used to expose, so endpoint call sites are unchanged.
 */
export interface DeviceHandle {
	getConnectionStatus(): Promise<{
		connected: boolean;
		connectedSince: number | null;
		transport: string | null;
		sleepingUntil: number | null;
		firmwareVersion: string | null;
		deviceType: string | null;
		protocol: number | null;
		flashSize: number | null;
		capabilities: string[];
		limits: FirmwareLimits | null;
		telemetry: FirmwareTelemetry | null;
		buildSeq: number | null;
		trustSeq: number | null;
		otaKeyIds: string[];
		caIds: string[];
		lastError: { message: string; kind: string; at: number } | null;
	}>;
	handleCommand(
		command: Omit<DeviceCommand, "id">,
	): Promise<{ status: number; body: string }>;
	triggerRebootForDeploy(): Promise<{ rebooted: boolean; reason: string }>;
	/** The device may sleep again: `keep_awake` was turned off. */
	allowSleep(): void;
	/** Forgets the last error and rollback: the user deployed a version. */
	scriptDeployed(): void;
}

export interface DeviceHubDeps {
	db: Database;
	scripts: FsBlobStore;
	logger: ServerLogger;
	/** Key for decrypting secret project env vars (derived from apiTokenSecret). */
	apiTokenSecret?: string;
	/** Receives online/offline/script-error events for outbound alerts. */
	alerts?: AlertSink;
	/** connected_seconds accrual interval; overridable for tests. */
	usageTickMs?: number;
	/** How long a script may block its thread before it is stopped. */
	scriptBlockTimeoutMs?: number;
	/** How long a new version is on trial; overridable for tests. */
	scriptTrialMs?: number;
}

/**
 * Registry of device sessions, keyed `${projectId}:${deviceId}` (the same
 * identity the Durable Object namespace used). Replaces the DO: instead of
 * resolving a stub, callers get the in-process DeviceSession. Sessions are
 * created lazily on first touch and live for the process lifetime - they're
 * small, and a session with no live socket still serves watchers and RPC.
 */
export class DeviceHub {
	private deps: DeviceHubDeps;
	private sessions = new Map<string, DeviceSession>();

	constructor(deps: DeviceHubDeps) {
		this.deps = deps;
	}

	/** Mark all devices disconnected - sessions don't survive a restart. */
	resetConnectionState(): void {
		this.deps.db.query("UPDATE devices SET connected = 0").run();
	}

	get(projectId: string, deviceId: string): DeviceSession {
		const key = `${projectId}:${deviceId}`;
		let session = this.sessions.get(key);
		if (!session) {
			session = new DeviceSession(projectId, deviceId, {
				db: this.deps.db,
				scripts: this.deps.scripts,
				logger: this.deps.logger,
				apiTokenSecret: this.deps.apiTokenSecret,
				alerts: this.deps.alerts,
				usageTickMs: this.deps.usageTickMs,
				scriptBlockTimeoutMs: this.deps.scriptBlockTimeoutMs,
				scriptTrialMs: this.deps.scriptTrialMs,
				makeBridge: (meta) =>
					makeBridge(
						{
							db: this.deps.db,
							getSession: (pid, did) => this.get(pid, did),
						},
						meta,
					),
			});
			this.sessions.set(key, session);
		}
		return session;
	}

	/** Ends the live views of an account, in one project or in all of them. */
	closeWatchers(userId: string, projectId = ""): void {
		for (const [key, session] of this.sessions) {
			if (key.startsWith(projectId)) session.closeWatchers(userId);
		}
	}

	/**
	 * Permanently drops the in-memory session for a device that no longer
	 * exists: closes its device/watcher sockets, clears timers, fails pending
	 * commands and removes it from the registry. Does not dispatch
	 * onDeviceDisconnect (the script must not run after deletion).
	 */
	destroy(projectId: string, deviceId: string): void {
		this.dropSession(projectId, deviceId);
	}

	/**
	 * Force a device offline because its credential was rotated or revoked.
	 * Same teardown as destroy (sockets/timers/pending commands) but the next
	 * connection creates a fresh session, so the device can come back with its
	 * new token. Watchers are dropped and may reconnect.
	 */
	disconnect(projectId: string, deviceId: string): void {
		this.dropSession(projectId, deviceId);
	}

	private dropSession(projectId: string, deviceId: string): void {
		const key = `${projectId}:${deviceId}`;
		const session = this.sessions.get(key);
		if (!session) return;
		this.sessions.delete(key);
		session.destroy();
	}
}
