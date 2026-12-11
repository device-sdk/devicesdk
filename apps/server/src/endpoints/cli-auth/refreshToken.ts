import { z } from "zod";
import { CLI_TOKEN_TTL_SECONDS } from "../../foundation/consts";
import { hashToken } from "../../foundation/tokenHash";
import type { AppContext } from "../../types";
import { generateAccessToken, generateRefreshToken } from "./utils";

const RefreshSchema = z.object({
	refresh_token: z.string().min(1).max(200),
});

type CliToken = {
	id: string;
	user_id: string;
	access_token_hash: string;
	refresh_token_hash: string;
	created_at: number;
	expires_at: number;
	last_used_at: number | null;
	scope: string | null;
};

export async function refreshToken(c: AppContext) {
	const body = RefreshSchema.safeParse(await c.req.json().catch(() => null));
	if (!body.success) {
		return c.json({ success: false, error: "Invalid request body." }, 400);
	}
	const { refresh_token } = body.data;

	const secret = c.env.config.apiTokenSecret;
	const tokenHash = await hashToken(refresh_token, secret);

	const cliToken = await c.env.DB.prepare(
		"SELECT * FROM cli_tokens WHERE refresh_token_hash = ? AND expires_at > ?",
	)
		.bind(tokenHash, Date.now())
		.first<CliToken>();

	if (!cliToken) {
		return c.json({ success: false, error: "invalid_refresh_token" }, 401);
	}

	// A CLI row with no scope predates the scopes migration (or was written
	// outside the API). Refreshing would only mint another unusable token, so
	// reject it with the same error as an unknown refresh token.
	if (!cliToken.scope) {
		return c.json({ success: false, error: "invalid_refresh_token" }, 401);
	}

	const newAccessToken = generateAccessToken();
	const newRefreshToken = generateRefreshToken();
	// Advertised refresh interval (24h); the stored row keeps the real 30-day
	// TTL below. See pollAuth.ts for why these differ.
	const expiresIn = 86_400; // 24 hours
	const currentMs = Date.now();

	await c.env.DB.batch([
		c.env.DB.prepare("DELETE FROM cli_tokens WHERE id = ?").bind(cliToken.id),
		c.env.DB.prepare(
			`INSERT INTO cli_tokens (id, user_id, access_token_hash, refresh_token_hash, created_at, expires_at, scope)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		).bind(
			crypto.randomUUID(),
			cliToken.user_id,
			await hashToken(newAccessToken, secret),
			await hashToken(newRefreshToken, secret),
			currentMs,
			currentMs + CLI_TOKEN_TTL_SECONDS * 1000,
			// Rotating a session keeps its scope set (CLI rows are admin).
			cliToken.scope,
		),
	]);

	return c.json({
		success: true,
		result: {
			access_token: newAccessToken,
			refresh_token: newRefreshToken,
			expires_in: expiresIn,
			token_type: "Bearer",
		},
	});
}
