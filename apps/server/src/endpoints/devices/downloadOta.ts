import { createHash } from "node:crypto";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { logger } from "../../foundation/logger";
import { attemptByNonce, markOtaAttempt } from "../../foundation/otaAttempts";
import type { AppContext, tableDevices, tableProjects } from "../../types";

/** Signed OTA app image; the device authenticates with its device token. */
export class DownloadOta extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "Download a signed OTA app image",
		operationId: "devices-ota-download",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
				deviceId: z.string().min(1).max(36),
				build: z.coerce.number().int().positive(),
			}),
		},
		responses: {
			"200": { description: "Application image" },
			"404": { description: "No matching attempt/artifact" },
			"409": { description: "Attempt not downloadable" },
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId, build } = data.params;
		const nonce = c.req.header("x-ota-nonce");
		if (!nonce || !/^[a-f0-9]{32}$/.test(nonce)) {
			return c.json(
				{
					success: false,
					error: "Missing or invalid X-OTA-Nonce.",
					code: "ota_nonce",
				},
				400,
			);
		}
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

		const attempt = attemptByNonce(c.env.qb.db, device.id, nonce);
		if (!attempt || attempt.build !== build) {
			return c.json({ success: false, error: "OTA attempt not found" }, 404);
		}
		if (!["offered", "downloading", "verifying"].includes(attempt.status)) {
			return c.json(
				{
					success: false,
					error: `Attempt is ${attempt.status}`,
					code: "ota_not_downloadable",
				},
				409,
			);
		}
		const manifestRow = c.env.qb.db
			.query(
				"SELECT sha256, size FROM ota_manifests WHERE target = ?1 AND build = ?2",
			)
			.get(attempt.target, attempt.build) as {
			sha256: string;
			size: number;
		} | null;
		if (!manifestRow) {
			return c.json({ success: false, error: "Signed manifest missing" }, 404);
		}
		const object = await c.env.FIRMWARES.get(`${attempt.target}-app.bin`);
		if (!object)
			return c.json({ success: false, error: "Firmware missing" }, 404);
		const bytes = new Uint8Array(await object.arrayBuffer());
		if (
			bytes.length !== manifestRow.size ||
			createHash("sha256").update(bytes).digest("hex") !== manifestRow.sha256
		) {
			logger.error(null, "OTA artifact differs from the signed manifest", {
				target: attempt.target,
				build: attempt.build,
			});
			return c.json(
				{ success: false, error: "OTA artifact integrity check failed" },
				409,
			);
		}
		markOtaAttempt(c.env.qb.db, attempt.id, "downloading", {
			bytes: bytes.length,
		});
		return new Response(bytes, {
			headers: {
				"Content-Type": "application/octet-stream",
				"Content-Length": String(bytes.length),
				"Cache-Control": "no-store",
			},
		});
	}
}
