/**
 * Canonical `console.*` serialization for device logs.
 *
 * The server persists every console call as `JSON.stringify(args)` (falling
 * back to `args.map(String)` for circular/BigInt values). The harness reuses
 * this so `devicesdk test` and `devicesdk_simulate` produce exactly the same
 * log text production does.
 */
export function serializeLogArgs(args: unknown[]): string {
	try {
		return JSON.stringify(args, (_key, value) =>
			// JSON.stringify turns an Error into {}.
			value instanceof Error ? String(value) : value,
		);
	} catch {
		return JSON.stringify(args.map(String));
	}
}
