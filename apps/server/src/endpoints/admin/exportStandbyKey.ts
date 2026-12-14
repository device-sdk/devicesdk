import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { recordOtaAudit } from "../../foundation/otaAudit";
import { exportStandbyKey } from "../../foundation/otaKeys";
import type { AppContext } from "../../types";

const MIN_PASSPHRASE_LENGTH = 12;

export class ExportStandbyKey extends BaseRoute {
	public schema = {
		tags: ["Admin"],
		summary: "Export the standby OTA private key once, encrypted",
		description:
			"Encrypts the standby PKCS#8 private key with scrypt/AES-256-GCM and " +
			"deletes it from DATA_DIR. The response is the only copy: store it " +
			"offline with the passphrase. A second export returns 409.",
		operationId: "admin-ota-standby-export",
		request: {
			body: {
				content: {
					"application/json": {
						schema: z.object({
							passphrase: z.string().min(MIN_PASSPHRASE_LENGTH).max(1024),
						}),
					},
				},
			},
		},
		responses: {
			"200": { description: "Encrypted standby key" },
			"409": { description: "Standby private key already exported" },
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { passphrase } = data.body;
		try {
			const exported = await exportStandbyKey(c.env.config.dataDir, passphrase);
			recordOtaAudit(
				c.env.qb.db,
				"standby_export",
				{ userId: c.get("user").id },
				{ key_id: exported.key_id },
			);
			return c.json({
				success: true,
				result: {
					key: exported,
					warning: "This is the only copy of the standby private key.",
				},
			});
		} catch (error) {
			if ((error as Error).message.includes("already exported")) {
				return c.json(
					{
						success: false,
						error: "The standby private key was already exported.",
						code: "standby_key_not_present",
					},
					409,
				);
			}
			throw error;
		}
	}
}
