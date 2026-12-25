import { SIGNATURE_HEADER, signWebhook } from "../foundation/webhookSignature";
import type { AlertsConfig } from "./config";

export type AlertEvent =
	| "device.offline"
	| "device.online"
	| "device.script_error"
	| "device.script_rolled_back"
	| "device.value_alert"
	| "device.value_normal"
	| "server.backup_failed"
	| "test";

export interface AlertPayload {
	event: AlertEvent;
	/** Human-readable one-liner, the same text ntfy shows. */
	message: string;
	/** ISO 8601 time of the event. */
	at: string;
	project: { slug: string; name: string | null } | null;
	device: { slug: string; name: string | null } | null;
	/** Event-specific data (offline_since, error kind/message, ...). */
	details: Record<string, unknown>;
}

export interface DeliveryResult {
	target: "webhook" | "ntfy";
	ok: boolean;
	/** HTTP status, or null when no response arrived. */
	status: number | null;
	error: string | null;
}

const REQUEST_TIMEOUT_MS = 10_000;

const NTFY_STYLE: Record<
	AlertEvent,
	{ title: string; priority: number; tags: string[] }
> = {
	"device.offline": { title: "Device offline", priority: 4, tags: ["warning"] },
	"device.online": {
		title: "Device back online",
		priority: 3,
		tags: ["white_check_mark"],
	},
	"device.script_error": {
		title: "Device script error",
		priority: 4,
		tags: ["rotating_light"],
	},
	"device.script_rolled_back": {
		title: "Script went back to the previous version",
		priority: 4,
		tags: ["leftwards_arrow_with_hook"],
	},
	"device.value_alert": {
		title: "Device value alert",
		priority: 4,
		tags: ["warning"],
	},
	"device.value_normal": {
		title: "Device value back to normal",
		priority: 3,
		tags: ["white_check_mark"],
	},
	"server.backup_failed": {
		title: "Backup failed",
		priority: 4,
		tags: ["floppy_disk"],
	},
	test: { title: "DeviceSDK test alert", priority: 3, tags: ["bell"] },
};

async function post(
	target: DeliveryResult["target"],
	url: string,
	body: string,
	headers: Record<string, string>,
): Promise<DeliveryResult> {
	try {
		const response = await fetch(url, {
			method: "POST",
			body,
			headers: { "Content-Type": "application/json", ...headers },
			// A redirect would forward the signature/bearer to another origin.
			redirect: "manual",
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
		await response.body?.cancel();
		return {
			target,
			ok: response.ok,
			status: response.status,
			error: response.ok ? null : `HTTP ${response.status}`,
		};
	} catch (error) {
		// Only the error class/code: messages may embed the (secret) URL.
		const code = (error as { code?: unknown } | null)?.code;
		const name = error instanceof Error ? error.name : "Error";
		return {
			target,
			ok: false,
			status: null,
			error: typeof code === "string" ? code : name,
		};
	}
}

function sendWebhook(
	config: AlertsConfig,
	url: string,
	payload: AlertPayload,
): Promise<DeliveryResult> {
	const body = JSON.stringify(payload);
	const headers: Record<string, string> = {};
	if (config.webhookSecret) {
		headers[SIGNATURE_HEADER] = signWebhook(
			config.webhookSecret,
			body,
			Date.now(),
		);
	}
	return post("webhook", url, body, headers);
}

/** Uses ntfy's JSON publishing: HTTP headers could not carry unicode names. */
function sendNtfy(
	config: AlertsConfig,
	topicUrl: string,
	payload: AlertPayload,
): Promise<DeliveryResult> {
	const url = new URL(topicUrl);
	const segments = url.pathname.split("/").filter(Boolean);
	const topic = decodeURIComponent(segments.pop() ?? "");
	url.pathname = `/${segments.join("/")}`;
	const style = NTFY_STYLE[payload.event];
	return post(
		"ntfy",
		url.href,
		JSON.stringify({
			topic,
			title: style.title,
			message: payload.message,
			priority: style.priority,
			tags: style.tags,
		}),
		config.ntfyToken ? { Authorization: `Bearer ${config.ntfyToken}` } : {},
	);
}

/** One attempt per configured target. Never throws. */
export function deliverOnce(
	config: AlertsConfig,
	payload: AlertPayload,
	only?: DeliveryResult["target"],
): Promise<DeliveryResult[]> {
	const jobs: Promise<DeliveryResult>[] = [];
	if (config.webhookUrl && only !== "ntfy") {
		jobs.push(sendWebhook(config, config.webhookUrl, payload));
	}
	if (config.ntfyUrl && only !== "webhook") {
		jobs.push(sendNtfy(config, config.ntfyUrl, payload));
	}
	return Promise.all(jobs);
}

/** Worth retrying: no response, timeout, throttling or a server error. */
export function isRetryable(result: DeliveryResult): boolean {
	if (result.ok) return false;
	return (
		result.status === null ||
		result.status === 408 ||
		result.status === 429 ||
		result.status >= 500
	);
}
