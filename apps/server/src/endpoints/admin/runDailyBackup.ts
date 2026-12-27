import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import type { AppContext } from "../../types";
import { dailyStatusSchema } from "./listBackups";

/** A big copy can take minutes, and an idle request is cut after 10 seconds. */
const MAX_WAIT_MS = 8_000;

export class RunDailyBackup extends BaseRoute {
	public schema = {
		tags: ["Admin"],
		summary: "Run the daily backup now",
		description:
			"Creates today's daily backup, replacing the one of the same day, and copies it " +
			"to the configured folder and S3 bucket. Works with `BACKUP_DAILY=false` too. " +
			"Answers after at most 8 seconds: `daily.running` says that it still runs. " +
			"`daily.error` and `daily.copies[].error` say what failed. Only for the owner of the server.",
		operationId: "admin-backup-daily-run",
		responses: {
			"200": {
				description: "State of the daily backup",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({ daily: dailyStatusSchema }),
					}),
				),
			},
		},
	};

	public async handle(c: AppContext) {
		const { dailyBackups } = c.env;
		await Promise.race([dailyBackups.run(), Bun.sleep(MAX_WAIT_MS)]);
		return c.json({
			success: true,
			result: { daily: await dailyBackups.status() },
		});
	}
}
