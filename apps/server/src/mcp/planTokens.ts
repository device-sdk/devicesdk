import { createHash, randomBytes } from "node:crypto";
import type { D1CompatDatabase } from "../db/d1Compat";
import { hashToken } from "../foundation/tokenHash";

/**
 * MCP dry_run/confirm plan binding (plans/025).
 *
 * A plan token is a random opaque secret returned with a plan (dry_run or a
 * mutating call missing confirm). Only its HMAC-SHA-256 hash is stored, bound
 * to the user, the credential identity (token row or User for sessions), the
 * tool name, a hash of the canonical action arguments and a hash of the state
 * preconditions read when the plan was built. Tokens expire after 5 minutes
 * and are consumed atomically: `UPDATE ... WHERE used_at IS NULL` decides one
 * winner, so replay and two parallel confirms cannot both execute.
 */

export const MCP_PLAN_TTL_MS = 5 * 60 * 1000;

export type PlanConsumeFailure =
	| "missing"
	| "invalid"
	| "expired"
	| "used"
	| "binding_mismatch"
	| "tool_mismatch"
	| "args_mismatch"
	| "state_changed";

export type PlanConsumeResult =
	| { ok: true }
	| { ok: false; reason: PlanConsumeFailure };

export interface PlanScope {
	userId: string;
	/** `token:<row id>` for tokens, `user:<id>` for cookie sessions. */
	credential: string;
}

export interface PlanInput {
	tool: string;
	args: unknown;
	state: unknown;
}

/**
 * Deterministic JSON for hashing: object keys sorted recursively, undefined
 * object properties omitted (like JSON.stringify), arrays keep order.
 *
 * Null-prototype objects plus `Object.defineProperty` keep every own string
 * key, including `__proto__` (a normal assignment would invoke the prototype
 * setter and silently drop it) and `constructor`.
 */
export function canonicalJson(value: unknown): string {
	const normalize = (entry: unknown): unknown => {
		if (entry === null || typeof entry !== "object") return entry;
		if (Array.isArray(entry)) return entry.map(normalize);
		const out: Record<string, unknown> = Object.create(null);
		for (const key of Object.keys(entry as Record<string, unknown>).sort()) {
			const inner = (entry as Record<string, unknown>)[key];
			if (inner === undefined) continue;
			Object.defineProperty(out, key, {
				value: normalize(inner),
				enumerable: true,
				configurable: true,
				writable: true,
			});
		}
		return out;
	};
	return JSON.stringify(normalize(value));
}

export function hashPlanValue(value: unknown): string {
	return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

interface StoredPlanRow {
	user_id: string;
	credential: string;
	tool: string;
	args_hash: string;
	state_hash: string;
	expires_at: number;
	used_at: number | null;
}

export class PlanTokenStore {
	constructor(
		private readonly db: D1CompatDatabase,
		private readonly secret: string,
		private readonly now: () => number = Date.now,
		private readonly ttlMs: number = MCP_PLAN_TTL_MS,
	) {}

	async issue(scope: PlanScope, input: PlanInput): Promise<string> {
		const token = randomBytes(32).toString("base64url");
		const tokenHash = await hashToken(token, this.secret);
		const now = this.now();
		const expiresAt = now + this.ttlMs;
		// Opportunistic cleanup: only rows expired for a long time are removed,
		// so a recently expired token can still be reported as expired.
		const RETENTION_MS = 24 * 60 * 60 * 1000;
		await this.db
			.prepare("DELETE FROM mcp_plan_tokens WHERE expires_at <= ?1")
			.bind(now - RETENTION_MS)
			.run();
		await this.db
			.prepare(
				`INSERT INTO mcp_plan_tokens
					(token_hash, user_id, credential, tool, args_hash, state_hash, created_at, expires_at, used_at)
				 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL)`,
			)
			.bind(
				tokenHash,
				scope.userId,
				scope.credential,
				input.tool,
				hashPlanValue(input.args),
				hashPlanValue(input.state),
				now,
				expiresAt,
			)
			.run();
		return token;
	}

	async consume(
		scope: PlanScope,
		input: PlanInput,
		token: string | undefined,
	): Promise<PlanConsumeResult> {
		if (!token) return { ok: false, reason: "missing" };
		const tokenHash = await hashToken(token, this.secret);
		const argsHash = hashPlanValue(input.args);
		const stateHash = hashPlanValue(input.state);
		const now = this.now();
		// Single atomic claim: only an unexpired, unused row matching every
		// binding can be marked used. A concurrent confirm loses this UPDATE.
		const claimed = await this.db
			.prepare(
				`UPDATE mcp_plan_tokens SET used_at = ?1
				 WHERE token_hash = ?2
				   AND used_at IS NULL
				   AND expires_at > ?1
				   AND user_id = ?3
				   AND credential = ?4
				   AND tool = ?5
				   AND args_hash = ?6
				   AND state_hash = ?7`,
			)
			.bind(
				now,
				tokenHash,
				scope.userId,
				scope.credential,
				input.tool,
				argsHash,
				stateHash,
			)
			.run();
		if (claimed.meta.changes === 1) return { ok: true };

		const row = await this.db
			.prepare(
				`SELECT user_id, credential, tool, args_hash, state_hash, expires_at, used_at
				 FROM mcp_plan_tokens WHERE token_hash = ?1`,
			)
			.bind(tokenHash)
			.first<StoredPlanRow>();
		if (!row) return { ok: false, reason: "invalid" };
		if (row.user_id !== scope.userId || row.credential !== scope.credential) {
			return { ok: false, reason: "binding_mismatch" };
		}
		if (row.used_at !== null) return { ok: false, reason: "used" };
		if (row.expires_at <= now) return { ok: false, reason: "expired" };
		if (row.tool !== input.tool) return { ok: false, reason: "tool_mismatch" };
		if (row.args_hash !== argsHash)
			return { ok: false, reason: "args_mismatch" };
		if (row.state_hash !== stateHash)
			return { ok: false, reason: "state_changed" };
		return { ok: false, reason: "invalid" };
	}
}
