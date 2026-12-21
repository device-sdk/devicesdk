import { request } from "./shared.js";

// Env vars endpoints
export interface EnvVarEntry {
	key: string;
	updated_at: number;
	secret: boolean;
}

export interface EnvVarSetResult {
	count: number;
	keys: string[];
	/**
	 * Keys stored as secret. Absent from older servers; when missing the CLI
	 * reports the secret state as unknown instead of assuming none are secret.
	 */
	secret_keys?: string[];
}

export interface SetEnvVarsOptions {
	/**
	 * true marks every var in the call as secret, false clears the flag.
	 * Omit to let the server preserve each key's existing secret state
	 * (new keys default to non-secret).
	 */
	secret?: boolean;
}

export async function listEnvVars(
	token: string,
	projectId: string,
): Promise<EnvVarEntry[]> {
	const result = await request<{ vars: EnvVarEntry[] }>(
		`/v1/projects/${projectId}/env`,
		{},
		token,
	);
	return result.vars;
}

export async function setEnvVars(
	token: string,
	projectId: string,
	vars: Record<string, string>,
	options: SetEnvVarsOptions = {},
): Promise<EnvVarSetResult> {
	const body: { vars: Record<string, string>; secret?: boolean } = { vars };
	if (options.secret !== undefined) {
		body.secret = options.secret;
	}
	return request<EnvVarSetResult>(
		`/v1/projects/${projectId}/env`,
		{
			method: "PUT",
			body: JSON.stringify(body),
		},
		token,
	);
}

export async function deleteEnvVar(
	token: string,
	projectId: string,
	key: string,
): Promise<{ deleted: boolean; key: string }> {
	return request<{ deleted: boolean; key: string }>(
		`/v1/projects/${projectId}/env/${encodeURIComponent(key)}`,
		{
			method: "DELETE",
		},
		token,
	);
}
