import type { AppContext } from "../types";
import { otaUnavailableReason } from "./otaTrust";

/**
 * OTA routes fail closed with 503 ota_unavailable when the active signing key
 * is not in the latest trust document. The rest of the server keeps running.
 */
export async function otaUnavailableResponse(
	c: AppContext,
): Promise<Response | null> {
	const reason = await otaUnavailableReason(c.env.qb.db, c.env.config.dataDir);
	if (!reason) return null;
	return c.json(
		{ success: false, error: reason, code: "ota_unavailable" },
		503,
	);
}
