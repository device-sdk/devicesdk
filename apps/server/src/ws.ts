import { WS_MAX_PAYLOAD_BYTES } from "@devicesdk/core";
import type { ServerWebSocket } from "bun";
import { createBunWebSocket } from "hono/bun";

const bunWebSocket = createBunWebSocket<ServerWebSocket>();

/**
 * Single createBunWebSocket instance shared by the route handlers
 * (upgradeWebSocket middleware) and Bun.serve (websocket handler object).
 * They must come from the same call or upgrades never reach the handlers.
 */
export const { upgradeWebSocket } = bunWebSocket;

/**
 * Receive-side payload cap for every device and watcher WebSocket. Applied in
 * the shared handler so both the production server and the e2e harness enforce
 * the same limit (Bun's default is 16 MiB).
 */
export const websocket = {
	...bunWebSocket.websocket,
	maxPayloadLength: WS_MAX_PAYLOAD_BYTES,
};
