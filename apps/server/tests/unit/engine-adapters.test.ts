import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
	cronRearmTarget,
	SqliteEngineStorage,
} from "../../src/runtime/engineAdapters";

describe("cronRearmTarget", () => {
	test("does not spin on a past fire time", () => {
		expect(cronRearmTarget(1_000, 5_000)).toBe(6_000);
		expect(cronRearmTarget(null, 5_000)).toBe(6_000);
	});

	test("keeps a future fire time", () => {
		expect(cronRearmTarget(9_000, 5_000)).toBe(9_000);
	});
});

describe("SqliteEngineStorage", () => {
	test("stops touching SQLite after dispose", async () => {
		const db = new Database(":memory:");
		db.exec(
			"CREATE TABLE device_kv (device_id TEXT, key TEXT, value TEXT, updated_at INTEGER, PRIMARY KEY (device_id,key))",
		);
		let disposed = false;
		const storage = new SqliteEngineStorage(db, "dev", () => disposed);
		await storage.put("k", JSON.stringify(1));
		expect(await storage.get("k")).toBe(JSON.stringify(1));
		disposed = true;
		await expect(storage.get("k")).resolves.toBeUndefined();
		await expect(storage.put("k", JSON.stringify(2))).resolves.toBeUndefined();
		await expect(storage.delete("k")).resolves.toBe(false);
		db.close();
	});
});
