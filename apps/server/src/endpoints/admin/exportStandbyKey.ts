import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { recordOtaAudit } from "../../foundation/otaAudit";
import { otaUnavailableResponse } from "../../foundation/otaAvailability";
import {
	confirmStandbyExport,
	exportStandbyKey,
	StandbyConfirmError,
} from "../../foundation/otaKeys";
import type { AppContext } from "../../types";

const MIN_PASSPHRASE_LENGTH = 12;

export class ConfirmStandbyExport extends BaseRoute {
	public schema = {
		tags: ["Admin"],
		summary: "Confirm the standby key was written and decrypted",
		description:
			"Second export step: after the client stores the encrypted blob (0600) and " +
			"proves it decrypts, the server writes the exported marker and only then " +
			"deletes the private key from DATA_DIR. Only for the owner of the server.",
		operationId: "admin-ota-standby-confirm",
		request: {
			body: {
				content: {
					"application/json": {
						schema: z.object({
							key_id: z.string().length(16),
							plaintext_sha256: z.string().regex(/^[a-f0-9]{64}$/),
						}),
					},
				},
			},
		},
		responses: {
			"200": { description: "Standby key marked exported and removed" },
			"409": { description: "No matching pending export" },
		},
	};

	public async handle(c: AppContext) {
		const blocked = await otaUnavailableResponse(c);
		if (blocked) return blocked;
		const data = await this.getValidatedData<typeof this.schema>();
		try {
			await confirmStandbyExport(
				c.env.config.dataDir,
				data.body.key_id,
				data.body.plaintext_sha256,
			);
			recordOtaAudit(
				c.env.qb.db,
				"standby_export_confirm",
				{ userId: c.get("user").id },
				{ key_id: data.body.key_id },
			);
			return c.json({ success: true, result: { exported: true } });
		} catch (error) {
			if (error instanceof StandbyConfirmError) {
				return c.json(
					{ success: false, error: error.message, code: error.code },
					409,
				);
			}
			const fsCode = (error as NodeJS.ErrnoException).code;
			if (fsCode) {
				return c.json(
					{
						success: false,
						error: "Cannot complete the standby export on disk.",
						code: fsCode,
					},
					500,
				);
			}
			throw error;
		}
	}
}

export class ExportStandbyKey extends BaseRoute {
	public schema = {
		tags: ["Admin"],
		summary: "Export the standby OTA private key once, encrypted",
		description:
			"Encrypts the standby PKCS#8 private key with scrypt/AES-256-GCM and " +
			"deletes it from DATA_DIR. The response is the only copy: store it " +
			"offline with the passphrase. A second export returns 409. " +
			"Only for the owner of the server.",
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
		const blocked = await otaUnavailableResponse(c);
		if (blocked) return blocked;
		const data = await this.getValidatedData<typeof this.schema>();
		const { passphrase } = data.body;
		try {
			const exported = await exportStandbyKey(c.env.config.dataDir, passphrase);
			recordOtaAudit(
				c.env.qb.db,
				"standby_export_prepare",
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
			const fsCode = (error as NodeJS.ErrnoException).code;
			if (fsCode) {
				return c.json(
					{
						success: false,
						error: "Cannot read the standby key.",
						code: fsCode,
					},
					500,
				);
			}
			throw error;
		}
	}
}
