import type { AppContext } from "../types";
import { logger } from "./logger";
import { otaUnavailableReason } from "./otaTrust";

/**
 * OTA routes fail closed with 503 ota_unavailable when the active signing key
 * is not in the latest trust document. The rest of the server keeps running.
 */
export async function otaUnavailableResponse(
	c: AppContext,
): Promise<Response | null> {
	let reason: string | null;
	try {
		reason = await otaUnavailableReason(c.env.qb.db, c.env.config.dataDir);
	} catch (error) {
		// Corrupt/unreadable key files are an operator error: the server must
		// fail loudly at boot, but OTA routes answer 503 instead of a raw 500.
		logger.error(error, "OTA signing keys cannot be read");
		return c.json(
			{
				success: false,
				error:
					"OTA signing keys cannot be read; restore them from the encrypted backup.",
				code: "ota_unavailable",
			},
			503,
		);
	}
	if (!reason) return null;
	return c.json(
		{ success: false, error: reason, code: "ota_unavailable" },
		503,
	);
}
