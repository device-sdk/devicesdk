import { ApiException, contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { RESOURCE_LIMITS } from "../../foundation/consts";
import {
	API_TOKEN_GRANTABLE_SCOPES,
	DEFAULT_API_TOKEN_SCOPES,
	normalizeScopes,
} from "../../foundation/scopes";
import { hashToken } from "../../foundation/tokenHash";
import type { AppContext, tableTokens } from "../../types";

const scopeSchema = z.enum(API_TOKEN_GRANTABLE_SCOPES);

export class CreateApiToken extends BaseRoute {
	public schema = {
		tags: ["Tokens"],
		summary: "Create a new API token",
		description:
			"Creates a personal API token. `scopes` defaults to read+write. Only a token " +
			"with the `admin` scope (a dashboard session or a CLI token) can create tokens. " +
			"`admin` implies every other scope. `hardware` lets the token command physical " +
			"devices and download firmware; grant it deliberately.",
		operationId: "tokens-create",
		request: {
			body: {
				content: {
					"application/json": {
						schema: z.object({
							description: z.string().max(100).optional(),
							scopes: z.array(scopeSchema).min(1).max(4).optional(),
						}),
					},
				},
				required: false,
			},
		},
		responses: {
			"201": {
				description: "Returns the new API token",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							id: z.string(),
							token: z.string(),
							created_at: z.number(),
							description: z.string().nullable().optional(),
							scopes: z.array(scopeSchema),
						}),
					}),
				),
			},
			"400": {
				description: "Bad request",
			},
		},
	};

	public async handle(c: AppContext) {
		const user = c.get("user");
		const qb = c.get("qb");
		const data = await this.getValidatedData<typeof this.schema>();
		const description = data.body?.description;
		const scopes = normalizeScopes(
			data.body?.scopes ?? DEFAULT_API_TOKEN_SCOPES,
		);

		const { results: countResult } = await qb
			.fetchOne<{ count: number }>({
				tableName: "tokens",
				fields: "COUNT(*) as count",
				where: {
					conditions: ["user_id = ?1", "(managed = 0 OR managed IS NULL)"],
					params: [user.id],
				},
			})
			.execute();

		const maxTokens = RESOURCE_LIMITS.maxApiTokens;
		if (countResult && countResult.count >= maxTokens) {
			return c.json(
				{
					success: false,
					error: `Limit reached (${countResult.count}/${maxTokens} API tokens).`,
				},
				403,
			);
		}

		const rawToken = crypto.randomUUID().replaceAll("-", "");
		const tokenHash = await hashToken(rawToken, c.env.config.apiTokenSecret);
		const lastFour = rawToken.slice(-4);

		const newApiToken = await qb
			.insert<tableTokens>({
				tableName: "tokens",
				data: {
					id: crypto.randomUUID(),
					user_id: user.id,
					token_hash: tokenHash,
					last_four: lastFour,
					created_at: Date.now(),
					scope: scopes.join(","),
					...(description ? { description } : {}),
				},
				returning: ["id", "created_at", "description"],
			})
			.execute()
			.then((t) => t.results);

		if (!newApiToken) {
			throw new ApiException("Failed to create API token in database");
		}

		return c.json(
			{
				success: true,
				result: {
					...newApiToken,
					token: rawToken,
					scopes,
				},
			},
			201,
		);
	}
}
