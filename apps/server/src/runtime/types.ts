import type { DeviceCommand, DeviceResponse } from "@devicesdk/core";

/** Connection metadata captured when a device connects (server-derived). */
export interface DeviceMeta {
	userId: string;
	projectId: string;
	deviceId: string;
	/**
	 * Slugs are what uploadScript/getScript/deployVersion use as the script
	 * blob key prefix - the projectId/deviceId fields above are UUIDs and do
	 * NOT match any blob key.
	 */
	projectSlug: string;
	deviceSlug: string;
	versionId: string;
	entrypointName: string;
	/** How the device connected, when it was not the WebSocket. */
	transport?: string;
}

/** Minimal socket surface the runtime needs (satisfied by hono's WSContext). */
export interface RuntimeSocket {
	/** The account behind a watcher, to close it when it loses access. */
	userId?: string;
	send(data: string): void;
	close(code?: number, reason?: string): void;
}

export interface LogEntry {
	id: string;
	level: string;
	message: string;
	created_at: number;
}

export type { DeviceCommand, DeviceResponse };
