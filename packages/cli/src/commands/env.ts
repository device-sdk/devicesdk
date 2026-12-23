import { ENV_VAR_KEY_REGEX } from "@devicesdk/core";
import {
	DeviceSDKApiError,
	deleteEnvVar,
	listEnvVars,
	setEnvVars,
} from "../api.js";
import { requireAuth } from "../credentials.js";
import { EXIT } from "../exitCodes.js";
import { emitJsonError, emitJsonSuccess, isJsonMode } from "../output.js";
import { loadConfig } from "../utils.js";

interface EnvOptions {
	project?: string;
	config?: string;
	json?: boolean;
	/** `--secret` marks all vars secret, `--no-secret` clears it, unset preserves. */
	secret?: boolean;
	/** Set by the CLI router when both --secret and --no-secret were passed. */
	secretConflict?: boolean;
}

async function resolveProjectId(options: EnvOptions): Promise<string> {
	if (options.project) {
		return options.project;
	}
	const config = await loadConfig(options.config);
	return config.projectId;
}

export async function envSet(
	pairs: string[],
	options: EnvOptions,
): Promise<void> {
	const json = isJsonMode(options);
	const docs = "https://docs.devicesdk.com/concepts/env-vars/";
	try {
		if (options.secretConflict) {
			const msg = "Cannot use --secret and --no-secret together.";
			const hint =
				"Pass either --secret or --no-secret (or neither to keep the existing state).";
			if (json)
				emitJsonError(msg, {
					code: "conflicting_secret_flags",
					hint,
					docs,
				});
			else {
				console.error(`✗ ${msg}`);
				console.error(`  ${hint}`);
			}
			process.exit(EXIT.GENERIC);
		}

		if (pairs.length === 0) {
			const msg = "Provide at least one KEY=VALUE pair.";
			if (json)
				emitJsonError(msg, {
					code: "missing_pairs",
					hint: "Pass at least one KEY=VALUE, e.g. devicesdk env set API_KEY=abc123.",
					docs,
				});
			else console.error(`✗ ${msg}`);
			process.exit(EXIT.GENERIC);
		}

		const vars: Record<string, string> = {};
		for (const [index, pair] of pairs.entries()) {
			const eqIdx = pair.indexOf("=");
			if (eqIdx === -1) {
				// Never echo the argument: it may be a mistyped secret value.
				const msg = `Invalid format for pair ${index + 1}. Expected KEY=VALUE.`;
				if (json)
					emitJsonError(msg, {
						code: "invalid_pair_format",
						hint: "Use KEY=VALUE (no spaces around =).",
						docs,
					});
				else console.error(`✗ ${msg}`);
				process.exit(EXIT.GENERIC);
			}
			const key = pair.slice(0, eqIdx);
			const value = pair.slice(eqIdx + 1);

			if (!ENV_VAR_KEY_REGEX.test(key)) {
				const msg = `Invalid key "${key}". Keys must be uppercase letters, digits, and underscores, starting with a letter (max 64 chars).`;
				if (json)
					emitJsonError(msg, {
						code: "invalid_env_key",
						hint: "Examples: API_KEY, DISCORD_WEBHOOK, DEBUG.",
						docs,
					});
				else console.error(`✗ ${msg}`);
				process.exit(EXIT.GENERIC);
			}

			vars[key] = value;
		}

		const token = await requireAuth();
		const projectId = await resolveProjectId(options);

		const result = await setEnvVars(token, projectId, vars, {
			secret: typeof options.secret === "boolean" ? options.secret : undefined,
		});
		const count = result.count;
		const keys = result.keys ?? Object.keys(vars);
		const secretKeys = Array.isArray(result.secret_keys)
			? result.secret_keys
			: null;
		if (json) {
			emitJsonSuccess({
				projectId,
				count,
				keys,
				secretKeys,
			});
			return;
		}
		const secretNote =
			secretKeys === null
				? " (secret state unknown: server did not report secret keys)"
				: secretKeys.length > 0
					? ` (${secretKeys.length} secret: ${secretKeys.join(", ")})`
					: "";
		console.log(
			`✓ Set ${count} env var${count !== 1 ? "s" : ""} for project "${projectId}"${secretNote}.`,
		);
	} catch (error) {
		if (error instanceof DeviceSDKApiError) {
			if (json)
				emitJsonError(error.message, {
					code: error.code,
					hint: error.hint,
					docs,
				});
			else {
				console.error(`✗ ${error.message}`);
				if (error.hint) console.error(`  ${error.hint}`);
			}
			process.exit(EXIT.GENERIC);
		}
		throw error;
	}
}

export async function envList(options: EnvOptions): Promise<void> {
	const json = isJsonMode(options);
	try {
		const token = await requireAuth();
		const projectId = await resolveProjectId(options);

		const vars = await listEnvVars(token, projectId);

		if (json) {
			emitJsonSuccess({
				projectId,
				vars: vars.map((v) => ({
					key: v.key,
					updatedAt: v.updated_at,
					secret: Boolean(v.secret),
				})),
			});
			return;
		}

		if (vars.length === 0) {
			console.log(`No env vars set for project "${projectId}".`);
			return;
		}

		const maxKeyLen = Math.max(3, ...vars.map((v) => v.key.length));
		const header = `${"KEY".padEnd(maxKeyLen)}  SECRET  UPDATED AT`;
		const divider = "-".repeat(header.length);

		console.log(`Project: ${projectId}\n`);
		console.log(header);
		console.log(divider);

		for (const v of vars) {
			const date = new Date(v.updated_at)
				.toISOString()
				.replace("T", " ")
				.slice(0, 19);
			const secret = v.secret ? "yes" : "no";
			console.log(`${v.key.padEnd(maxKeyLen)}  ${secret.padEnd(6)}  ${date}`);
		}
	} catch (error) {
		if (error instanceof DeviceSDKApiError) {
			if (json)
				emitJsonError(error.message, {
					code: error.code,
					hint: error.hint,
					docs: "https://docs.devicesdk.com/concepts/env-vars/",
				});
			else {
				console.error(`✗ ${error.message}`);
				if (error.hint) console.error(`  ${error.hint}`);
			}
			process.exit(EXIT.GENERIC);
		}
		throw error;
	}
}

export async function envUnset(
	key: string,
	options: EnvOptions,
): Promise<void> {
	const json = isJsonMode(options);
	const docs = "https://docs.devicesdk.com/concepts/env-vars/";
	try {
		const token = await requireAuth();
		const projectId = await resolveProjectId(options);

		await deleteEnvVar(token, projectId, key);
		if (json) {
			emitJsonSuccess({ projectId, key, deleted: true });
			return;
		}
		console.log(`✓ Unset "${key}" for project "${projectId}".`);
	} catch (error) {
		if (error instanceof DeviceSDKApiError) {
			if (error.statusCode === 404) {
				const msg = `Env var "${key}" not found.`;
				if (json)
					emitJsonError(msg, {
						code: "env_var_not_found",
						hint: "Run `devicesdk env list` to see the keys that exist.",
						docs,
					});
				else {
					console.error(`✗ ${msg}`);
					console.error(
						"  Run `devicesdk env list` to see the keys that exist.",
					);
				}
				process.exit(EXIT.GENERIC);
			}
			if (json)
				emitJsonError(error.message, {
					code: error.code,
					hint: error.hint,
					docs,
				});
			else {
				console.error(`✗ ${error.message}`);
				if (error.hint) console.error(`  ${error.hint}`);
			}
			process.exit(EXIT.GENERIC);
		}
		throw error;
	}
}
