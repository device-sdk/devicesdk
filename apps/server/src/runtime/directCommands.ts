import type { DeviceCommand, DeviceResponse } from "@devicesdk/core";
import {
	DEFAULT_COMMAND_TIMEOUT_MS,
	DEFAULT_MAX_PENDING_COMMANDS,
} from "@devicesdk/core/engine";
import { runOutsideScriptContext } from "./consoleCapture";

/**
 * Commands of the REST API while no script engine is connected, e.g. because
 * the script failed to load: the device can still be rebooted or reflashed.
 */
export class DirectCommands {
	private readonly pending = new Map<
		string,
		{
			resolve: (value: DeviceResponse) => void;
			reject: (reason?: unknown) => void;
			timer: ReturnType<typeof setTimeout>;
		}
	>();

	/** `write` sends a frame, or throws when the device is not connected. */
	constructor(private readonly write: (frame: string) => void) {}

	/** Sends a command without waiting for its response. */
	post(command: Omit<DeviceCommand, "id">): void {
		this.write(JSON.stringify({ ...command, id: crypto.randomUUID() }));
	}

	/** Sends a command and waits for its response. */
	send(command: Omit<DeviceCommand, "id">): Promise<DeviceResponse> {
		return new Promise<DeviceResponse>((resolve, reject) => {
			if (this.pending.size >= DEFAULT_MAX_PENDING_COMMANDS) {
				reject(new Error("command queue full"));
				return;
			}
			const full = { ...command, id: crypto.randomUUID() } as DeviceCommand;
			const timer = runOutsideScriptContext(() =>
				setTimeout(() => {
					this.pending.delete(full.id);
					reject(
						new Error(
							`Timeout: No response from device for command '${command.type}' with id '${full.id}' within ${DEFAULT_COMMAND_TIMEOUT_MS / 1000} seconds.`,
						),
					);
				}, DEFAULT_COMMAND_TIMEOUT_MS),
			);
			this.pending.set(full.id, { resolve, reject, timer });
			try {
				this.write(JSON.stringify(full));
			} catch (error) {
				clearTimeout(timer);
				this.pending.delete(full.id);
				reject(error);
			}
		});
	}

	/** Resolves the command a message answers. False when there is none. */
	settle(message: DeviceResponse): boolean {
		const pending = message.id ? this.pending.get(message.id) : undefined;
		if (!pending) return false;
		clearTimeout(pending.timer);
		this.pending.delete(message.id as string);
		if (message.type === "command_error") {
			const error = (message.payload as { error?: string }).error;
			pending.reject(new Error(`Device error: ${error}`));
		} else {
			pending.resolve(message);
		}
		return true;
	}

	/** Fails every command that is still waiting. */
	rejectAll(reason: string): void {
		for (const [, pending] of this.pending) {
			clearTimeout(pending.timer);
			pending.reject(new Error(reason));
		}
		this.pending.clear();
	}
}
