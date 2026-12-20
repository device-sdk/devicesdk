import { defaultCommandResponse } from "../commandDefaults.js";
import type { DeviceCommandType } from "../commands.js";
import { DEVICE_COMMAND_TYPES } from "../commands.js";
import type { DeviceResponse } from "../responses.js";
import type { RecordedCommand } from "./types.js";

/**
 * Realistic success response for each command type, derived from the shapes in
 * `responses.ts`. Values are the shared defaults also used by the simulation
 * UI; scenario JSON overrides them per command type.
 */
export function defaultResponse(command: RecordedCommand): DeviceResponse {
	return defaultCommandResponse(command);
}

/** All command types this harness can simulate by default. */
export const ALL_HARNESS_COMMANDS: readonly DeviceCommandType[] =
	DEVICE_COMMAND_TYPES;
