export class ExportStandbyCa extends BaseRoute {
	public schema = {
		tags: ["Admin"],
		summary: "Export the standby CA private key once, encrypted",
		description: "Only for the owner of the server.",
		operationId: "admin-tls-standby-export",
		request: {
			body: {
				content: {
					"application/json": {
						schema: z.object({ passphrase: z.string().min(12).max(1024) }),
					},
				},
			},
		},
		responses: { "200": { description: "Encrypted standby CA key" } },
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const keyPath = `${c.env.config.dataDir}/tls/ca-standby-key.pem`;
		if (!(await Bun.file(keyPath).exists())) {
			return c.json(
				{
					success: false,
					error:
						"The standby CA private key was already exported; restore it from the offline blob if needed.",
					code: "standby_ca_exported",
				},
				409,
			);
		}
		try {
			const key = await exportStandbyCa(
				c.env.config.dataDir,
				data.body.passphrase,
			);
			recordOtaAudit(
				c.env.qb.db,
				"standby_ca_export_prepare",
				{ userId: c.get("user").id },
				{ key_id: key.key_id },
			);
			return c.json({ success: true, result: { key } });
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			return c.json(
				{
					success: false,
					error: (error as Error).message,
					code: code ?? "standby_ca_export_failed",
				},
				code ? 500 : 409,
			);
		}
	}
}

export class ConfirmStandbyCa extends BaseRoute {
	public schema = {
		tags: ["Admin"],
		summary: "Confirm the standby CA was written and decrypted",
		description: "Only for the owner of the server.",
		operationId: "admin-tls-standby-confirm",
		request: {
			body: {
				content: {
					"application/json": {
						schema: z.object({
							key_id: z.string().length(64),
							plaintext_sha256: z.string().regex(/^[a-f0-9]{64}$/),
						}),
					},
				},
			},
		},
		responses: { "200": { description: "Standby CA marked exported" } },
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		try {
			await confirmStandbyCa(
				c.env.config.dataDir,
				data.body.key_id,
				data.body.plaintext_sha256,
			);
			recordOtaAudit(
				c.env.qb.db,
				"standby_ca_export_confirm",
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
			const code = (error as NodeJS.ErrnoException).code;
			if (code) {
				return c.json(
					{
						success: false,
						error: "Cannot complete the standby CA export on disk.",
						code,
					},
					500,
				);
			}
			throw error;
		}
	}
}

import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { recordOtaAudit } from "../../foundation/otaAudit";
import { StandbyConfirmError } from "../../foundation/otaKeys";
import {
	confirmStandbyCa,
	exportStandbyCa,
	readTlsMaterial,
} from "../../foundation/tlsCerts";
import type { AppContext } from "../../types";

export class TlsStatus extends BaseRoute {
	public schema = {
		tags: ["Admin"],
		summary: "Show the server TLS identity and pinned CA",
		operationId: "admin-tls-status",
		responses: {
			"200": {
				description: "TLS certificate/CA metadata (no private keys)",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							enabled: z.boolean(),
							allow_plaintext: z.boolean(),
							fingerprint: z.string(),
							leaf_fingerprint: z.string(),
							ca_pem: z.string(),
							standby_ca_pem: z.string(),
							cross_ca_pem: z.string(),
							leaf_pem: z.string(),
							not_after: z.string(),
							sans: z.object({
								dns: z.array(z.string()),
								ips: z.array(z.string()),
							}),
							pinned_ca: z.boolean(),
						}),
					}),
				),
			},
			"404": { description: "The server has no TLS certificate of its own" },
		},
	};

	public async handle(c: AppContext) {
		const { dataDir } = c.env.config;
		// A server behind a TLS proxy never creates its own certificates.
		if (!(await Bun.file(`${dataDir}/tls/ca.pem`).exists())) {
			return c.json(
				{
					success: false,
					error:
						"This server has no TLS certificate of its own: it runs without TLS or behind a proxy.",
					code: "no_tls_identity",
				},
				404,
			);
		}
		const material = await readTlsMaterial(dataDir);
		return c.json({
			success: true,
			result: {
				enabled: c.env.config.tlsEnabled,
				allow_plaintext: c.env.config.tlsAllowPlaintext,
				fingerprint: material.fingerprint,
				leaf_fingerprint: material.leafFingerprint,
				ca_pem: material.caPem,
				standby_ca_pem: material.standbyCaPem,
				cross_ca_pem: material.crossCaPem,
				leaf_pem: material.leafPem,
				not_after: material.leafNotAfter.toISOString(),
				sans: material.sans,
				pinned_ca: Boolean(c.env.config.tlsPinnedCaFile),
			},
		});
	}
}
