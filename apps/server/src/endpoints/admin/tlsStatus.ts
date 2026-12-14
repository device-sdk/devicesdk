import { hostname as osHostname } from "node:os";
import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { ensureTlsMaterial } from "../../foundation/tlsCerts";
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
							ca_pem: z.string(),
							standby_ca_pem: z.string(),
							cross_ca_pem: z.string(),
							leaf_pem: z.string(),
							not_after: z.string(),
							sans: z.object({
								dns: z.array(z.string()),
								ips: z.array(z.string()),
							}),
							pinned_ca_file: z.string().nullable(),
						}),
					}),
				),
			},
		},
	};

	public async handle(c: AppContext) {
		const material = await ensureTlsMaterial(c.env.config.dataDir, {
			hostname: osHostname(),
			mdnsHostname: c.env.config.mdnsHostname,
		});
		return c.json({
			success: true,
			result: {
				enabled: c.env.config.tlsEnabled,
				allow_plaintext: c.env.config.tlsAllowPlaintext,
				fingerprint: material.fingerprint,
				ca_pem: material.caPem,
				standby_ca_pem: material.standbyCaPem,
				cross_ca_pem: material.crossCaPem,
				leaf_pem: material.leafPem,
				not_after: material.leafNotAfter.toISOString(),
				sans: material.sans,
				pinned_ca_file: c.env.config.tlsPinnedCaFile || null,
			},
		});
	}
}
