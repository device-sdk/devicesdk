import { z } from "zod";
import { CLI_TOKEN_TTL_SECONDS } from "../../foundation/consts";
import { hashToken } from "../../foundation/tokenHash";
import type { AppContext } from "../../types";
import { generateAccessToken, generateRefreshToken } from "./utils";

const PollSchema = z.object({
	device_code: z.string().min(1).max(200),
});

type CliAuthCode = {
	id: string;
	device_code: string;
	user_code: string;
	user_id: string | null;
	status: string;
	created_at: number;
	expires_at: number;
};

type User = {
	id: string;
	email: string;
	name: string;
};

export async function pollAuth(c: AppContext) {
	const body = PollSchema.safeParse(await c.req.json().catch(() => null));
	if (!body.success) {
		return c.json({ success: false, error: "Invalid request body." }, 400);
	}
	const { device_code } = body.data;

	const authCode = await c.env.DB.prepare(
		"SELECT * FROM cli_auth_codes WHERE device_code = ?",
	)
		.bind(device_code)
		.first<CliAuthCode>();

	if (!authCode) {
		return c.json({ success: false, error: "invalid_device_code" }, 400);
	}

	if (authCode.expires_at < Date.now()) {
		await c.env.DB.prepare("DELETE FROM cli_auth_codes WHERE id = ?")
			.bind(authCode.id)
			.run();
		return c.json({ success: false, error: "authorization_expired" }, 400);
	}

	if (authCode.status === "pending") {
		return c.json({ success: true, result: { status: "pending" } });
	}

	if (authCode.status === "denied") {
		await c.env.DB.prepare("DELETE FROM cli_auth_codes WHERE id = ?")
			.bind(authCode.id)
			.run();
		return c.json({ success: true, result: { status: "denied" } });
	}

	if (authCode.status === "approved" && authCode.user_id) {
		const accessToken = generateAccessToken();
		const refreshToken = generateRefreshToken();
		// The advertised expires_in is the refresh interval, not the token's
		// absolute lifetime: cli_tokens.expires_at below is the real 30-day TTL
		// (CLI_TOKEN_TTL_SECONDS), and the CLI refreshes in the last minutes of
		// the advertised window. Announcing 30 days here would leave clients
		// no reason to refresh until the row is already expired.
		const expiresIn = 86_400; // 24 hours
		const currentMs = Date.now();
		const secret = c.env.config.apiTokenSecret;

		await c.env.DB.prepare(
			`INSERT INTO cli_tokens (id, user_id, access_token_hash, refresh_token_hash, created_at, expires_at, scope)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		)
			.bind(
				crypto.randomUUID(),
				authCode.user_id,
				await hashToken(accessToken, secret),
				await hashToken(refreshToken, secret),
				currentMs,
				currentMs + CLI_TOKEN_TTL_SECONDS * 1000,
				// CLI tokens belong to the user's own machine; they are admin.
				"admin",
			)
			.run();

		const user = await c.env.DB.prepare(
			"SELECT id, email, name FROM user WHERE id = ?",
		)
			.bind(authCode.user_id)
			.first<User>();

		await c.env.DB.prepare("DELETE FROM cli_auth_codes WHERE id = ?")
			.bind(authCode.id)
			.run();

		return c.json({
			success: true,
			result: {
				status: "approved",
				access_token: accessToken,
				refresh_token: refreshToken,
				expires_in: expiresIn,
				token_type: "Bearer",
				user: user
					? {
							id: user.id,
							email: user.email,
							name: user.name,
						}
					: null,
			},
		});
	}

	return c.json({ success: true, result: { status: "pending" } });
}
