import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { otaUnavailableResponse } from "../../foundation/otaAvailability";
import { offerOta } from "../../foundation/otaUpdate";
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

		const offer = await offerOta(c.env, {
			userId: user.id,
			project: { id: project.id, slug: projectId },
			device: { id: device.id, slug: deviceId },
			build: body.build,
		});
		if (!offer.ok) {
			return c.json(
				{ success: false, error: offer.error, code: offer.code },
				409,
			);
		}
		return c.json({
			success: true,
			result: {
				dry_run: false,
				sent: true,
				target: offer.target,
				current_build: offer.currentBuild,
				build: offer.build,
				nonce: offer.nonce,
			},
		});
	}
}
