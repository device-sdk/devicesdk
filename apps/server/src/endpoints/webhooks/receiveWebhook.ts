import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { callDeviceMethod } from "../../foundation/deviceActions";
import { decryptEnvValue } from "../../foundation/envSecrets";
import {
	HUB_SIGNATURE_HEADER,
	SIGNATURE_HEADER,
	verifyWebhook,
} from "../../foundation/webhookSignature";
import type { AppContext } from "../../types";
import { actionResponses } from "../devices/callMethod";

interface WebhookRow {
	device_id: string;
	method: string;
	secret: string;
	device_slug: string;
	project_id: string;
	project_slug: string;
	user_id: string;
}

/** Never handed to the script: credentials and the signature itself. */
const HIDDEN_HEADERS = new Set([
	"authorization",
	"cookie",
	SIGNATURE_HEADER.toLowerCase(),
	HUB_SIGNATURE_HEADER.toLowerCase(),
	"x-hub-signature",
]);

function parseBody(raw: string): unknown {
	if (raw === "") return null;
	try {
		return JSON.parse(raw);
	} catch {
		return raw;
	}
}

export class ReceiveWebhook extends BaseRoute {
	public schema = {
		tags: ["Webhooks"],
		summary: "Run the webhook's device method (signed, no token)",
		description:
			"Authenticated by the signature: `X-DeviceSDK-Signature: t=<unix seconds>,v1=<hex>` " +
			"(HMAC-SHA-256 of `<t>.<raw body>`, at most 5 minutes old) or the GitHub-style " +
			"`X-Hub-Signature-256: sha256=<hex>` (HMAC-SHA-256 of the raw body).",
		operationId: "webhooks-receive",
		security: [],
		request: { params: z.object({ webhookId: z.string().min(1).max(64) }) },
		responses: {
			...actionResponses,
			"401": {
				description:
					"Unknown webhook, or missing/invalid/expired signature (code `invalid_signature`)",
			},
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { webhookId } = data.params;
		const raw = await c.req.raw.text();
		const db = c.env.qb.db;
		const row = db
			.query(
				`SELECT w.device_id, w.method, w.secret, d.device_slug,
				        p.id AS project_id, p.project_slug, p.user_id
				 FROM device_webhooks w
				 JOIN devices d ON d.id = w.device_id
				 JOIN projects p ON p.id = d.project_id
				 WHERE w.id = ?1`,
			)
			.get(webhookId) as WebhookRow | null;

		const now = Date.now();
		// One answer for an unknown id and a bad signature, so the response
		// does not reveal which webhooks exist.
		if (
			!row ||
			!verifyWebhook(
				decryptEnvValue(
					row.secret,
					c.env.config.apiTokenSecret,
					row.device_id,
					webhookId,
				),
				raw,
				c.req.raw.headers,
				now,
			)
		) {
			return c.json(
				{
					success: false,
					error: "Unknown webhook or invalid signature.",
					code: "invalid_signature",
				},
				401,
			);
		}

		db.query("UPDATE device_webhooks SET last_used_at = ?1 WHERE id = ?2").run(
			now,
			webhookId,
		);
		const headers = Object.fromEntries(
			[...c.req.raw.headers].filter(([name]) => !HIDDEN_HEADERS.has(name)),
		);
		const outcome = await callDeviceMethod(
			c.env,
			{
				userId: row.user_id,
				projectId: row.project_id,
				projectSlug: row.project_slug,
				deviceId: row.device_id,
				deviceSlug: row.device_slug,
			},
			row.method,
			[{ body: parseBody(raw), headers }],
		);
		return c.json(outcome.body, outcome.status);
	}
}
