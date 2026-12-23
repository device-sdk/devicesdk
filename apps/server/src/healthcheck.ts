/**
 * Container liveness probe for `GET /health`.
 *
 * The server decides between TLS and plaintext from `ENV`, `TLS_ENABLED` and
 * `DEVICESDK_ALLOW_PLAINTEXT` (see `config.ts`). Production defaults to TLS
 * with either the generated CA under `DATA_DIR/tls` or an operator-provided
 * certificate whose SANs may not include `localhost`/`127.0.0.1`. Rather than
 * duplicating that mode logic (which could drift), the probe tries HTTPS and
 * then plaintext HTTP, always against loopback inside the container.
 *
 * Certificate verification is intentionally disabled for the HTTPS attempt on
 * this loopback-only liveness probe: it asks whether this container's own
 * `/health` answers, not whether an untrusted network peer is authentic. The
 * `NODE_TLS_REJECT_UNAUTHORIZED` environment variable is deliberately NOT
 * used because it would disable verification process-wide for anything else
 * running in the same process.
 *
 * Proxy environment variables are cleared before the first request: Bun's
 * fetch honors HTTP_PROXY/HTTPS_PROXY even for loopback, which would make the
 * probe fail whenever an external proxy is set and unavailable.
 *
 * The total budget (Docker timeout is 3 s) is shared across attempts: each
 * attempt may use all remaining time. A slow TLS `/health` response is not cut
 * off early, and a timeout is reported as a timeout instead of being replaced
 * by a fallback error. Immediate transport/TLS failures on HTTPS still fall
 * through to plaintext HTTP.
 */

export type HealthcheckScheme = "https" | "http";

export interface HealthcheckOptions {
	/** Server port on loopback; defaults to `PORT` or 8080. */
	port?: number;
	/** Overall deadline for all attempts; defaults to 2000 ms. */
	timeoutMs?: number;
}

export interface HealthcheckResult {
	ok: boolean;
	scheme?: HealthcheckScheme;
	status?: number;
	error?: string;
}

const LOOPBACK_HOST = "127.0.0.1";
const HEALTH_PATH = "/health";
export const DEFAULT_HEALTHCHECK_TIMEOUT_MS = 2000;
const SCHEMES: readonly HealthcheckScheme[] = ["https", "http"];
const PROXY_ENV_KEYS = [
	"HTTP_PROXY",
	"HTTPS_PROXY",
	"ALL_PROXY",
	"NO_PROXY",
	"http_proxy",
	"https_proxy",
	"all_proxy",
	"no_proxy",
] as const;

/**
 * Remove proxy variables from this process. Bun snapshots proxy settings in
 * its native environment, so deleting a JS property alone does not change
 * fetch behavior; assigning an empty value clears the native setting, then
 * deleting removes the key from process.env.
 */
export function clearProxyEnv(): void {
	for (const key of PROXY_ENV_KEYS) {
		if (process.env[key] === undefined) continue;
		process.env[key] = "";
		delete process.env[key];
	}
}

function parsePort(raw: string | undefined): number | null {
	const value = raw?.trim() || "8080";
	const port = Number(value);
	if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
	return port;
}

export async function checkHealth(
	options: HealthcheckOptions = {},
): Promise<HealthcheckResult> {
	const port = options.port ?? parsePort(process.env.PORT);
	if (port === null || !Number.isInteger(port) || port < 1 || port > 65535) {
		return { ok: false, error: "invalid PORT" };
	}
	const timeoutMs = options.timeoutMs ?? DEFAULT_HEALTHCHECK_TIMEOUT_MS;
	if (!Number.isFinite(timeoutMs) || timeoutMs < 1) {
		return { ok: false, error: "invalid timeout" };
	}

	const deadline = performance.now() + timeoutMs;
	let lastError = "no scheme attempted";

	for (let index = 0; index < SCHEMES.length; index++) {
		const scheme = SCHEMES[index];
		const remaining = deadline - performance.now();
		if (remaining <= 0) break;
		const attemptTimeoutMs = Math.max(1, Math.ceil(remaining));
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), attemptTimeoutMs);
		try {
			const init: BunFetchRequestInit = {
				method: "GET",
				redirect: "manual",
				signal: controller.signal,
			};
			if (scheme === "https") {
				// Loopback-only liveness probe; see the file header for why
				// certificate verification is disabled only for this request.
				init.tls = { rejectUnauthorized: false };
			}
			const res = await fetch(
				`${scheme}://${LOOPBACK_HOST}:${port}${HEALTH_PATH}`,
				init,
			);
			const text = await res.text();
			if (!res.ok) {
				return {
					ok: false,
					scheme,
					status: res.status,
					error: `HTTP ${res.status}`,
				};
			}
			let body: unknown;
			try {
				body = JSON.parse(text);
			} catch {
				return {
					ok: false,
					scheme,
					status: res.status,
					error: "invalid JSON response",
				};
			}
			const parsed = body as {
				success?: unknown;
				result?: { status?: unknown };
			};
			if (parsed?.success !== true || parsed?.result?.status !== "ok") {
				return {
					ok: false,
					scheme,
					status: res.status,
					error: "health response not ok",
				};
			}
			return { ok: true, scheme, status: res.status };
		} catch (error) {
			if (controller.signal.aborted) {
				lastError = "timeout";
				break;
			}
			// Transport/TLS failure on HTTPS means the listener is likely
			// plaintext: fall through to HTTP with the remaining budget.
			lastError = error instanceof Error ? error.message : String(error);
		} finally {
			clearTimeout(timer);
		}
	}
	return { ok: false, error: lastError };
}

if (import.meta.main) {
	clearProxyEnv();
	const result = await checkHealth();
	if (!result.ok) {
		console.error(`healthcheck failed: ${result.error ?? "unknown error"}`);
		process.exit(1);
	}
	process.exit(0);
}
