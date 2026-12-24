import { join } from "node:path";
import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { recordOtaAudit } from "../../foundation/otaAudit";
import { otaUnavailableResponse } from "../../foundation/otaAvailability";
import { readCachedAppImage } from "../../foundation/otaImage";
import { getOtaKeys } from "../../foundation/otaKeys";
import {
	OtaSigningError,
	signReleaseManifest,
} from "../../foundation/otaSigning";
import type { AppContext } from "../../types";

export class SignOtaRelease extends BaseRoute {
	public schema = {
		tags: ["Admin"],
		summary: "Sign an OTA release manifest",
		description:
			"Verifies the cached `<target>-app.bin` size/sha256 and its GitHub build " +
			"attestation before signing the canonical manifest with the active ECDSA " +
			"P-256 key. With only `target`, build and digest are read from the cached " +
			"image; send them to pin the exact bytes you reviewed. Attestation is " +
			"mandatory; if it cannot be checked the request fails closed.",
		operationId: "admin-ota-sign",
		request: {
			body: contentJson(
				z.object({
					target: z.string().min(3).max(64),
					build: z.number().int().positive().optional(),
					min_build: z.number().int().nonnegative().optional(),
					sha256: z
						.string()
						.regex(/^[a-f0-9]{64}$/)
						.optional(),
					size: z.number().int().positive().optional(),
					version: z.string().max(32).optional(),
				}),
			),
		},
		responses: {
			"201": { description: "Signed manifest" },
			"400": { description: "Invalid or inconsistent manifest" },
			"503": { description: "Attestation verifier unavailable" },
		},
	};

	public async handle(c: AppContext) {
		const blocked = await otaUnavailableResponse(c);
		if (blocked) return blocked;
		const data = await this.getValidatedData<typeof this.schema>();
		const build =
			data.body.build ??
			(await readCachedAppImage(c.env.config.firmwaresDir, data.body.target))
				?.build;
		if (build === undefined) {
			return c.json(
				{
					success: false,
					error: `No readable ${data.body.target}-app.bin in the firmware cache.`,
					code: "artifact_missing",
				},
				400,
			);
		}
		const keys = await getOtaKeys(c.env.config.dataDir);
		try {
			const row = await signReleaseManifest({
				db: c.env.qb.db,
				keys,
				firmwaresDir: c.env.config.firmwaresDir,
				firmwareRepo: c.env.config.firmwareRepo,
				attestationCacheDir: join(c.env.config.dataDir, ".sigstore"),
				target: data.body.target,
				build,
				minBuild: data.body.min_build,
				sha256: data.body.sha256,
				size: data.body.size,
				version: data.body.version,
			});
			recordOtaAudit(
				c.env.qb.db,
				"sign_release",
				{ userId: c.get("user").id },
				{ target: row.target, build: row.build, sha256: row.sha256 },
			);
			return c.json({ success: true, result: { manifest: row } }, 201);
		} catch (error) {
			if (error instanceof OtaSigningError) {
				const status = error.code.startsWith("attestation") ? 503 : 400;
				return c.json(
					{ success: false, error: error.message, code: error.code },
					status,
				);
			}
			if ((error as { code?: string }).code === "attestation_unavailable") {
				return c.json(
					{
						success: false,
						error: (error as Error).message,
						code: "attestation_unavailable",
					},
					503,
				);
			}
			if ((error as { code?: string }).code === "attestation_failed") {
				return c.json(
					{
						success: false,
						error: (error as Error).message,
						code: "attestation_failed",
					},
					400,
				);
			}
			throw error;
		}
	}
}
