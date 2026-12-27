import type { Next } from "hono";
import type { AppContext } from "../types";

/**
 * The owner of the server is the oldest account. When that account is deleted,
 * the next oldest one takes its place, so there is always one.
 */
export function isServerOwner(c: AppContext): boolean {
	const oldest = c.env.qb.db
		.query<{ id: string }, []>(
			"SELECT id FROM user ORDER BY created_at, rowid LIMIT 1",
		)
		.get();
	return oldest?.id === c.get("user").id;
}

/** For the backups and the standby keys, which concern every account. */
export async function requireServerOwner(c: AppContext, next: Next) {
	if (isServerOwner(c)) return next();
	return c.json(
		{
			success: false,
			error: "Only the owner of this server can do this.",
			code: "server_owner_only",
			hint: "The owner is the oldest account of the server. Ask that person to do it.",
			docs: "https://docs.devicesdk.com/errors/insufficient_scope/#server_owner_only",
		},
		403,
	);
}
