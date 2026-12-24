import { createHmac, timingSafeEqual } from "node:crypto";

export const SIGNATURE_HEADER = "X-DeviceSDK-Signature";
/** GitHub/Gitea style: HMAC of the raw body, without a timestamp. */
export const HUB_SIGNATURE_HEADER = "X-Hub-Signature-256";
/** How far a signed timestamp may drift from the server clock. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

function hmacHex(secret: string, data: string): string {
	return createHmac("sha256", secret).update(data).digest("hex");
}

function sameHex(expected: string, received: string): boolean {
	const a = Buffer.from(expected, "utf8");
	const b = Buffer.from(received, "utf8");
	return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * `t=<unix seconds>,v1=<hex>`: HMAC-SHA-256 over `<t>.<raw body>`. Used for
 * both outgoing alerts and incoming webhooks.
 */
export function signWebhook(
	secret: string,
	body: string,
	nowMs: number,
): string {
	const t = Math.floor(nowMs / 1000);
	return `t=${t},v1=${hmacHex(secret, `${t}.${body}`)}`;
}

/** Accepts the DeviceSDK signature or, when absent, the GitHub-style one. */
export function verifyWebhook(
	secret: string,
	body: string,
	headers: Headers,
	nowMs: number,
): boolean {
	const signature = headers.get(SIGNATURE_HEADER);
	if (signature !== null) {
		const match = /^t=(\d{1,12}),v1=([a-f0-9]{64})$/.exec(signature);
		if (!match) return false;
		const drift = Math.abs(Math.floor(nowMs / 1000) - Number(match[1]));
		if (drift > SIGNATURE_TOLERANCE_SECONDS) return false;
		return sameHex(hmacHex(secret, `${match[1]}.${body}`), match[2]);
	}
	const hub = /^sha256=([a-f0-9]{64})$/.exec(
		headers.get(HUB_SIGNATURE_HEADER) ?? "",
	);
	return hub !== null && sameHex(hmacHex(secret, body), hub[1]);
}
