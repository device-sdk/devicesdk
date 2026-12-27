import type { FirmwareLimits, FirmwareTelemetry } from "@devicesdk/core";
import type { Env } from "../types";
import { getDeviceStub } from "./deviceHandle";
import { logger } from "./logger";

export interface DeviceStatusResult {
	connected: boolean;
	connectedSince: number | null;
	/** `websocket`, `mqtt` or the name of a transport plugin; null when offline. */
	transport: string | null;
	/** When a board in deep sleep should wake up; null when it is not asleep. */
	sleepingUntil: number | null;
	firmwareVersion: string | null;
	deviceType: string | null;
	protocol: number | null;
	/** Physical flash size from the handshake (advisory, live only). */
	flashSize: number | null;
	capabilities: string[];
	limits: FirmwareLimits | null;
	/** Optional boot diagnostics from the last handshake. */
	telemetry: FirmwareTelemetry | null;
	/** Monotonic build sequence from the handshake version (live only). */
	buildSeq: number | null;
	/** Trust-store sequence reported at handshake time (live only). */
	trustSeq: number | null;
	/** OTA key / pinned-CA fingerprint ids reported at handshake time. */
	otaKeyIds: string[];
	caIds: string[];
	/** Last user-code error recorded for this device (plans/016 F3.6). */
	lastError: { message: string; kind: string; at: number } | null;
}

/**
 * Retrieves the live WebSocket connection status of a device from its in-process session.
 * Mirrors the pattern from deviceReboot.ts.
 */
export async function getDeviceConnectionStatus(
	env: Env,
	projectId: string,
	deviceId: string,
): Promise<DeviceStatusResult> {
	const stub = getDeviceStub(env, projectId, deviceId);

	try {
		return await stub.getConnectionStatus();
	} catch (err) {
		// Most common case: session not yet initialized (device has never connected).
		// Log at debug level - this is expected, not an error condition.
		// Genuine RPC failures also land here; inspect `err` to escalate if needed.
		logger.debug(
			`getDeviceConnectionStatus: device session unreachable for ${deviceId} in ${projectId} - likely never connected`,
			{ error: err instanceof Error ? err.message : String(err) },
		);
		return {
			connected: false,
			connectedSince: null,
			transport: null,
			sleepingUntil: null,
			firmwareVersion: null,
			deviceType: null,
			protocol: null,
			flashSize: null,
			capabilities: [],
			limits: null,
			telemetry: null,
			buildSeq: null,
			trustSeq: null,
			otaKeyIds: [],
			caIds: [],
			lastError: null,
		};
	}
}
