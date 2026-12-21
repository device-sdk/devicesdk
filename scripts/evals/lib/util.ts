export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown): Record<string, unknown> | null {
	return isRecord(value) ? value : null;
}

export function asArray(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor(
	condition: () => Promise<boolean> | boolean,
	options: { timeoutMs?: number; intervalMs?: number; description: string },
): Promise<void> {
	const timeoutMs = options.timeoutMs ?? 5_000;
	const intervalMs = options.intervalMs ?? 40;
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await condition()) return;
		await sleep(intervalMs);
	}
	throw new Error(
		`Timed out after ${timeoutMs}ms waiting for ${options.description}`,
	);
}

export function tailText(text: string, maxChars = 2_000): string {
	if (text.length <= maxChars) return text;
	return text.slice(text.length - maxChars);
}
