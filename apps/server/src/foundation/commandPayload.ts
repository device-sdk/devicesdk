import { z } from "zod";

/**
 * Device command payload contract, shared by the REST route and the MCP tool
 * (plans/016 F2.3). One definition means a dry run validates exactly what the
 * real call would enforce: the payload is a JSON object of at most 4 KB when
 * serialized. The firmware's own maximum matches (`limits.max_command_payload_bytes`
 * in the handshake).
 */
export const MAX_COMMAND_PAYLOAD_BYTES = 4096;

/** Serialized size of a payload, or Infinity when it cannot be serialized. */
export function commandPayloadBytes(payload: unknown): number {
	try {
		return JSON.stringify(payload ?? {}).length;
	} catch {
		return Number.POSITIVE_INFINITY;
	}
}

export const commandPayloadSchema = z
	.object({})
	.passthrough()
	.optional()
	.default({})
	.refine(
		(payload) => commandPayloadBytes(payload) <= MAX_COMMAND_PAYLOAD_BYTES,
		{
			message: `Command payload too large (max ${MAX_COMMAND_PAYLOAD_BYTES} bytes)`,
		},
	);
