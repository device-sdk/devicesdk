import { contentJson } from "chanfana";
import { z } from "zod";
import { backupServiceFor, listBackups } from "../../backup/service";
import { BaseRoute } from "../../foundation/baseRoute";
import type { AppContext } from "../../types";

export const dailyStatusSchema = z.object({
	enabled: z.boolean(),
	hour: z.number(),
	keep: z.number(),
	running: z.boolean(),
	own_passphrase: z.boolean(),
	last_backup_id: z.string().nullable(),
	last_success_at: z.string().nullable(),
	next_at: z.string().nullable(),
	error: z.string().nullable(),
	copies: z.array(
		z.object({
			target: z.enum(["folder", "s3"]),
			backup_id: z.string().nullable(),
			at: z.string().nullable(),
			error: z.string().nullable(),
		}),
	),
});

export class ListBackups extends BaseRoute {
	public schema = {
		tags: ["Admin"],
		summary: "List server backups",
		description:
			"Lists the archives under DATA_DIR/backups, newest first, from the sidecar " +
			"metadata written with each one (an encrypted archive cannot be opened without " +
			"its passphrase). `file` is relative to DATA_DIR. Retention is controlled by " +
			"`BACKUP_KEEP` (0 keeps everything). `daily` is the state of the automatic " +
			"daily backup and of its copies outside the server. Only for the owner of the server.",
		operationId: "admin-backups-list",
		responses: {
			"200": {
				description: "Backups currently stored on this server",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							items: z.array(
								z.object({
									id: z.string(),
									file: z.string(),
									size: z.number(),
									sha256: z.string(),
									created_at: z.string(),
									created_at_ms: z.number(),
									encrypted: z.boolean(),
									format_version: z.number(),
									note: z.string().nullable(),
									schema: z.object({
										latest_migration: z.string().nullable(),
										applied_count: z.number(),
									}),
									counts: z.record(z.string(), z.number()),
									totals: z.object({
										files: z.number(),
										bytes: z.number(),
									}),
									missing_files: z.array(z.string()).optional(),
								}),
							),
							count: z.number(),
							keep: z.number(),
							keep_pre_restore: z.number(),
							daily: dailyStatusSchema,
						}),
					}),
				),
			},
		},
	};

	public async handle(c: AppContext) {
		const config = c.env.config;
		const items = await listBackups(backupServiceFor(config, c.env.qb.db));
		return c.json(
			{
				success: true,
				result: {
					items,
					count: items.length,
					keep: config.backupKeep,
					keep_pre_restore: config.backupKeepPreRestore,
					daily: await c.env.dailyBackups.status(),
				},
			},
			200,
		);
	}
}
