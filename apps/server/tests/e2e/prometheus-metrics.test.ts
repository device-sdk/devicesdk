import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { resetBackupFailureCount } from "../../src/foundation/backupMetrics";
import {
	getPrometheusMetricsBody,
	PROMETHEUS_CACHE_TTL_MS,
	resetPrometheusMetricsCache,
} from "../../src/foundation/prometheus";
import { TestServer, type TestUser } from "../harness";

const METRICS_TOKEN = "metrics-e2e-secret-token";
const HEADERS = { "Content-Type": "application/json" };

function metricValue(body: string, name: string): number {
	const line = body
		.split("\n")
		.find((l) => l.startsWith(`${name} `) || l.startsWith(`${name}{`));
	if (!line) throw new Error(`metric ${name} missing`);
	const value = Number(line.slice(line.lastIndexOf(" ") + 1));
	if (!Number.isFinite(value)) throw new Error(`metric ${name} not numeric`);
	return value;
}

function assertValidTextExposition(body: string): void {
	expect(body.endsWith("\n")).toBe(true);
	const lines = body.trimEnd().split("\n");
	const types = new Map<string, string>();
	const samples = new Set<string>();
	for (const line of lines) {
		if (line.startsWith("# HELP ")) continue;
		if (line.startsWith("# TYPE ")) {
			const [, , name, type] = line.split(" ");
			types.set(name, type);
			continue;
		}
		expect(line).toMatch(
			/^[a-zA-Z_:][a-zA-Z0-9_:]*(\{[^}]*\})? -?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/,
		);
		const name = line.split(/[ {]/)[0];
		expect(types.has(name)).toBe(true);
		samples.add(name);
		if (name !== "devicesdk_build_info") {
			// No high-cardinality / PII labels: only the constant build version.
			expect(line.includes("{")).toBe(false);
		}
	}
	expect(samples.size).toBeGreaterThan(10);
	for (const name of samples) {
		expect(["gauge", "counter"]).toContain(types.get(name));
	}
}

