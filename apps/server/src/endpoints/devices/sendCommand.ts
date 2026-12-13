import {
	DEVICE_COMMAND_TYPES,
	type DeviceCommand,
	validateDeviceCommandPayload,
} from "@devicesdk/core";
import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { commandPayloadSchema } from "../../foundation/commandPayload";
import { getDeviceStub } from "../../foundation/deviceHandle";
import { logger } from "../../foundation/logger";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import type { AppContext } from "../../types";

// Single source of truth lives in @devicesdk/core so REST, MCP and the
// firmware capability table cannot drift apart.
export const VALID_COMMAND_TYPES = DEVICE_COMMAND_TYPES;

const commandBodySchema = z.object({
	type: z.enum(VALID_COMMAND_TYPES),
	// Shared with the MCP dry run (foundation/commandPayload.ts).
	payload: commandPayloadSchema,
});

/**
 * Note on the confirm/dry-run gate (plans/016 F2.3): the REST route does NOT
 * require confirmation. A caller holding a `hardware` token and reaching this
 * endpoint already expressed explicit intent (CLI, dashboard, script); there
 * is no LLM in the loop to trick. The MCP surface adds `confirm`/`dry_run` on
 * top of `devicesdk_send_command` because an agent can chain a destructive
 * command from untrusted context. The real control stays the scope check
 * (`hardware`) applied by the route-scope middleware above.
 */
export class SendDeviceCommand extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "Send a hardware command to a connected device",
		operationId: "devices-send-command",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
				deviceId: z.string().min(1).max(36),
			}),
			body: {
				content: {
					"application/json": {
						schema: commandBodySchema,
					},
				},
			},
		},
		responses: {
			"200": {
				description: "Returns the device response to the command",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							id: z.string(),
							type: z.string(),
							payload: z.object({}).passthrough(),
						}),
					}),
				),
			},
			"400": {
				description:
					"Invalid command type, or the connected firmware does not support it (code `command_not_supported`)",
			},
			"404": {
				description: "Project or device not found",
			},
			"503": {
				description:
					"Device is not connected (code `device_offline`), its socket never completed the capabilities handshake (code `handshake_incomplete`), or the device service is temporarily unavailable",
			},
			"504": {
				description: "Command timed out - no response from device",
			},
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId } = data.params;
		const { type, payload } = data.body;

		// The HTTP contract used to forward the payload verbatim, so bad fields
		// only failed after a device round-trip (a 5 s timeout or a
		// command_error). Run the same shared validator the script path uses
		// (engine sendAndWait) and answer with the documented envelope before
		// anything reaches the device. The raw engine seam stays raw: script
		// commands are validated by sendAndWait, REST here, MCP by its schema.
		try {
			validateDeviceCommandPayload({
				type,
				payload,
			} as Omit<DeviceCommand, "id">);
		} catch (error) {
			const err = error as Error & {
				code?: string;
				docs?: string;
				hint?: string;
			};
			// Only the validator's structured errors are a client mistake;
			// anything else (a bug, an OOM) must keep its normal 500 path.
			if (!err.code) throw error;
			return c.json(
				{
					success: false,
					error: err.message,
					code: err.code ?? "invalid_argument",
					hint:
						err.hint ??
						"Fix the payload field or omit it; nothing was sent to the device.",
					docs: err.docs,
				},
				400,
			);
		}

		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		const { project, device } = resolved;

		// Dispatch the command to the Durable Object via RPC
		const stub = getDeviceStub(c.env, project.id, device.id);

		let doResult: { status: number; body: string };
		try {
			doResult = await stub.handleCommand({ type, payload } as unknown as Omit<
				DeviceCommand,
				"id"
			>);
		} catch (err) {
			logger.error(err as Error, "Unhandled error");
			return c.json(
				{ success: false, error: "Device service temporarily unavailable" },
				503,
			);
		}

		if (doResult.status === 503) {
			let details: {
				error?: string;
				code?: string;
				hint?: string;
				docs?: string;
			} = {};
			try {
				details = JSON.parse(doResult.body) as typeof details;
			} catch {
				/* plain "Device not connected" body */
			}
			if (details.code) {
				return c.json(
					{
						success: false,
						error: details.error ?? "Device is not ready",
						code: details.code,
						hint: details.hint,
						docs: details.docs,
					},
					503,
				);
			}
			// Stable code so MCP/CLI can tell "this device is offline" (actionable,
			// retry when it reconnects) from a generic backend 503. The plain
			// string body this replaces was the only 503 without a code.
			return c.json(
				{
					success: false,
					error: "Device is not connected",
					code: "device_offline",
					hint: "The device has no open WebSocket. Check its power/network and devicesdk_device_status, then retry once it reconnects.",
					docs: "https://docs.devicesdk.com/errors/device_offline/",
				},
				503,
			);
		}

		if (doResult.status === 504) {
			return c.json(
				{
					success: false,
					error: "Command timed out - device did not respond",
				},
				504,
			);
		}

		// 400 from the session means the firmware did not announce this command
		// (capability gate). Surface the structured, actionable error instead of
		// flattening it into a generic 500.
		if (doResult.status === 400) {
			let details: {
				error?: string;
				code?: string;
				hint?: string;
				docs?: string;
			} = {};
			try {
				details = JSON.parse(doResult.body) as typeof details;
			} catch {
				/* keep the raw body as the message */
			}
			return c.json(
				{
					success: false,
					error: (details.error ?? doResult.body).slice(0, 500),
					code: details.code,
					hint: details.hint,
					docs: details.docs,
				},
				400,
			);
		}

		if (doResult.status !== 200) {
			// The error body is device-owned and unbounded; cap it so a chatty
			// or compromised device can't bloat the API response.
			const message = doResult.body.slice(0, 500);
			return c.json({ success: false, error: message }, 500);
		}

		let deviceResponse: {
			id: string;
			type: string;
			payload: Record<string, unknown>;
		};
		try {
			deviceResponse = JSON.parse(doResult.body) as {
				id: string;
				type: string;
				payload: Record<string, unknown>;
			};
		} catch {
			return c.json(
				{ success: false, error: "Invalid response from device" },
				500,
			);
		}

		return c.json({
			success: true,
			result: deviceResponse,
		});
	}
}
