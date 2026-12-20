import type { Database } from "bun:sqlite";
import { createHash, timingSafeEqual } from "node:crypto";
import { listBackups } from "../backup/service";
import type { ServerConfig } from "../config";
import { backupFailureCount } from "./backupMetrics";

/**
 * Prometheus `/metrics` exposition (plans/022 I12).
 *
 * Text format 0.0.4 with only global aggregates: no user, project or device
 * ids/labels. The only label is the constant build version in
 * `devicesdk_build_info`. Auth is a dedicated bearer token compared in
 * constant time (SHA-256 + timingSafeEqual, so length does not leak).
 */
export function isMetricsAuthorized(
	header: string | undefined,
	expectedToken: string,
): boolean {
	if (!header) return false;
	const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
	if (!match?.[1]) return false;
	const presented = createHash("sha256").update(match[1], "utf8").digest();
	const expected = createHash("sha256").update(expectedToken, "utf8").digest();
	return timingSafeEqual(presented, expected);
}

function escapeLabel(value: string): string {
	return value
		.replaceAll("\\", "\\\\")
		.replaceAll("\n", "\\n")
		.replaceAll('"', '\\"');
}

interface Metric {
	name: string;
	type: "gauge" | "counter";
	help: string;
	value: number | string;
	labels?: string;
}

function renderMetric(metric: Metric): string {
	const labels = metric.labels ? `{${metric.labels}}` : "";
	return [
		`# HELP ${metric.name} ${metric.help}`,
		`# TYPE ${metric.name} ${metric.type}`,
		`${metric.name}${labels} ${metric.value}`,
	].join("\n");
}

export const PROMETHEUS_CACHE_TTL_MS = 10_000;

interface MetricsCacheEntry {
	body?: string;
	expiresAt: number;
	inflight?: Promise<string>;
}

const cacheByDb = new WeakMap<Database, MetricsCacheEntry>();

export interface PrometheusMetricsInput {
	db: Database;
	config: ServerConfig;
	version: string;
}

