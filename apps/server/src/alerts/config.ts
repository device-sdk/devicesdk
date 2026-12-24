/** Opt-in outbound alerts (ALERT_* env vars). No target configured = disabled. */
export interface AlertsConfig {
	/** POST target for the generic JSON webhook, or null. */
	webhookUrl: string | null;
	/** HMAC-SHA-256 key for the webhook signature header, or null (unsigned). */
	webhookSecret: string | null;
	/** Full ntfy topic URL (e.g. https://ntfy.sh/my-topic), or null. */
	ntfyUrl: string | null;
	/** Optional ntfy access token, sent as a bearer token. */
	ntfyToken: string | null;
	/** How long a device must stay offline before it alerts. */
	offlineDelayMs: number;
	/** Minimum time between two script-error alerts of the same device. */
	errorCooldownMs: number;
}

const DEFAULT_OFFLINE_DELAY_SECONDS = 120;
const DEFAULT_ERROR_COOLDOWN_SECONDS = 3600;
/** Keeps every delay far below the 32-bit setTimeout ceiling. */
const MAX_DELAY_SECONDS = 7 * 24 * 60 * 60;

function parseUrl(raw: string | undefined, name: string): string | null {
	const value = raw?.trim();
	if (!value) return null;
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		// The value is not echoed: webhook URLs often embed a secret.
		throw new Error(`Invalid ${name}: expected an absolute http(s) URL`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error(`Invalid ${name}: expected an absolute http(s) URL`);
	}
	if (url.username || url.password) {
		throw new Error(`Invalid ${name}: credentials in the URL are unsupported`);
	}
	return url.href;
}

function parseSeconds(
	raw: string | undefined,
	fallback: number,
	name: string,
): number {
	if (raw === undefined || raw.trim() === "") return fallback * 1000;
	const value = Number(raw);
	if (!Number.isInteger(value) || value < 0 || value > MAX_DELAY_SECONDS) {
		throw new Error(
			`Invalid ${name} "${raw}": expected an integer between 0 and ${MAX_DELAY_SECONDS} seconds`,
		);
	}
	return value * 1000;
}

export function parseAlertsConfig(
	env: Record<string, string | undefined>,
): AlertsConfig {
	const ntfyUrl = parseUrl(env.ALERT_NTFY_URL, "ALERT_NTFY_URL");
	if (ntfyUrl && new URL(ntfyUrl).pathname.split("/").every((s) => !s)) {
		throw new Error(
			"Invalid ALERT_NTFY_URL: include the topic, e.g. https://ntfy.sh/my-topic",
		);
	}
	return {
		webhookUrl: parseUrl(env.ALERT_WEBHOOK_URL, "ALERT_WEBHOOK_URL"),
		webhookSecret: env.ALERT_WEBHOOK_SECRET?.trim() || null,
		ntfyUrl,
		ntfyToken: env.ALERT_NTFY_TOKEN?.trim() || null,
		offlineDelayMs: parseSeconds(
			env.ALERT_OFFLINE_DELAY_SECONDS,
			DEFAULT_OFFLINE_DELAY_SECONDS,
			"ALERT_OFFLINE_DELAY_SECONDS",
		),
		errorCooldownMs: parseSeconds(
			env.ALERT_ERROR_COOLDOWN_SECONDS,
			DEFAULT_ERROR_COOLDOWN_SECONDS,
			"ALERT_ERROR_COOLDOWN_SECONDS",
		),
	};
}

export function alertsEnabled(config: AlertsConfig): boolean {
	return config.webhookUrl !== null || config.ntfyUrl !== null;
}
