/**
 * HTTP proxy environment variables that Bun 1.3.14's node:https client honors
 * (even with a custom lookup/agent). The CIMD fetcher must connect directly,
 * so these variables are rejected at boot and checked again on every request.
 */
const PROXY_ENV_BASE_NAMES = [
	"http_proxy",
	"https_proxy",
	"all_proxy",
] as const;

function generateCaseVariants(base: string): string[] {
	const letterIndices: number[] = [];
	for (let i = 0; i < base.length; i++) {
		if (base[i] !== "_") letterIndices.push(i);
	}
	const total = 1 << letterIndices.length;
	const variants = new Array<string>(total);
	for (let mask = 0; mask < total; mask++) {
		const chars = base.split("");
		for (let bit = 0; bit < letterIndices.length; bit++) {
			if (mask & (1 << bit)) {
				const index = letterIndices[bit];
				chars[index] = chars[index].toUpperCase();
			}
		}
		variants[mask] = chars.join("");
	}
	return variants;
}

// Bun 1.3.14's process.env does not enumerate properties assigned at runtime,
// so probe every capitalization explicitly instead of using Object.entries().
const PROXY_ENV_VARIANTS = PROXY_ENV_BASE_NAMES.flatMap(generateCaseVariants);

export function isProxyEnvVariableName(name: string): boolean {
	const lower = name.toLowerCase();
	return (PROXY_ENV_BASE_NAMES as readonly string[]).includes(lower);
}

/**
 * Returns the name of the first non-empty proxy variable in any capitalization,
 * or null. Never returns or logs the variable's value. NO_PROXY is deliberately
 * not trusted or considered.
 */
export function findNonEmptyProxyEnv(
	env: Record<string, string | undefined>,
): string | null {
	for (const name of PROXY_ENV_VARIANTS) {
		const value = env[name];
		if (typeof value === "string" && value.trim() !== "") return name;
	}
	return null;
}
