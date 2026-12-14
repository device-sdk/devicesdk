import { isBackupError } from "@devicesdk/core/backup";
import { contentJson } from "chanfana";
import { z } from "zod";
import {
	BackupBusyError,
	type BackupMetadata,
	createBackup,
	isBackupRunning,
} from "../../backup/service";
import { BaseRoute } from "../../foundation/baseRoute";
import { logger } from "../../foundation/logger";
import type { AppContext } from "../../types";

const metadataSchema = z.object({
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
	totals: z.object({ files: z.number(), bytes: z.number() }),
	missing_files: z.array(z.string()).optional(),
});

/**
 * Minimum passphrase length. scrypt already makes a short passphrase
 * expensive to brute-force, but a backup that leaves the host should not be
 * protected by "1234".
 */
const MIN_PASSPHRASE_LENGTH = 12;

export class CreateBackup extends BaseRoute {
	public schema = {
		tags: ["Admin"],
		summary: "Create a full server backup",
		description:
			"Writes one archive under DATA_DIR/backups containing a consistent snapshot of " +
			"the SQLite database (VACUUM INTO, never a copy of the live file), all deployed " +
			"scripts, `.api-token-secret` (needed to keep existing tokens/sessions/device " +
			"credentials valid after a restore) and any future server secrets. The firmware " +
			"release cache is excluded. Pass `passphrase` (min 12 chars) to encrypt the " +
			"archive with AES-256-GCM (scrypt-derived key); without it the archive relies on " +
			"its 0600 file mode. Only one backup runs at a time; a second request returns 409. " +
			"The archive can contain every account's data: `admin` scope only. Restoring is " +
			"offline-only (`bun run restore`), never over the API or MCP.",
		operationId: "admin-backup-create",
		request: {
			body: {
				content: {
					"application/json": {
						schema: z.object({
							passphrase: z
								.string()
								.min(MIN_PASSPHRASE_LENGTH)
								.max(1024)
								.optional(),
							note: z.string().max(500).optional(),
						}),
					},
				},
				required: false,
			},
		},
		responses: {
			"201": {
				description: "Backup created",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({ backup: metadataSchema }),
					}),
				),
			},
			"409": {
				description: "Another backup is already running",
			},
		},
	};

	public async handle(c: AppContext) {
		const config = c.env.config;
		const data = await this.getValidatedData<typeof this.schema>();
		const passphrase = data.body?.passphrase ?? null;
		const note = data.body?.note ?? null;

		if (isBackupRunning()) {
			return c.json(
				{
					success: false,
					error: "A backup is already running. Wait for it to finish.",
					code: "backup_in_progress",
				},
				409,
			);
		}

		try {
			const backup: BackupMetadata = await createBackup(
				{
					dataDir: config.dataDir,
					dbPath: config.dbPath,
					db: c.env.qb.db,
					scriptsDir: config.scriptsDir,
					backupsDir: config.backupsDir,
					keep: config.backupKeep,
					keepPreRestore: config.backupKeepPreRestore,
				},
				{ passphrase, note },
			);
			logger.info("Backup created", {
				id: backup.id,
				size: backup.size,
				encrypted: backup.encrypted,
				files: backup.totals.files,
			});
			return c.json({ success: true, result: { backup } }, 201);
		} catch (error) {
			if (error instanceof BackupBusyError) {
				return c.json(
					{
						success: false,
						error: error.message,
						code: "backup_in_progress",
					},
					409,
				);
			}
			if (isBackupError(error)) {
				logger.error(error, "Backup failed");
				return c.json(
					{ success: false, error: error.message, code: error.code },
					error.code === "invalid_format" ||
						error.code === "passphrase_required"
						? 400
						: 500,
				);
			}
			throw error;
		}
	}
}
