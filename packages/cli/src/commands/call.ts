import {
	callDeviceMethod,
	createWebhook,
	DeviceSDKApiError,
	deleteWebhook,
	getApiUrl,
	listWebhooks,
} from "../api.js";
import { requireAuth } from "../credentials.js";
import { EXIT } from "../exitCodes.js";
import { emitJsonError, emitJsonSuccess, isJsonMode } from "../output.js";
import { loadConfig } from "../utils.js";

export interface ActionOptions {
	project?: string;
	config?: string;
	json?: boolean;
}

const DOCS = "https://docs.devicesdk.com/guides/actions/";

/** `21.5`, `true`, `{"a":1}` are JSON; anything else is passed as a string. */
export function parseArgument(raw: string): unknown {
	try {
		return JSON.parse(raw);
	} catch {
		return raw;
	}
}

/** Resolves auth + project, runs `work` and maps API errors to an exit code. */
export async function runForProject<T>(
	options: ActionOptions,
	work: (token: string, projectId: string) => Promise<T>,
	print: (result: T, projectId: string) => void,
): Promise<void> {
	const json = isJsonMode(options);
	try {
		const token = await requireAuth();
		const projectId =
			options.project ?? (await loadConfig(options.config)).projectId;
		const result = await work(token, projectId);
		if (json) emitJsonSuccess(result);
		else print(result, projectId);
	} catch (error) {
		if (!(error instanceof DeviceSDKApiError)) throw error;
		const docs = error.docs ?? DOCS;
		if (json) {
			emitJsonError(error.message, {
				code: error.code ?? "request_failed",
				hint: error.hint,
				docs,
			});
		} else {
			console.error(`✗ ${error.message}`);
			if (error.hint) console.error(`  ${error.hint}`);
			console.error(`  More: ${docs}`);
		}
		process.exit(
			error.statusCode === 401 ? EXIT.NOT_AUTHENTICATED : EXIT.DEPLOY_ERROR,
		);
	}
}

export function callCommand(
	deviceId: string,
	method: string,
	args: string[],
	options: ActionOptions,
): Promise<void> {
	return runForProject(
		options,
		async (token, projectId) => ({
			projectId,
			deviceId,
			method,
			value: await callDeviceMethod(
				token,
				projectId,
				deviceId,
				method,
				args.map(parseArgument),
			),
		}),
		({ value }) => {
			console.log(
				typeof value === "string" ? value : JSON.stringify(value, null, 2),
			);
		},
	);
}

export function webhookCreate(
	deviceId: string,
	method: string,
	options: ActionOptions,
): Promise<void> {
	return runForProject(
		options,
		async (token, projectId) => {
			const { path, ...webhook } = await createWebhook(
				token,
				projectId,
				deviceId,
				method,
			);
			return { ...webhook, url: `${await getApiUrl()}${path}` };
		},
		({ id, url, secret }) => {
			console.log(`✓ Created webhook ${id} for ${deviceId}.${method}()`);
			console.log(`  URL:    ${url}`);
			console.log(`  Secret: ${secret}`);
			console.log("  Store the secret now; it is not shown again.");
		},
	);
}

export function webhookList(
	deviceId: string,
	options: ActionOptions,
): Promise<void> {
	return runForProject(
		options,
		async (token, projectId) => ({
			projectId,
			deviceId,
			webhooks: await listWebhooks(token, projectId, deviceId),
		}),
		({ webhooks }) => {
			if (webhooks.length === 0) {
				console.log(`No webhooks for ${deviceId}.`);
				return;
			}
			for (const webhook of webhooks) {
				const used = webhook.last_used_at
					? `last used ${new Date(webhook.last_used_at).toISOString()}`
					: "never used";
				console.log(`${webhook.id}  ${webhook.method}()  ${used}`);
			}
		},
	);
}

export function webhookDelete(
	deviceId: string,
	webhookId: string,
	options: ActionOptions,
): Promise<void> {
	return runForProject(
		options,
		async (token, projectId) => {
			await deleteWebhook(token, projectId, deviceId, webhookId);
			return { projectId, deviceId, id: webhookId, deleted: true };
		},
		() => console.log(`✓ Deleted webhook ${webhookId}`),
	);
}
