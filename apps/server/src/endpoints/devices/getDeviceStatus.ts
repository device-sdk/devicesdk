import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { getDeviceConnectionStatus } from "../../foundation/deviceStatus";
import {
	parsePersistedCapabilities,
	parsePersistedLimits,
} from "../../foundation/firmwareCapabilities";
import type { AppContext, tableDevices, tableProjects } from "../../types";

export class GetDeviceStatus extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "Get live connection status for a device",
		operationId: "devices-get-status",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
				deviceId: z.string().min(1).max(36),
			}),
		},
		responses: {
			"200": {
				description: "Returns the live connection status of the device",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							connected: z.boolean(),
							connected_since: z.number().nullable(),
							last_connected_at: z.number().nullable(),
							current_version_id: z.string().nullable(),
							firmware_version: z.string().nullable(),
							device_type: z.string().nullable(),
							protocol: z.number().nullable(),
							capabilities: z.array(z.string()),
							limits: z
								.object({
									max_frame_bytes: z.number(),
									max_command_payload_bytes: z.number(),
								})
								.nullable(),
							telemetry: z
								.object({
									uptime_ms: z.number().optional(),
									free_heap_bytes: z.number().optional(),
									largest_free_block_bytes: z.number().optional(),
									rssi_dbm: z.number().optional(),
									reset_reason: z.string().optional(),
								})
								.nullable(),
							last_error: z
								.object({
									message: z.string(),
									kind: z.string(),
									at: z.number(),
								})
								.nullable(),
						}),
					}),
				),
			},
			"404": {
				description: "Project or device not found",
			},
		},
	};

	public async handle(c: AppContext) {
		const user = c.get("user");
		const qb = c.get("qb");
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId } = data.params;

		// Find the project
		const project = await qb
			.fetchOne<tableProjects>({
				tableName: "projects",
				where: {
					conditions: ["user_id = ?1", "project_slug = ?2"],
					params: [user.id, projectId],
				},
			})
			.execute()
			.then((p) => p.results);

		if (!project) {
			return c.json({ success: false, error: "Project not found" }, 404);
		}

		// Find the device
		const device = await qb
			.fetchOne<tableDevices>({
				tableName: "devices",
				where: {
					conditions: ["project_id = ?1", "device_slug = ?2"],
					params: [project.id, deviceId],
				},
			})
			.execute()
			.then((d) => d.results);

		if (!device) {
			return c.json({ success: false, error: "Device not found" }, 404);
		}

		// Query the Durable Object for live connection state
		const liveStatus = await getDeviceConnectionStatus(
			c.env,
			project.id,
			device.id,
		);

		// Fallback to the persisted columns when the session is not live (same
		// value the session seeds itself from on construction).
		const lastError =
			liveStatus.lastError ??
			(device.last_error_message && device.last_error_at != null
				? {
						message: device.last_error_message,
						kind: device.last_error_kind ?? "error",
						at: device.last_error_at,
					}
				: null);

		return c.json({
			success: true,
			result: {
				connected: liveStatus.connected,
				connected_since: liveStatus.connectedSince,
				last_connected_at: device.last_connected_at ?? null,
				current_version_id: device.current_version_id ?? null,
				firmware_version: liveStatus.connected
					? (liveStatus.firmwareVersion ?? device.firmware_version ?? null)
					: (device.firmware_version ?? null),
				device_type: liveStatus.connected
					? (liveStatus.deviceType ?? device.device_type ?? null)
					: (device.device_type ?? null),
				protocol: liveStatus.protocol ?? device.protocol ?? null,
				capabilities:
					liveStatus.capabilities.length > 0
						? liveStatus.capabilities
						: parsePersistedCapabilities(device.capabilities),
				limits: liveStatus.limits ?? parsePersistedLimits(device.limits),
				// Boot diagnostics from the last handshake (live only).
				telemetry: liveStatus.telemetry ?? null,
				last_error: lastError,
			},
		});
	}
}
