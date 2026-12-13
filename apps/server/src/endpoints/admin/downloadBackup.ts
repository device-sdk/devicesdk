import { z } from "zod";
import {
	readBackupMetadata,
	resolveBackupDownload,
} from "../../backup/service";
import { BaseRoute } from "../../foundation/baseRoute";
import { logger } from "../../foundation/logger";
import type { AppContext } from "../../types";

export class DownloadBackup extends BaseRoute {
	public schema = {
		tags: ["Admin"],
		summary: "Download a backup archive",
		description:
			"Streams one archive from DATA_DIR/backups. The `id` must match the backup id " +
			"format, so no path can escape the backups directory. The response carries the " +
			"archive's SHA-256 in `X-Backup-Sha256` and is streamed from disk (never buffered " +
			"in memory). Archives contain password/token hashes and server secrets: copy them " +
			"over an encrypted channel and keep them at mode 0600.",
		operationId: "admin-backups-download",
		request: {
			params: z.object({
				id: z
					.string()
					.describe("Backup id, e.g. backup-20261213T120000Z-0123456789ab"),
			}),
		},
		responses: {
			"200": {
				description: "The backup archive (application/gzip)",
			},
			"404": {
				description: "Backup not found",
			},
		},
	};

	public async handle(c: AppContext) {
		const config = c.env.config;
		const data = await this.getValidatedData<typeof this.schema>();
		const { id } = data.params;

		const service = {
			dataDir: config.dataDir,
			dbPath: config.dbPath,
			db: c.env.qb.db,
			scriptsDir: config.scriptsDir,
			backupsDir: config.backupsDir,
			keep: config.backupKeep,
			keepPreRestore: config.backupKeepPreRestore,
		};
		const download = await resolveBackupDownload(service, id);
		if (!download) {
			return c.json(
				{ success: false, error: "Backup not found", code: "not_found" },
				404,
			);
		}
		const metadata = await readBackupMetadata(service, id);
		logger.info("Backup downloaded", { id, user: c.get("user").id });

		const file = Bun.file(download.path);
		const headers: Record<string, string> = {
			"Content-Type": "application/gzip",
			"Content-Length": String(download.size),
			"Content-Disposition": `attachment; filename="${id}.tar.gz"`,
			"Cache-Control": "no-store",
		};
		if (metadata?.sha256) headers["X-Backup-Sha256"] = metadata.sha256;
		if (metadata?.encrypted) headers["X-Backup-Encrypted"] = "true";
		return new Response(file.stream(), { status: 200, headers });
	}
}
