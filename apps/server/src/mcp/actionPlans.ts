import type { DeviceCommandType } from "@devicesdk/core";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { MAX_COMMAND_PAYLOAD_BYTES } from "../foundation/commandPayload";
import {
	commandClass,
	commandEffects,
	SCRIPT_DEPLOY_EFFECTS,
} from "../foundation/commandSafety";
import { successResult } from "./errors";
import type { DeviceLookup } from "./toolHelpers";

/**
 * Pure plan builders for the mutating MCP tools (plans/016 F2.3).
 *
 * `dry_run` and a missing `confirm` both answer with the same shape: what
 * would happen, what was validated, and how to proceed. Nothing here touches
 * the device or the database - the caller decides whether to execute, and the
 * plan is what the agent shows the user before asking for confirmation.
 */

/** The subset of the device status endpoint a plan needs. */
export interface DeviceSnapshot {
	/** `null` when the caller lacks `read` or the status call failed. */
	connected: boolean | null;
	firmware_version: string | null;
	protocol: number | null;
	capabilities: string[] | null;
	current_version_id: string | null;
}

/** Additive advisory attached to an executed write result (plans/025). */
export interface ToolNotice {
	code: "confirm_ignored" | "plan_token_ignored";
	message: string;
}

/**
 * Notices for a call that executed directly even though its caller sent
 * `confirm: true` and/or a `plan_token`; neither control was needed. A supplied
 * plan token is ignored without being checked or consumed, and its value is
 * never copied into a notice.
 */
export function ignoredControlNotices(options: {
	confirm?: boolean;
	planToken?: string;
	confirmMessage: string;
}): ToolNotice[] {
	const notices: ToolNotice[] = [];
	if (options.confirm === true) {
		notices.push({ code: "confirm_ignored", message: options.confirmMessage });
	}
	if (options.planToken !== undefined) {
		notices.push({
			code: "plan_token_ignored",
			message:
				"plan_token was ignored: this call does not require one, so it was neither checked nor consumed.",
		});
	}
	return notices;
}

/** Adds `notices` inside the REST success `result`; leaves empty lists out. */
export function attachNotices(
	body: Record<string, unknown>,
	notices: ToolNotice[],
): Record<string, unknown> {
	if (notices.length === 0) return body;
	const result = body.result;
	if (!result || typeof result !== "object" || Array.isArray(result)) {
		return body;
	}
	return {
		...body,
		result: {
			...(result as Record<string, unknown>),
			notices,
		},
	};
}

export const UNVERIFIED_DEVICE: DeviceSnapshot = {
	connected: null,
	firmware_version: null,
	protocol: null,
	capabilities: null,
	current_version_id: null,
};

/** Parses a successful `GET .../status` body, tolerating partial shapes. */
export function parseDeviceSnapshot(body: unknown): DeviceSnapshot {
	const result = (body as { result?: Record<string, unknown> } | undefined)
		?.result;
	if (!result || typeof result !== "object") return UNVERIFIED_DEVICE;
	const capabilities = Array.isArray(result.capabilities)
		? result.capabilities.filter(
				(name): name is string => typeof name === "string",
			)
		: null;
	return {
		connected: typeof result.connected === "boolean" ? result.connected : null,
		firmware_version:
			typeof result.firmware_version === "string"
				? result.firmware_version
				: null,
		protocol: typeof result.protocol === "number" ? result.protocol : null,
		capabilities,
		current_version_id:
			typeof result.current_version_id === "string"
				? result.current_version_id
				: null,
	};
}

interface PlanResultInput {
	plan: Record<string, unknown>;
	validation: Record<string, unknown>;
	requiresConfirmation: boolean;
	dryRun: boolean;
	howToConfirm: string;
	planToken: string;
}

function planResult(input: PlanResultInput): CallToolResult {
	return successResult({
		success: true,
		result: {
			requires_confirmation: input.requiresConfirmation,
			dry_run: input.dryRun,
			executed: false,
			plan: input.plan,
			validation: input.validation,
			plan_token: input.planToken,
			how_to_confirm: input.howToConfirm,
		},
	});
}

/**
 * Generic plan for a destructive action whose only "effect" is the operation
 * itself (delete project/device, rotate a device token, batch deploy). Same
 * shape as the command plans so a client can render every plan identically.
 */
export function confirmationPlan(options: {
	tool: string;
	plan: Record<string, unknown>;
	validation?: Record<string, unknown>;
	howToConfirm: string;
	planToken: string;
	dryRun?: boolean;
	requiresConfirmation?: boolean;
}): CallToolResult {
	return planResult({
		plan: { tool: options.tool, ...options.plan },
		validation: options.validation ?? {},
		requiresConfirmation: options.requiresConfirmation ?? true,
		dryRun: options.dryRun ?? false,
		howToConfirm: options.howToConfirm,
		planToken: options.planToken,
	});
}

