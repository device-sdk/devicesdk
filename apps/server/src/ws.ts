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
 * A device that loses power never sends a TCP FIN, so only this timeout marks
 * it offline. Bun pings an idle socket and closes it when nothing (not even a
 * pong) arrives in time. Its default of 120 s kept dead devices "online" for
 * two minutes. Both firmwares answer Bun's pings (the ESP32 also pings every
 * 20 s), so a healthy idle device never reaches the limit.
 */
export const WS_IDLE_TIMEOUT_SECONDS = 60;

/**
 * Receive-side payload cap for every device and watcher WebSocket. Applied in
 * the shared handler so both the production server and the e2e harness enforce
 * the same limit (Bun's default is 16 MiB).
 */
export const websocket = {
	...bunWebSocket.websocket,
	maxPayloadLength: WS_MAX_PAYLOAD_BYTES,
	idleTimeout: WS_IDLE_TIMEOUT_SECONDS,
};
