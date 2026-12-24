import {
	activeOtaAttempt,
	attemptByNonce,
	markOtaAttempt,
	OTA_ROLLBACK_INFER_QUIET_MS,
	type OtaAttemptRow,
	rolledBackOtaAttempt,
} from "../foundation/otaAttempts";
import type { DeviceContext } from "./deviceContext";
import type { DeviceFeed } from "./deviceFeed";
import type { RuntimeSocket } from "./types";

/** Records the outcome that a device reports for its update. */
export function applyOtaResult(
	context: DeviceContext,
	feed: DeviceFeed,
	payload: Record<string, unknown>,
): void {
	const resultNonce = payload.nonce;
	const attempt =
		typeof resultNonce === "string"
			? attemptByNonce(context.db, context.deviceId, resultNonce)
			: null;
	if (attempt) {
		const ok = payload.ok === true;
		const code =
			typeof payload.code === "string" ? payload.code.slice(0, 64) : null;
		// A bootloader/timeout rollback never sends ota_result; it is
		// inferred on reconnect. An explicit failure result therefore
		// always means the running image was kept.
		const status = ok ? "committed" : "failed";
		if (
			attempt.status === "committed" &&
			attempt.result_code !== "superseded" &&
			!ok
		) {
			feed.persistLog(
				"warn",
				`Ignoring stale OTA failure after commit${code ? `: ${code}` : ""}`,
			);
			return;
		}
		markOtaAttempt(context.db, attempt.id, status, {
			resultCode: code,
			clearResultCode: ok,
		});
		feed.persistLog(
			ok ? "info" : "error",
			`OTA ${status}${code ? `: ${code}` : ""}`,
		);
	}
}

function sendOtaCommit(
	context: DeviceContext,
	ws: RuntimeSocket,
	attempt: OtaAttemptRow,
): void {
	try {
		ws.send(
			JSON.stringify({
				type: "ota_commit",
				payload: { build: attempt.build, nonce: attempt.nonce },
			}),
		);
	} catch (error) {
		context.logger.warn("Failed to send ota_commit", { error });
	}
}

/**
 * Compares the build of a device that has just connected with its open update
 * attempt: confirms the new image, or notices that it was rolled back.
 */
export function reconcileOtaAttempt(
	context: DeviceContext,
	ws: RuntimeSocket,
	buildSeq: number | undefined,
): void {
	const now = Date.now();
	const attempt = activeOtaAttempt(context.db, context.deviceId);
	if (!attempt) {
		if (buildSeq === undefined) return;
		// An inferred rollback is treated as a failure only until the real
		// ota_result arrives (or the device boots the target build and asks
		// for ota_commit again within the TTL). The handshake carries
		// build_seq, not the nonce, so revive by matching the attempt build.
		const rolledBack = rolledBackOtaAttempt(
			context.db,
			context.deviceId,
			buildSeq,
		);
		if (!rolledBack) return;
		markOtaAttempt(context.db, rolledBack.id, "verifying", {
			clearResultCode: true,
		});
		context.logger.info("OTA attempt revived on reconnect", {
			deviceId: context.deviceId,
			build: rolledBack.build,
		});
		sendOtaCommit(context, ws, rolledBack);
		return;
	}
	if (buildSeq === attempt.build) {
		// Already verifying/offered with the target build means the device
		// booted it without our ota_commit being pending (manual USB flash,
		// or a commit that was already delivered): treat it as committed
		// instead of leaving the attempt stuck until the TTL.
		if (attempt.status === "verifying" || attempt.status === "offered") {
			markOtaAttempt(context.db, attempt.id, "committed", {
				resultCode: "superseded",
			});
			context.logger.info("OTA attempt committed on reconnect", {
				deviceId: context.deviceId,
				build: attempt.build,
			});
			return;
		}
		markOtaAttempt(context.db, attempt.id, "verifying", {
			clearResultCode: true,
		});
		sendOtaCommit(context, ws, attempt);
		return;
	}
	// A device that reconnects on an older build after an active attempt
	// starts (download began, image was booted, or the offer was dropped by
	// a reboot) has likely lost that attempt. Wait a short quiet window
	// after updated_at so a spurious handshake during a legitimate download
	// does not lose the OTA, then clear it so a fresh offer is not blocked
	// for the 15-minute TTL. A queued ota_result still wins because it is
	// applied on the next frame and overwrites the inferred status.
	const quietForMs = now - attempt.updated_at;
	if ((buildSeq ?? 0) < attempt.build) {
		if (
			(attempt.status === "downloading" || attempt.status === "verifying") &&
			quietForMs >= OTA_ROLLBACK_INFER_QUIET_MS
		) {
			markOtaAttempt(context.db, attempt.id, "rolled_back", {
				resultCode: "rollback_detected",
			});
			context.logger.warn("OTA rolled back after boot", {
				deviceId: context.deviceId,
				from: attempt.build,
				to: buildSeq ?? 0,
			});
		} else if (attempt.status === "offered" && quietForMs > 2_000) {
			// Grace period: the initial device_connected frame can be
			// processed a few ms after a fresh offer was created on the
			// same connection; do not discard that offer.
			markOtaAttempt(context.db, attempt.id, "failed", {
				resultCode: "offer_lost",
			});
			context.logger.warn("OTA offer lost before download", {
				deviceId: context.deviceId,
				build: attempt.build,
			});
		}
	}
}
