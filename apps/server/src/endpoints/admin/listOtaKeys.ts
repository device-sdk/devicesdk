import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { otaUnavailableResponse } from "../../foundation/otaAvailability";
import { getOtaKeys } from "../../foundation/otaKeys";
import { ensureInitialTrust } from "../../foundation/otaTrust";
import type { AppContext } from "../../types";

export class ListOtaKeys extends BaseRoute {
	public schema = {
		tags: ["Admin"],
		summary: "List OTA signing public keys",
		operationId: "admin-ota-keys",
		responses: {
			"200": {
				description: "Public keys and the current trust sequence",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							active: z.object({
								key_id: z.string(),
								public_pem: z.string(),
							}),
							standby: z.object({
								key_id: z.string(),
								public_pem: z.string(),
								private_in_data_dir: z.boolean(),
							}),
							trust_seq: z.number(),
						}),
					}),
				),
			},
		},
	};

	public async handle(c: AppContext) {
		const blocked = await otaUnavailableResponse(c);
		if (blocked) return blocked;
		const keys = await getOtaKeys(c.env.config.dataDir);
		const trust = await ensureInitialTrust(c.env.qb.db, keys);
		return c.json({
			success: true,
			result: {
				active: {
					key_id: keys.activeKeyId,
					public_pem: keys.activePublicPem,
				},
				standby: {
					key_id: keys.standbyKeyId,
					public_pem: keys.standbyPublicPem,
					private_in_data_dir: await Bun.file(
						`${c.env.config.dataDir}/.ota-signing-key.standby`,
					).exists(),
				},
				trust_seq: trust.trust_seq,
			},
		});
	}
}
