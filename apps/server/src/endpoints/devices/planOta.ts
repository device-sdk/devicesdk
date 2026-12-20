import { randomBytes } from "node:crypto";
import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { getDeviceConnectionStatus } from "../../foundation/deviceStatus";
import {
	activeOtaAttempt,
	createOtaAttempt,
	markOtaAttempt,
} from "../../foundation/otaAttempts";
import { recordOtaAudit } from "../../foundation/otaAudit";
import { otaUnavailableResponse } from "../../foundation/otaAvailability";
import { hasScope } from "../../foundation/scopes";
import type { AppContext, tableDevices, tableProjects } from "../../types";

export class PlanDeviceOta extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "Send a signed OTA install offer",
		description:
			"Validates the device's ota capability, 8 MB flash layout and build_seq, " +
			"selects a signed manifest newer than the running build and records an " +
			"attempt. `confirm:true` is required to send the ota_begin offer to the " +
			"connected device (without it this is a dry run); `build` requires admin. " +
			"The device downloads the image over HTTPS with its pinned CA and reboots; " +
			"follow it with GET .../ota.",
		operationId: "devices-ota-plan",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
				deviceId: z.string().min(1).max(36),
			}),
			body: {
				content: {
					"application/json": {
						schema: z.object({
							confirm: z.boolean().optional(),
							build: z.number().int().positive().optional(),
						}),
					},
				},
				required: false,
			},
		},
		responses: {
			"200": {
				description: "OTA dry-run plan, or sent offer with attempt state",
			},
			"409": { description: "Device is not eligible for OTA" },
		},
	};

	public async handle(c: AppContext) {
		const blocked = await otaUnavailableResponse(c);
		if (blocked) return blocked;
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId } = data.params;
		const body = data.body ?? {};
		const user = c.get("user");
		const qb = c.env.qb;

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
		if (!project)
			return c.json({ success: false, error: "Project not found" }, 404);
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
		if (!device)
			return c.json({ success: false, error: "Device not found" }, 404);

		if (body.build !== undefined) {
			const scopes = c.get("auth").scopes;
			if (!hasScope(scopes, "admin")) {
				return c.json(
					{
						success: false,
						error: "Selecting an explicit --build needs the admin scope.",
						code: "insufficient_scope",
					},
					403,
				);
			}
		}
		if (body.confirm !== true) {
			return c.json({
				success: true,
				result: {
					dry_run: true,
					would_send: false,
					hint: "Pass confirm:true to send the signed OTA offer; the device will download, verify and reboot.",
				},
			});
		}

		const status = await getDeviceConnectionStatus(
			c.env,
			project.id,
			device.id,
		);
		if (!status.connected) {
			return c.json(
				{
					success: false,
					error: "Device is not connected.",
					code: "device_offline",
				},
				409,
			);
		}
		if (!status.capabilities.includes("ota")) {
			return c.json(
				{
					success: false,
					error: "This board has no OTA capability; use USB.",
					code: "ota_not_supported",
				},
				409,
			);
		}
		const flashSize = status.flashSize ?? 0;
		if (flashSize < 8 * 1024 * 1024) {
			return c.json(
				{
					success: false,
					error: `OTA requires an 8 MB layout (device reports ${flashSize} bytes).`,
					code: "ota_not_supported",
				},
				409,
			);
		}
		if (!status.deviceType) {
			return c.json(
				{
					success: false,
					error: "Device did not announce its type.",
					code: "invalid_handshake",
				},
				409,
			);
		}
		const target = `${status.deviceType}-8mb`;
		const currentBuild = status.buildSeq ?? 0;
		const manifest = body.build
			? c.env.qb.db
					.query("SELECT * FROM ota_manifests WHERE target = ?1 AND build = ?2")
					.get(target, body.build)
			: c.env.qb.db
					.query(
						"SELECT * FROM ota_manifests WHERE target = ?1 AND build > ?2 ORDER BY build DESC LIMIT 1",
					)
					.get(target, currentBuild);
		if (!manifest) {
			return c.json(
				{
					success: false,
					error: "No signed release is newer than the running build.",
					code: "no_release",
				},
				409,
			);
		}
		if (activeOtaAttempt(c.env.qb.db, device.id)) {
			return c.json(
				{
					success: false,
					error: "This device already has an OTA attempt in progress.",
					code: "ota_in_progress",
				},
				409,
			);
		}
		const row = manifest as {
			build: number;
			manifest: string;
			signature: string;
			sha256: string;
			size: number;
		};
		const nonce = randomBytes(16).toString("hex");
		const path = `/v1/projects/${projectId}/devices/${deviceId}/ota/${row.build}`;
		let attempt: ReturnType<typeof createOtaAttempt>;
		try {
			attempt = createOtaAttempt(c.env.qb.db, {
				deviceId: device.id,
				target,
				build: row.build,
				nonce,
				manifest: row.manifest,
				signature: row.signature,
			});
		} catch (error) {
			if (
				String((error as Error).message).includes("UNIQUE constraint failed")
			) {
				return c.json(
					{
						success: false,
						error: "This device already has an OTA attempt in progress.",
						code: "ota_in_progress",
					},
					409,
				);
			}
			throw error;
		}
		const sent = c.env.DEVICE.get(project.id, device.id).sendOtaBegin({
			manifest: row.manifest,
			signature: row.signature,
			build: row.build,
			sha256: row.sha256,
			size: row.size,
			target,
			path,
			nonce,
		});
		if (!sent) {
			markOtaAttempt(c.env.qb.db, attempt.id, "failed", {
				resultCode: "send_failed",
			});
			return c.json(
				{
					success: false,
					error: "Device disconnected before the OTA offer could be sent.",
					code: "device_offline",
				},
				409,
			);
		}
		recordOtaAudit(
			c.env.qb.db,
			"ota_begin",
			{ userId: user.id, projectId: project.id, deviceId: device.id },
			{
				target,
				current_build: currentBuild,
				build: row.build,
				nonce: nonce.slice(0, 8),
			},
		);
		return c.json({
			success: true,
			result: {
				dry_run: false,
				sent: true,
				target,
				current_build: currentBuild,
				build: row.build,
				nonce,
			},
		});
	}
}
