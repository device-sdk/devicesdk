import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { otaUnavailableResponse } from "../../foundation/otaAvailability";
import { listCachedAppImages } from "../../foundation/otaImage";
import { describeOtaDevice, offerOta } from "../../foundation/otaUpdate";
import type { AppContext, tableDevices, tableProjects } from "../../types";

const params = z.object({ projectId: z.string().min(1).max(36) });

async function loadProject(c: AppContext, slug: string) {
	const project = await c.env.qb
		.fetchOne<tableProjects>({
			tableName: "projects",
			where: {
				conditions: ["user_id = ?1", "project_slug = ?2"],
				params: [c.get("user").id, slug],
			},
		})
		.execute()
		.then((r) => r.results);
	if (!project) return null;
	const listed = await c.env.qb
		.fetchAll<tableDevices>({
			tableName: "devices",
			where: { conditions: ["project_id = ?1"], params: [project.id] },
			orderBy: "device_slug",
		})
		.execute();
	return { project, devices: listed.results ?? [] };
}

export class GetProjectOta extends BaseRoute {
	public schema = {
		tags: ["Projects"],
		summary: "Firmware state of every device in a project",
		description:
			"For each device: the running firmware, whether a newer build exists and " +
			"the last OTA attempt. `update.approved` is " +
			"false until an admin signs that build.",
		operationId: "projects-ota-overview",
		request: { params },
		responses: {
			"200": {
				description: "Firmware state per device",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							releases: z.array(
								z.object({
									target: z.string(),
									version: z.string(),
									build: z.number().int(),
								}),
							),
							devices: z.array(
								z.object({
									device_id: z.string(),
									name: z.string().nullable(),
									state: z.enum([
										"update_available",
										"up_to_date",
										"updating",
										"offline",
										"unsupported",
									]),
									device_type: z.string().nullable(),
									firmware_version: z.string().nullable(),
									update: z
										.object({
											target: z.string(),
											build: z.number().int(),
											version: z.string().nullable(),
											approved: z.boolean(),
										})
										.nullable(),
									last_attempt: z
										.object({
											build: z.number().int(),
											status: z.string(),
											result_code: z.string().nullable(),
											updated_at: z.number(),
										})
										.nullable(),
								}),
							),
						}),
					}),
				),
			},
			"404": { description: "Project not found" },
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const found = await loadProject(c, data.params.projectId);
		if (!found) {
			return c.json({ success: false, error: "Project not found" }, 404);
		}
		const releases = await listCachedAppImages(c.env.config.firmwaresDir);
		const devices = await Promise.all(
			found.devices.map((device) => describeOtaDevice(c.env, device, releases)),
		);
		return c.json({ success: true, result: { releases, devices } });
	}
}

export class UpdateProjectOta extends BaseRoute {
	public schema = {
		tags: ["Projects"],
		summary: "Send signed OTA offers to a project's devices",
		description:
			"Offers the newest signed build to every connected device that runs an " +
			"older one, or only to `device_ids`. `confirm:true` is required. Each " +
			"device reports its own result: one that cannot update does not stop the " +
			"others. Follow the progress with GET.",
		operationId: "projects-ota-update",
		request: {
			params,
			body: contentJson(
				z.object({
					confirm: z.literal(true),
					device_ids: z
						.array(z.string().min(1).max(36))
						.min(1)
						.max(1000)
						.optional(),
				}),
			),
		},
		responses: {
			"200": {
				description: "Result per device",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							sent: z.number().int(),
							devices: z.array(
								z.object({
									device_id: z.string(),
									sent: z.boolean(),
									build: z.number().int().optional(),
									code: z.string().optional(),
									error: z.string().optional(),
								}),
							),
						}),
					}),
				),
			},
			"404": { description: "Project or device not found" },
		},
	};

	public async handle(c: AppContext) {
		const blocked = await otaUnavailableResponse(c);
		if (blocked) return blocked;
		const data = await this.getValidatedData<typeof this.schema>();
		const found = await loadProject(c, data.params.projectId);
		if (!found) {
			return c.json({ success: false, error: "Project not found" }, 404);
		}
		const wanted = data.body.device_ids && new Set(data.body.device_ids);
		const devices = wanted
			? found.devices.filter((device) => wanted.has(device.device_slug))
			: found.devices;
		if (wanted && devices.length !== wanted.size) {
			const known = new Set(devices.map((device) => device.device_slug));
			const missing = [...wanted].filter((slug) => !known.has(slug));
			return c.json(
				{ success: false, error: `Device not found: ${missing.join(", ")}` },
				404,
			);
		}
		const results = await Promise.all(
			devices.map(async (device) => {
				const offer = await offerOta(c.env, {
					userId: c.get("user").id,
					project: { id: found.project.id, slug: data.params.projectId },
					device: { id: device.id, slug: device.device_slug },
				});
				return offer.ok
					? { device_id: device.device_slug, sent: true, build: offer.build }
					: {
							device_id: device.device_slug,
							sent: false,
							code: offer.code,
							error: offer.error,
						};
			}),
		);
		return c.json({
			success: true,
			result: {
				sent: results.filter((result) => result.sent).length,
				devices: results,
			},
		});
	}
}