export async function renderPrometheusMetrics(
	input: PrometheusMetricsInput,
): Promise<string> {
	const { db, config, version } = input;

	const count = (sql: string): number => {
		const row = db.query(sql).get() as { n: number | null } | null;
		return Number(row?.n ?? 0);
	};

	const devicesTotal = count("SELECT COUNT(*) AS n FROM devices");
	const devicesConnected = count(
		"SELECT COUNT(*) AS n FROM devices WHERE connected = 1",
	);
	const devicesWithError = count(
		"SELECT COUNT(*) AS n FROM devices WHERE last_error_at IS NOT NULL",
	);
	const errorLogs = count(
		"SELECT COUNT(*) AS n FROM device_logs WHERE level = 'error'",
	);

	const usage = (db
		.query(
			`SELECT
				COALESCE(SUM(messages_in), 0) AS messages_in,
				COALESCE(SUM(messages_out), 0) AS messages_out,
				COALESCE(SUM(bytes_in), 0) AS bytes_in,
				COALESCE(SUM(bytes_out), 0) AS bytes_out,
				COALESCE(SUM(cron_fires), 0) AS cron_fires,
				COALESCE(SUM(connected_seconds), 0) AS connected_seconds
			 FROM device_usage`,
		)
		.get() ?? {}) as {
		messages_in: number;
		messages_out: number;
		bytes_in: number;
		bytes_out: number;
		cron_fires: number;
		connected_seconds: number;
	};

	const ota = (db
		.query(
			`SELECT
				COUNT(*) AS requests,
				COALESCE(SUM(CASE WHEN status = 'committed' THEN 1 ELSE 0 END), 0) AS successes,
				COALESCE(SUM(CASE WHEN status IN ('failed', 'rolled_back') THEN 1 ELSE 0 END), 0) AS failures,
				COALESCE(SUM(CASE WHEN status IN ('offered', 'downloading', 'verifying') THEN 1 ELSE 0 END), 0) AS active
			 FROM ota_attempts`,
		)
		.get() ?? {}) as {
		requests: number;
		successes: number;
		failures: number;
		active: number;
	};

	let lastBackupMs = 0;
	try {
		const backups = await listBackups({
			dataDir: config.dataDir,
			dbPath: config.dbPath,
			db,
			scriptsDir: config.scriptsDir,
			backupsDir: config.backupsDir,
			keep: config.backupKeep,
			keepPreRestore: config.backupKeepPreRestore,
		});
		for (const backup of backups) {
			if (!backup.id.startsWith("backup-")) continue;
			if (backup.created_at_ms > lastBackupMs) {
				lastBackupMs = backup.created_at_ms;
			}
		}
	} catch {
		// A missing/unreadable backups directory must not break the scrape.
		lastBackupMs = 0;
	}

	const numberOf = (value: unknown): number => {
		const n = Number(value);
		return Number.isFinite(n) ? n : 0;
	};

	const metrics: Metric[] = [
		{
			name: "devicesdk_build_info",
			type: "gauge",
			help: "DeviceSDK server build information.",
			value: 1,
			labels: `version="${escapeLabel(version)}"`,
		},
		{
			name: "devicesdk_devices_total",
			type: "gauge",
			help: "Total number of registered devices.",
			value: devicesTotal,
		},
		{
			name: "devicesdk_devices_connected",
			type: "gauge",
			help: "Number of currently connected devices.",
			value: devicesConnected,
		},
		{
			name: "devicesdk_devices_with_error",
			type: "gauge",
			help: "Number of devices with a recorded last script error.",
			value: devicesWithError,
		},
		{
			name: "devicesdk_messages_in",
			type: "gauge",
			help: "Messages received from devices in the retained usage window (up to 7 days).",
			value: numberOf(usage.messages_in),
		},
		{
			name: "devicesdk_messages_out",
			type: "gauge",
			help: "Messages sent to devices in the retained usage window (up to 7 days).",
			value: numberOf(usage.messages_out),
		},
		{
			name: "devicesdk_bytes_in",
			type: "gauge",
			help: "Bytes received from devices in the retained usage window (up to 7 days).",
			value: numberOf(usage.bytes_in),
		},
		{
			name: "devicesdk_bytes_out",
			type: "gauge",
			help: "Bytes sent to devices in the retained usage window (up to 7 days).",
			value: numberOf(usage.bytes_out),
		},
		{
			name: "devicesdk_cron_fires",
			type: "gauge",
			help: "Cron fires in the retained usage window (up to 7 days).",
			value: numberOf(usage.cron_fires),
		},
		{
			name: "devicesdk_connected_seconds",
			type: "gauge",
			help: "Accumulated connected device seconds in the retained usage window (up to 7 days).",
			value: numberOf(usage.connected_seconds),
		},
		{
			name: "devicesdk_error_logs",
			type: "gauge",
			help: "Error-level device log lines currently retained (up to 24 hours).",
			value: errorLogs,
		},
		{
			name: "devicesdk_ota_requests_total",
			type: "counter",
			help: "Total OTA attempts recorded.",
			value: numberOf(ota.requests),
		},
		{
			name: "devicesdk_ota_successes_total",
			type: "counter",
			help: "OTA attempts committed successfully.",
			value: numberOf(ota.successes),
		},
		{
			name: "devicesdk_ota_failures_total",
			type: "counter",
			help: "OTA attempts failed or rolled back.",
			value: numberOf(ota.failures),
		},
		{
			name: "devicesdk_ota_active",
			type: "gauge",
			help: "OTA attempts currently offered/downloading/verifying.",
			value: numberOf(ota.active),
		},
		{
			name: "devicesdk_backups_last_success_timestamp_seconds",
			type: "gauge",
			help: "Unix timestamp (seconds) of the newest normal backup, 0 if none.",
			value: lastBackupMs > 0 ? Math.floor(lastBackupMs / 1000) : 0,
		},
		{
			name: "devicesdk_backup_failures_total",
			type: "counter",
			help: "Backup creation failures since this server process started.",
			value: backupFailureCount(),
		},
	];

	return `${metrics.map(renderMetric).join("\n")}\n`;
}

/**
 * Returns the rendered exposition, caching the body per database for
 * PROMETHEUS_CACHE_TTL_MS. Callers must authenticate before calling this so
 * unauthenticated requests cannot trigger renders or observe cached data.
 * Concurrent misses share one in-flight render.
 */
export async function getPrometheusMetricsBody(
	input: PrometheusMetricsInput,
	now: number = Date.now(),
): Promise<string> {
	const existing = cacheByDb.get(input.db);
	if (existing?.inflight) return existing.inflight;
	if (existing?.body !== undefined && existing.expiresAt > now) {
		return existing.body;
	}
	const entry: MetricsCacheEntry = existing ?? { expiresAt: 0 };
	cacheByDb.set(input.db, entry);
	const expiresAt = now + PROMETHEUS_CACHE_TTL_MS;
	const inflight = renderPrometheusMetrics(input)
		.then((body) => {
			entry.body = body;
			entry.expiresAt = expiresAt;
			entry.inflight = undefined;
			return body;
		})
		.catch((error) => {
			entry.inflight = undefined;
			throw error;
		});
	entry.inflight = inflight;
	return inflight;
}

/** Clears the cached metrics body for a database (tests and invalidation). */
export function resetPrometheusMetricsCache(db: Database): void {
	cacheByDb.delete(db);
}
