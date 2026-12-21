import {
	type HandshakeParseResult,
	parseDeviceHandshake,
} from "@devicesdk/core";

/**
 * Simulation-side handshake validation. The simulator acts as a device and
 * speaks the same mandatory `device_connected` handshake as firmware; delegate
 * to the shared core validator so acceptance, rejection codes and messages
 * cannot drift between the simulator, CLI dev worker and server.
 */
export function parseSimulatorHandshake(
	payload: unknown,
): HandshakeParseResult {
	return parseDeviceHandshake(payload);
}