export function commandPlan(options: {
	projectId: string;
	deviceId: string;
	type: DeviceCommandType;
	payload: Record<string, unknown>;
	device: DeviceSnapshot;
	lookup: DeviceLookup;
	payloadValid: boolean;
	payloadBytes: number;
	dryRun: boolean;
	requiresConfirmation: boolean;
	planToken: string;
}): CallToolResult {
	const { device, type } = options;
	const commandSupported =
		device.capabilities === null ? null : device.capabilities.includes(type);
	const handshakeIncomplete =
		device.connected === true && device.protocol === null;
	const wouldSucceed = options.payloadValid
		? device.connected === null || commandSupported === null
			? null
			: device.connected && !handshakeIncomplete && commandSupported
		: false;

	let howToConfirm: string;
	if (!options.payloadValid) {
		howToConfirm =
			"Fix the payload first: it must be a JSON object of at most 4096 bytes when serialized. Nothing was sent.";
	} else if (options.lookup === "forbidden") {
		howToConfirm =
			"This token has no `read` scope, so the device state could not be verified. Show the plan to the user and call again with confirm: true and the plan_token from this plan to execute it anyway, or add `read` to see the validation.";
	} else if (options.requiresConfirmation) {
		howToConfirm =
			"Show this plan to the user, then call devicesdk_send_command again with confirm: true and the plan_token from this plan (dry_run omitted or false) to execute it.";
	} else {
		howToConfirm = `No confirmation needed for a ${commandClass(type)} command: call devicesdk_send_command again without dry_run to execute it.`;
	}

	return planResult({
		plan: {
			tool: "devicesdk_send_command",
			command: type,
			command_class: commandClass(type),
			// Echo the payload only when it is small enough to be valid; an
			// oversized payload is reported by size, not copied into the reply.
			...(options.payloadValid ? { payload: options.payload } : {}),
			payload_bytes: options.payloadBytes,
			device: {
				projectId: options.projectId,
				deviceId: options.deviceId,
			},
			effects: commandEffects(type),
		},
		validation: {
			device_lookup: options.lookup,
			device_connected: device.connected,
			payload_valid: options.payloadValid,
			payload_bytes: options.payloadBytes,
			max_payload_bytes: MAX_COMMAND_PAYLOAD_BYTES,
			firmware_version: device.firmware_version,
			handshake_complete:
				device.connected === null ? null : !handshakeIncomplete,
			command_supported: commandSupported,
			would_succeed: wouldSucceed,
		},
		requiresConfirmation: options.requiresConfirmation,
		dryRun: options.dryRun,
		howToConfirm,
		planToken: options.planToken,
	});
}

export function uploadPlan(options: {
	projectId: string;
	deviceId: string;
	entrypoint: string;
	scriptBytes: number;
	device: DeviceSnapshot;
	lookup: DeviceLookup;
	dryRun: boolean;
	requiresConfirmation: boolean;
	planToken: string;
}): CallToolResult {
	const restartsDevice = options.device.connected === true;
	return planResult({
		plan: {
			tool: "devicesdk_upload_script",
			device: {
				projectId: options.projectId,
				deviceId: options.deviceId,
			},
			entrypoint: options.entrypoint,
			script_bytes: options.scriptBytes,
			current_version_id: options.device.current_version_id,
			restarts_device: restartsDevice,
			effects: restartsDevice
				? SCRIPT_DEPLOY_EFFECTS
				: [
						"Stores a new script version; the device is offline, so it will run the new code only after its next restart.",
					],
		},
		validation: {
			script_valid: true,
			script_bytes: options.scriptBytes,
			device_lookup: options.lookup,
			device_connected: options.device.connected,
			restarts_device: restartsDevice,
		},
		requiresConfirmation: options.requiresConfirmation,
		dryRun: options.dryRun,
		howToConfirm: options.requiresConfirmation
			? options.lookup === "forbidden"
				? "This token has no `read` scope, so the device state could not be verified. Show the plan to the user and call again with confirm: true and the plan_token from this plan to upload (it may restart a connected device)."
				: "Show this plan to the user, then call devicesdk_upload_script again with confirm: true and the plan_token from this plan to upload and restart the device."
			: "The device is not connected, so this upload will not restart it: call again without dry_run to execute it.",
		planToken: options.planToken,
	});
}

export function deployPlan(options: {
	projectId: string;
	deviceId: string;
	versionId: string;
	versionExists: boolean | null;
	currentVersionId: string | null;
	device: DeviceSnapshot;
	lookup: DeviceLookup;
	dryRun: boolean;
	requiresConfirmation: boolean;
	planToken: string;
}): CallToolResult {
	const restartsDevice = options.device.connected === true;
	return planResult({
		plan: {
			tool: "devicesdk_deploy_version",
			device: {
				projectId: options.projectId,
				deviceId: options.deviceId,
			},
			from_version_id: options.currentVersionId,
			to_version_id: options.versionId,
			restarts_device: restartsDevice,
			effects: [
				...(restartsDevice
					? SCRIPT_DEPLOY_EFFECTS
					: [
							"Points the device at the selected script version; it takes effect on the next restart.",
						]),
				"Replaces the alerts from code with those of the selected version.",
			],
		},
		validation: {
			version_exists: options.versionExists,
			device_lookup: options.lookup,
			device_connected: options.device.connected,
			restarts_device: restartsDevice,
		},
		requiresConfirmation: options.requiresConfirmation,
		dryRun: options.dryRun,
		howToConfirm: options.requiresConfirmation
			? options.lookup === "forbidden"
				? "This token has no `read` scope, so the target version and device state could not be verified. Show the plan to the user and call again with confirm: true and the plan_token from this plan to deploy (it may restart a connected device)."
				: "Show this plan to the user, then call devicesdk_deploy_version again with confirm: true and the plan_token from this plan to deploy and restart the device."
			: "The device is not connected, so deploying will not restart it now: call again without dry_run to execute it.",
		planToken: options.planToken,
	});
}
