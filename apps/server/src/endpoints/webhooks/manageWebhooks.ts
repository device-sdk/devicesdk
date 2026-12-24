import { randomBytes } from "node:crypto";
import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { methodNameSchema } from "../../foundation/deviceActions";
import { encryptEnvValue } from "../../foundation/envSecrets";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import type { AppContext } from "../../types";

const MAX_WEBHOOKS_PER_DEVICE = 20;

const deviceParams = z.object({
	projectId: z.string().min(1).max(36),
	deviceId: z.string().min(1).max(36),
});

const webhookShape = z.object({
	id: z.string(),
	method: z.string(),
	/** Path on this server; prepend the address the sender can reach. */
	path: z.string(),
	created_at: z.number(),
	last_used_at: z.number().nullable(),
});

const webhookPath = (id: string) => `/v1/hooks/${id}`;

export class CreateWebhook extends BaseRoute {
	public schema = {
		tags: ["Webhooks"],
		summary: "Create a signed webhook that calls a device method",
		operationId: "webhooks-create",
		request: {
			params: deviceParams,
			body: contentJson(z.object({ method: methodNameSchema })),
		},
		responses: {
			"201": {
				description: "The webhook and its secret (shown only once)",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: webhookShape.extend({ secret: z.string() }),
					}),
				),
			},
			"404": { description: "Project or device not found" },
			"422": { description: "Too many webhooks on this device" },
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId } = data.params;
		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		const { device } = resolved;
		const db = c.env.qb.db;

		const { count } = db
			.query(
				"SELECT COUNT(*) AS count FROM device_webhooks WHERE device_id = ?1",
			)
			.get(device.id) as { count: number };
		if (count >= MAX_WEBHOOKS_PER_DEVICE) {
			return c.json(
				{
					success: false,
					error: `Limit reached. Cannot exceed ${MAX_WEBHOOKS_PER_DEVICE} webhooks per device.`,
				},
				422,
			);
		}

		const id = randomBytes(16).toString("hex");
		const secret = randomBytes(32).toString("hex");
		const now = Date.now();
		db.query(
			`INSERT INTO device_webhooks (id, device_id, method, secret, created_at)
			 VALUES (?1, ?2, ?3, ?4, ?5)`,
		).run(
			id,
			device.id,
			data.body.method,
			encryptEnvValue(secret, c.env.config.apiTokenSecret, device.id, id),
			now,
		);
		return c.json(
			{
				success: true,
				result: {
					id,
					method: data.body.method,
					path: webhookPath(id),
					created_at: now,
					last_used_at: null,
					secret,
				},
			},
			201,
		);
	}
}

export class ListWebhooks extends BaseRoute {
	public schema = {
		tags: ["Webhooks"],
		summary: "List a device's webhooks (secrets are never returned)",
		operationId: "webhooks-list",
		request: { params: deviceParams },
		responses: {
			"200": {
				description: "The device's webhooks",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({ webhooks: z.array(webhookShape) }),
					}),
				),
			},
			"404": { description: "Project or device not found" },
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId } = data.params;
		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		const rows = c.env.qb.db
			.query(
				`SELECT id, method, created_at, last_used_at
				 FROM device_webhooks WHERE device_id = ?1 ORDER BY created_at, id`,
			)
			.all(resolved.device.id) as {
			id: string;
			method: string;
			created_at: number;
			last_used_at: number | null;
		}[];
		return c.json({
			success: true,
			result: {
				webhooks: rows.map((row) => ({ ...row, path: webhookPath(row.id) })),
			},
		});
	}
}

export class DeleteWebhook extends BaseRoute {
	public schema = {
		tags: ["Webhooks"],
		summary: "Delete a webhook; its URL stops working immediately",
		operationId: "webhooks-delete",
		request: {
			params: deviceParams.extend({ webhookId: z.string().min(1).max(64) }),
		},
		responses: {
			"200": {
				description: "Webhook deleted",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({ deleted: z.boolean(), id: z.string() }),
					}),
				),
			},
			"404": { description: "Project, device or webhook not found" },
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId, webhookId } = data.params;
		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		const { changes } = c.env.qb.db
			.query("DELETE FROM device_webhooks WHERE id = ?1 AND device_id = ?2")
			.run(webhookId, resolved.device.id);
		if (changes === 0) {
			return c.json({ success: false, error: "Webhook not found" }, 404);
		}
		return c.json({ success: true, result: { deleted: true, id: webhookId } });
	}
}
