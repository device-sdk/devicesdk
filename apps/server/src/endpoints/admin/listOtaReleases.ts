import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { otaUnavailableResponse } from "../../foundation/otaAvailability";
import { listSignedManifests } from "../../foundation/otaSigning";
import { listTrustDocuments } from "../../foundation/otaTrust";
import type { AppContext } from "../../types";

export class ListOtaReleases extends BaseRoute {
	public schema = {
		tags: ["Admin"],
		summary: "List signed OTA manifests",
		operationId: "admin-ota-releases",
		responses: {
			"200": {
				description: "Signed manifests, newest first",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							items: z.array(z.record(z.string(), z.unknown())),
						}),
					}),
				),
			},
		},
	};

	public async handle(c: AppContext) {
		const blocked = await otaUnavailableResponse(c);
		if (blocked) return blocked;
		return c.json({
			success: true,
			result: { items: listSignedManifests(c.env.qb.db) },
		});
	}
}

export class ListOtaTrust extends BaseRoute {
	public schema = {
		tags: ["Admin"],
		summary: "List signed trust_update history",
		operationId: "admin-ota-trust",
		responses: {
			"200": {
				description: "Signed trust documents in trust_seq order",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							items: z.array(z.record(z.string(), z.unknown())),
						}),
					}),
				),
			},
		},
	};

	public async handle(c: AppContext) {
		const blocked = await otaUnavailableResponse(c);
		if (blocked) return blocked;
		return c.json({
			success: true,
			result: { items: listTrustDocuments(c.env.qb.db) },
		});
	}
}
