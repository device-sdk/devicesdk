import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { z } from "zod";
import { deviceTokenDenied } from "../../foundation/auth";
import { BaseRoute } from "../../foundation/baseRoute";
import { logger } from "../../foundation/logger";
import {
	ATTEMPT_TTL_MS,
	attemptByNonce,
	beginOtaDownload,
	markOtaAttempt,
} from "../../foundation/otaAttempts";
import type { AppContext, tableDevices, tableProjects } from "../../types";

export const OTA_TEST_RESPONSE_DELAY_MAX_MS = 120_000;

/** Test-only response delay (NODE_ENV=test), clamped to a 120 s ceiling. */
export function otaTestResponseDelayMs(
	env: Record<string, string | undefined> = process.env,
): number {
	if (env.NODE_ENV !== "test") return 0;
	const raw = Number(env.DEVICESDK_OTA_TEST_RESPONSE_DELAY_MS);
	if (!Number.isFinite(raw) || raw <= 0) return 0;
	return Math.min(raw, OTA_TEST_RESPONSE_DELAY_MAX_MS);
}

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
		// A device token may only fetch its own image, not a sibling's.
		const auth = c.get("auth");
		if (
			auth?.kind === "device" &&
			(auth.device?.projectId !== project.id ||
				auth.device?.deviceId !== device.id)
		) {
			return deviceTokenDenied(c);
		}

		const attempt = attemptByNonce(c.env.qb.db, device.id, nonce);
		if (!attempt || attempt.build !== build) {
			return c.json({ success: false, error: "OTA attempt not found" }, 404);
		}
		if (
			["offered", "downloading", "verifying"].includes(attempt.status) &&
			Date.now() - attempt.created_at > ATTEMPT_TTL_MS
		) {
			markOtaAttempt(c.env.qb.db, attempt.id, "failed", {
				resultCode: "timeout",
			});
			return c.json(
				{
					success: false,
					error: "OTA attempt expired; request a new offer.",
					code: "ota_expired",
				},
				409,
			);
		}
		if (attempt.status !== "offered" && attempt.status !== "downloading") {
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
		// Hardware-test hook: after the integrity check, optionally corrupt one
		// byte so a real board can prove the streamed SHA-256 rejects it. Only
		// active in test mode and when the flag file exists.
		const corruptFlag = process.env.DEVICESDK_OTA_CORRUPT_DOWNLOAD_FILE;
		if (
			process.env.NODE_ENV === "test" &&
			corruptFlag &&
			existsSync(corruptFlag)
		) {
			bytes[bytes.length - 1] ^= 0xff;
		}
		const claimed = beginOtaDownload(c.env.qb.db, attempt.id);
		if (!claimed) {
			return c.json(
				{
					success: false,
					error: "Download retry limit reached for this nonce.",
					code: "ota_download_limit",
				},
				409,
			);
		}
		const headers = {
			"Content-Type": "application/octet-stream",
			"Content-Length": String(bytes.length),
			"Cache-Control": "no-store",
		};
		// Hardware reliability tests need a window in which the server process
		// is already handling the download request but has not queued the body
		// into kernel buffers, so SIGSTOP/SIGKILL truly stops/cuts the transfer.
		// Test-only (ignored outside NODE_ENV=test); the body stays a normal
		// fixed-length Response so production semantics (Content-Length) match.
		const delayMs = otaTestResponseDelayMs();
		if (delayMs > 0) {
			await new Promise((resolve) => setTimeout(resolve, delayMs));
		}
		return new Response(bytes, { headers });
	}
}
