import pkg from "../../../package.json" with { type: "json" };
import {
	isMetricsAuthorized,
	renderPrometheusMetrics,
} from "../../foundation/prometheus";
import type { AppContext } from "../../types";

/**
 * GET /metrics - Prometheus text exposition 0.0.4 (plans/022 I12).
 *
 * Disabled (404) unless METRICS_TOKEN / METRICS_TOKEN_FILE is configured.
 * When enabled it requires the dedicated bearer token; missing/wrong tokens
 * get 401. It is outside /v1 and never uses user sessions or API tokens.
 */
export async function handlePrometheusMetrics(c: AppContext) {
	const token = c.env.config.metricsToken;
	if (!token) {
		return c.json({ success: false, error: "Not found" }, 404);
	}
	if (!isMetricsAuthorized(c.req.header("Authorization"), token)) {
		c.header("WWW-Authenticate", 'Bearer realm="metrics"');
		return c.json({ success: false, error: "Unauthorized" }, 401);
	}
	const body = await renderPrometheusMetrics({
		db: c.env.qb.db,
		config: c.env.config,
		version: pkg.version,
	});
	return c.body(body, 200, {
		"Content-Type": "text/plain; version=0.0.4; charset=utf-8",
		"Cache-Control": "no-store",
	});
}
