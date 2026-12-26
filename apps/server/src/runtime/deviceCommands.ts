import type { DeviceCommand } from "@devicesdk/core";
import type { DeviceFirmware } from "./deviceFirmware";
import type { DirectCommands } from "./directCommands";
import type { EngineHost } from "./engineHost";

/** Commands that the REST API and MCP send to a device. */
export class DeviceCommands {
	constructor(
		private readonly connection: {
			/** A device socket is open. */
			isOpen(): boolean;
			/** That socket completed the firmware handshake. */
			isReady(): boolean;
			/** When a board in deep sleep should wake up. */
			sleepingUntil(): number | null;
			/** Why the last connection was refused, when it was the firmware. */
			firmwareRefusal(): string | null;
			firmware: DeviceFirmware;
			host: EngineHost;
			direct: DirectCommands;
		},
	) {}

	/**
	 * Throws an actionable `command_not_supported` error when the firmware did
	 * not announce the command. Called before any frame is written, so callers
	 * fail fast instead of waiting out the ack timeout.
	 */
	assertSupported(commandType: DeviceCommand["type"]): void {
		if (!this.connection.isReady()) {
			const error = new Error(
				"Device is connected but has not completed the firmware handshake.",
			) as Error & { code?: string; hint?: string; docs?: string };
			error.code = "handshake_incomplete";
			error.hint =
				"Wait for the device to send device_connected; if it never does, reflash it with the current firmware release (devicesdk flash <device>).";
			throw error;
		}
		this.connection.firmware.assertSupports(commandType);
	}

	/** Runs a command of the REST API or MCP. */
	async run(
		command: Omit<DeviceCommand, "id">,
	): Promise<{ status: number; body: string }> {
		if (!this.connection.isOpen()) {
			const refused = this.connection.firmwareRefusal();
			if (refused) {
				return {
					status: 503,
					body: JSON.stringify({
						error: refused,
						code: "firmware_too_old",
						hint: "Flash the device again over USB: `devicesdk flash <device>`.",
						docs: "https://docs.devicesdk.com/errors/firmware_too_old/",
					}),
				};
			}
			const until = this.connection.sleepingUntil();
			if (until === null) return { status: 503, body: "Device not connected" };
			return {
				status: 503,
				body: JSON.stringify({
					error: `Device is asleep until about ${new Date(until).toISOString()}`,
					code: "device_offline",
					hint: 'Turn on "Keep awake" (`keep_awake`) and wait for it to wake up. Turn it off afterwards.',
					docs: "https://docs.devicesdk.com/guides/battery/",
				}),
			};
		}
		if (!this.connection.isReady()) {
			return {
				status: 503,
				body: JSON.stringify({
					success: false,
					error:
						"Device is connected but has not completed the firmware handshake.",
					code: "handshake_incomplete",
					hint: "Wait for the device to reconnect and send device_connected; if it never does, reflash it with the current firmware release (devicesdk flash <device>).",
				}),
			};
		}
		try {
			this.assertSupported(command.type);
		} catch (error) {
			const details = error as Error & {
				code?: string;
				hint?: string;
				docs?: string;
			};
			return {
				status: 400,
				body: JSON.stringify({
					success: false,
					error: details.message,
					code: details.code,
					hint: details.hint,
					docs: details.docs,
				}),
			};
		}
		// Commands go straight to the device, not through the script: they keep
		// working when the script failed to load, blocked or crashed. They only
		// wait for onDeviceConnect, which may have to set up a bus first.
		await this.connection.host.waitUntilReady();
		try {
			const response = await this.connection.direct.send(command);
			return { status: 200, body: JSON.stringify(response) };
		} catch (error) {
			const message =
				error instanceof Error ? error.message : "An unknown error occurred";
			const isTimeout = message.toLowerCase().includes("timeout");
			return { status: isTimeout ? 504 : 500, body: message };
		}
	}

	/** Restarts the device so that it runs the new script version. */
	async rebootForDeploy(): Promise<{
		rebooted: boolean;
		reason: string;
	}> {
		if (!this.connection.isOpen()) {
			return { rebooted: false, reason: "Device not connected" };
		}
		try {
			this.assertSupported("reboot");
		} catch (error) {
			return { rebooted: false, reason: (error as Error).message };
		}
		try {
			await this.connection.host.waitUntilReady();
			if (!this.connection.isOpen()) {
				return { rebooted: false, reason: "Device not connected" };
			}
			// Don't close the WebSocket - the device reboots and the connection
			// drops naturally. A close frame in the same TCP segment as the
			// reboot command hard-faults the Pico (tcp_close inside lwIP recv).
			this.connection.direct.post({ type: "reboot", payload: {} });
			return { rebooted: true, reason: "Reboot command sent" };
		} catch (error) {
			return {
				rebooted: false,
				reason: `Failed to send reboot: ${(error as Error).message}`,
			};
		}
	}
}