describe("Prometheus /metrics", () => {
	test("is disabled by default and answers 404", async () => {
		const srv = await TestServer.start();
		try {
			const res = await srv.get("/metrics");
			expect(res.status).toBe(404);
			const withToken = await srv.get("/metrics", { token: METRICS_TOKEN });
			expect(withToken.status).toBe(404);
			expect(withToken.text).not.toContain("devicesdk_build_info");
		} finally {
			await srv.stop();
		}
	});

	test("a blank METRICS_TOKEN uses a valid token file; an empty file disables it", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dsdk-metrics-e2e-"));
		try {
			const emptyFile = join(dir, "empty");
			writeFileSync(emptyFile, "  \n");
			const disabled = await TestServer.start({
				METRICS_TOKEN_FILE: emptyFile,
			});
			try {
				expect((await disabled.get("/metrics")).status).toBe(404);
			} finally {
				await disabled.stop();
			}

			const tokenFile = join(dir, "token");
			writeFileSync(tokenFile, "file-metrics-token\n");
			const enabled = await TestServer.start({
				METRICS_TOKEN: "   ",
				METRICS_TOKEN_FILE: tokenFile,
			});
			try {
				expect((await enabled.get("/metrics")).status).toBe(401);
				const res = await enabled.get("/metrics", {
					token: "file-metrics-token",
				});
				expect(res.status).toBe(200);
				expect(res.text).toContain("devicesdk_build_info");
			} finally {
				await enabled.stop();
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("Prometheus /metrics enabled", () => {
	let srv: TestServer;
	let owner: TestUser;
	let projectSlug: string;
	let deviceUuid: string;
	let deviceSlug: string;
	let projectUuid: string;

	beforeAll(async () => {
		resetBackupFailureCount();
		srv = await TestServer.start({ METRICS_TOKEN });
		const scaffold = await srv.scaffold({
			projectSlug: "metrics-prom",
			deviceSlug: "pdev",
		});
		owner = scaffold.auth;
		projectSlug = scaffold.projectSlug;
		deviceSlug = scaffold.deviceSlug;
		const row = srv.db
			.query(
				`SELECT d.id AS id, d.project_id AS pid FROM devices d
				 JOIN projects p ON p.id = d.project_id
				 WHERE p.project_slug = ?1 AND d.device_slug = ?2`,
			)
			.get(projectSlug, deviceSlug) as { id: string; pid: string };
		deviceUuid = row.id;
		projectUuid = row.pid;

		srv.db
			.query(
				"UPDATE devices SET connected = 1, last_error_at = ?1, last_error_kind = 'onMessage', last_error_message = 'boom' WHERE id = ?2",
			)
			.run(1000, deviceUuid);
		srv.db
			.query(
				`INSERT INTO device_usage
				 (device_id, project_id, bucket_ts, messages_in, messages_out, bytes_in, bytes_out, cron_fires, connected_seconds)
				 VALUES (?1, ?2, 300000, 5, 7, 100, 200, 2, 30),
				        (?1, ?2, 600000, 3, 4, 50, 60, 1, 20)`,
			)
			.run(deviceUuid, projectUuid);
		for (const [id, level] of [
			["l1", "error"],
			["l2", "error"],
			["l3", "info"],
		]) {
			srv.db
				.query(
					"INSERT INTO device_logs (id, device_id, level, message, created_at) VALUES (?1, ?2, ?3, 'm', 1000)",
				)
				.run(id, deviceUuid, level);
		}
		const otaRows = [
			["committed", "c1"],
			["failed", "f1"],
			["rolled_back", "r1"],
			["offered", "o1"],
		];
		for (const [status, nonce] of otaRows) {
			srv.db
				.query(
					`INSERT INTO ota_attempts
					 (device_id, target, build, nonce, manifest, signature, status, bytes_served, requests, created_at, updated_at)
					 VALUES (?1, 'esp32', 2, ?2, '{}', 'sig', ?3, 0, 1, 1000, 1000)`,
				)
				.run(deviceUuid, nonce, status);
		}
	});

	afterAll(() => srv.stop());

	test("requires the dedicated bearer token", async () => {
		const noToken = await srv.get("/metrics");
		expect(noToken.status).toBe(401);
		expect(noToken.headers.get("www-authenticate")).toBe(
			'Bearer realm="metrics"',
		);

		const wrong = await srv.get("/metrics", { token: "wrong-token" });
		expect(wrong.status).toBe(401);
		expect(wrong.text).not.toContain("devicesdk_build_info");

		const wrongScheme = await srv.get("/metrics", {
			headers: { Authorization: `Basic ${METRICS_TOKEN}` },
		});
		expect(wrongScheme.status).toBe(401);

		// A normal user session/API token is not accepted either.
		const userToken = await srv.get("/metrics", { token: owner.token });
		expect(userToken.status).toBe(401);

		// HEAD without a token is 401 with no data/body.
		const head = await srv.request("HEAD", "/metrics");
		expect(head.status).toBe(401);
		expect(head.text).toBe("");
		expect(head.headers.get("www-authenticate")).toBe('Bearer realm="metrics"');

		// Trailing slash is not the metrics endpoint and exposes no metrics.
		const slash = await srv.get("/metrics/", { token: METRICS_TOKEN });
		expect(slash.text).not.toContain("devicesdk_build_info");
		expect(slash.headers.get("content-type") ?? "").not.toContain(
			"version=0.0.4",
		);
	});

	test("serves valid Prometheus 0.0.4 text with aggregate and operational metrics", async () => {
		const res = await srv.get("/metrics", { token: METRICS_TOKEN });
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe(
			"text/plain; version=0.0.4; charset=utf-8",
		);
		const body = res.text;
		assertValidTextExposition(body);

		expect(metricValue(body, "devicesdk_build_info")).toBe(1);
		expect(body).toContain(`version="${pkg.version}"`);
		expect(metricValue(body, "devicesdk_devices_total")).toBe(1);
		expect(metricValue(body, "devicesdk_devices_connected")).toBe(1);
		expect(metricValue(body, "devicesdk_devices_with_error")).toBe(1);
		expect(metricValue(body, "devicesdk_messages_in")).toBe(8);
		expect(metricValue(body, "devicesdk_messages_out")).toBe(11);
		expect(metricValue(body, "devicesdk_bytes_in")).toBe(150);
		expect(metricValue(body, "devicesdk_bytes_out")).toBe(260);
		expect(metricValue(body, "devicesdk_cron_fires")).toBe(3);
		expect(metricValue(body, "devicesdk_connected_seconds")).toBe(50);
		expect(metricValue(body, "devicesdk_error_logs")).toBe(2);
		expect(metricValue(body, "devicesdk_ota_requests_total")).toBe(4);
		expect(metricValue(body, "devicesdk_ota_successes_total")).toBe(1);
		expect(metricValue(body, "devicesdk_ota_failures_total")).toBe(2);
		expect(metricValue(body, "devicesdk_ota_active")).toBe(1);

		// No high-cardinality/PII values (UUIDs, slugs, email) in the exposition.
		expect(body).not.toContain(deviceUuid);
		expect(body).not.toContain(projectUuid);
		expect(body).not.toContain(owner.user.id);
		expect(body).not.toContain(owner.user.email);
		expect(body).not.toContain(projectSlug);
		expect(body).not.toContain(deviceSlug);
	});

	test("caches the rendered body for 10s only after authentication", async () => {
		resetPrometheusMetricsCache(srv.db);
		const first = await srv.get("/metrics", { token: METRICS_TOKEN });
		expect(metricValue(first.text, "devicesdk_devices_total")).toBe(1);

		// A new device is not visible until the 10s cache entry is invalidated.
		await srv.post(`/v1/projects/${projectSlug}/devices`, {
			token: owner.token,
			body: { device_id: "pdev2", name: "Second" },
		});
		const cached = await srv.get("/metrics", { token: METRICS_TOKEN });
		expect(metricValue(cached.text, "devicesdk_devices_total")).toBe(1);

		// A wrong token still gets 401 and never sees the cached metrics.
		const wrong = await srv.get("/metrics", { token: "wrong-token" });
		expect(wrong.status).toBe(401);
		expect(wrong.text).not.toContain("devicesdk_build_info");

		resetPrometheusMetricsCache(srv.db);
		const fresh = await srv.get("/metrics", { token: METRICS_TOKEN });
		expect(metricValue(fresh.text, "devicesdk_devices_total")).toBe(2);

		// After the TTL elapses (simulated with an injected clock) the body is
		// rendered again and sees another newly created device.
		await srv.post(`/v1/projects/${projectSlug}/devices`, {
			token: owner.token,
			body: { device_id: "pdev3", name: "Third" },
		});
		const expiredBody = await getPrometheusMetricsBody(
			{ db: srv.db, config: srv.services.config, version: pkg.version },
			Date.now() + PROMETHEUS_CACHE_TTL_MS + 1,
		);
		expect(metricValue(expiredBody, "devicesdk_devices_total")).toBe(3);
	});

	test("tracks backup last success and failures", async () => {
		resetPrometheusMetricsCache(srv.db);
		const before = await srv.get("/metrics", { token: METRICS_TOKEN });
		expect(
			metricValue(
				before.text,
				"devicesdk_backups_last_success_timestamp_seconds",
			),
		).toBe(0);

		const created = await srv.post("/v1/admin/backup", {
			token: owner.token,
			body: {},
		});
		expect(created.status).toBe(201);
		const backup = (
			created.body as {
				result: { backup: { created_at_ms: number } };
			}
		).result.backup;

		resetPrometheusMetricsCache(srv.db);
		const afterSuccess = await srv.get("/metrics", { token: METRICS_TOKEN });
		expect(
			metricValue(
				afterSuccess.text,
				"devicesdk_backups_last_success_timestamp_seconds",
			),
		).toBe(Math.floor(backup.created_at_ms / 1000));
		expect(
			metricValue(afterSuccess.text, "devicesdk_backup_failures_total"),
		).toBe(0);

		// Make passphrase mandatory (an OTA signing key exists) and call without
		// one: the failed backup increments the failure counter.
		writeFileSync(join(srv.services.config.dataDir, ".ota-signing-key"), "x");
		const failed = await srv.post("/v1/admin/backup", {
			token: owner.token,
			body: {},
		});
		expect(failed.status).toBe(400);

		resetPrometheusMetricsCache(srv.db);
		const afterFailure = await srv.get("/metrics", { token: METRICS_TOKEN });
		expect(
			metricValue(afterFailure.text, "devicesdk_backup_failures_total"),
		).toBe(1);
	});
});
