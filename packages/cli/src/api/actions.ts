import { request } from "./shared.js";

/** Slightly above the server's 30 s limit so its own error arrives first. */
const CALL_TIMEOUT_MS = 35_000;

export interface Webhook {
	id: string;
	method: string;
	path: string;
	created_at: number;
	last_used_at: number | null;
}

const devicePath = (projectId: string, deviceId: string) =>
	`/v1/projects/${encodeURIComponent(projectId)}/devices/${encodeURIComponent(deviceId)}`;

/** Runs a public method of the deployed script and returns its value. */
export async function callDeviceMethod(
	token: string,
	projectId: string,
	deviceId: string,
	method: string,
	args: unknown[],
): Promise<unknown> {
	const result = await request<{ value: unknown }>(
		`${devicePath(projectId, deviceId)}/call/${encodeURIComponent(method)}`,
		{
			method: "POST",
			body: JSON.stringify({ args }),
			timeoutMs: CALL_TIMEOUT_MS,
		},
		token,
	);
	return result.value;
}

export async function createWebhook(
	token: string,
	projectId: string,
	deviceId: string,
	method: string,
): Promise<Webhook & { secret: string }> {
	return request(
		`${devicePath(projectId, deviceId)}/webhooks`,
		{ method: "POST", body: JSON.stringify({ method }) },
		token,
	);
}

export async function listWebhooks(
	token: string,
	projectId: string,
	deviceId: string,
): Promise<Webhook[]> {
	const result = await request<{ webhooks: Webhook[] }>(
		`${devicePath(projectId, deviceId)}/webhooks`,
		{},
		token,
	);
	return result.webhooks;
}

export async function deleteWebhook(
	token: string,
	projectId: string,
	deviceId: string,
	webhookId: string,
): Promise<void> {
	await request(
		`${devicePath(projectId, deviceId)}/webhooks/${encodeURIComponent(webhookId)}`,
		{ method: "DELETE" },
		token,
	);
}

/** The network an ESP32 opens when it cannot join its Wi-Fi. */
export async function getWifiSetup(
	token: string,
	projectId: string,
	deviceId: string,
): Promise<{ network: string; password: string }> {
	return request(`${devicePath(projectId, deviceId)}/wifi-setup`, {}, token);
}
