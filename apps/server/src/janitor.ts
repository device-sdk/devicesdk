import type { BunSqliteQB } from "./db/bunSqliteQB";
import { LOG_RETENTION_MS } from "./foundation/consts";
import { logger } from "./foundation/logger";
import { USAGE_RETENTION_MS } from "./foundation/usageMetrics";
import { pruneAllStateHistory } from "./runtime/stateStore";

export const JANITOR_INTERVAL_MS = 60 * 60 * 1000; // hourly

/** OAuth clients unused for half a year are dropped (their auth codes cascade away). */
const OAUTH_CLIENT_RETENTION_MS = 180 * 24 * 60 * 60 * 1000; // 180 days

/**
 * In-process housekeeping. Runs at boot and then hourly: drops expired
 * sessions, expired CLI auth codes, expired CLI tokens, expired OAuth
 * authorization codes, expired API tokens (OAuth-minted tokens carry a real
 * expires_at; NULL-expiry tokens never match and are left alone), stale OAuth
 * client registrations that have no still-valid authorization codes (their
 * auth codes cascade away with them), device logs past retention, and usage
 * buckets past the longest metrics window.
 */
export function runJanitor(qb: BunSqliteQB): void {
	const now = Date.now();
	try {
		qb.db.query("DELETE FROM user_sessions WHERE expires_at < ?1").run(now);
		qb.db.query("DELETE FROM cli_auth_codes WHERE expires_at < ?1").run(now);
		qb.db.query("DELETE FROM cli_tokens WHERE expires_at < ?1").run(now);
		qb.db.query("DELETE FROM oauth_auth_codes WHERE expires_at < ?1").run(now);
		qb.db
			.query(
				"DELETE FROM oauth_clients WHERE COALESCE(last_used_at, created_at) < ?1 " +
					"AND NOT EXISTS (SELECT 1 FROM oauth_auth_codes WHERE oauth_auth_codes.client_id = oauth_clients.id AND oauth_auth_codes.expires_at > ?2)",
			)
			.run(now - OAUTH_CLIENT_RETENTION_MS, now);
		qb.db
			.query(
				"DELETE FROM tokens WHERE expires_at IS NOT NULL AND expires_at < ?1",
			)
			.run(now);
		qb.db
			.query("DELETE FROM device_logs WHERE created_at < ?1")
			.run(now - LOG_RETENTION_MS);
		// Entity history is time-bounded; the last-known value table is
		// deliberately left alone (it outlives retention by design). The
		// batches yield between them so a first run on a large table cannot
		// block requests.
		void pruneAllStateHistory(qb.db, now).catch((error) => {
			logger.error(error as Error, "Janitor state prune failed");
		});
		qb.db
			.query("DELETE FROM device_usage WHERE bucket_ts < ?1")
			.run(now - USAGE_RETENTION_MS);
	} catch (error) {
		logger.error(error as Error, "Janitor run failed");
	}
}

export function startJanitor(qb: BunSqliteQB): ReturnType<typeof setInterval> {
	runJanitor(qb);
	return setInterval(() => runJanitor(qb), JANITOR_INTERVAL_MS);
}
