import type { Database } from "bun:sqlite";
import type { EngineLogger, EngineStorage } from "@devicesdk/device-engine";
import type { ServerLogger } from "../foundation/logger";

/** Engine KV storage backed by the existing `device_kv` table. */
export class SqliteEngineStorage implements EngineStorage {
	constructor(
		private readonly db: Database,
		private readonly deviceId: string,
	) {}

	async get(key: string): Promise<string | undefined> {
		const row = this.db
			.query("SELECT value FROM device_kv WHERE device_id = ?1 AND key = ?2")
			.get(this.deviceId, key) as { value: string | null } | null;
		return row?.value ?? undefined;
	}

	async put(key: string, serialized: string): Promise<void> {
		this.db
			.query(
				`INSERT INTO device_kv (device_id, key, value, updated_at)
				 VALUES (?1, ?2, ?3, ?4)
				 ON CONFLICT (device_id, key) DO UPDATE SET value = ?3, updated_at = ?4`,
			)
			.run(this.deviceId, key, serialized, Date.now());
	}

	async delete(key: string): Promise<boolean> {
		const before = this.db
			.query("SELECT 1 AS one FROM device_kv WHERE device_id = ?1 AND key = ?2")
			.get(this.deviceId, key);
		this.db
			.query("DELETE FROM device_kv WHERE device_id = ?1 AND key = ?2")
			.run(this.deviceId, key);
		return before !== null;
	}

	getInternal(key: string): Promise<string | undefined> {
		return this.get(key);
	}

	putInternal(key: string, serialized: string): Promise<void> {
		return this.put(key, serialized);
	}

	deleteInternal(key: string): Promise<void> {
		return this.delete(key).then(() => undefined);
	}
}

/** Maps the server logger to the engine's logger port. */
export function engineLogger(logger: ServerLogger): EngineLogger {
	return {
		debug: (message, context) => logger.debug(message, context),
		info: (message, context) => logger.info(message, context),
		warn: (message, context) => logger.warn(message, context),
		error: (error, message, context) => logger.error(error, message, context),
	};
}
