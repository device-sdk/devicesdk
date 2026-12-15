import { describe, expect, test } from "bun:test";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { otaUnavailableResponse } from "../../src/foundation/otaAvailability";
import { getOtaKeys } from "../../src/foundation/otaKeys";
import type { AppContext } from "../../src/types";

async function corruptKeyDir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "dsdk-ota-keys-"));
	await chmod(dir, 0o700);
	await writeFile(join(dir, ".ota-signing-key"), "not a PEM key", {
		mode: 0o600,
	});
	await writeFile(
		join(dir, ".ota-signing-key.pub"),
		"-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n",
		{ mode: 0o644 },
	);
	return dir;
}

describe("OTA availability", () => {
	test("key-file errors fail loudly at boot", async () => {
		const dir = await corruptKeyDir();
		await expect(getOtaKeys(dir)).rejects.toThrow();
	});

	test("OTA routes map unreadable keys to 503 instead of 500", async () => {
		const dir = await corruptKeyDir();
		const c = {
			json: (body: unknown, status: number) => Response.json(body, { status }),
			env: { qb: { db: null }, config: { dataDir: dir } },
		} as unknown as AppContext;
		const res = await otaUnavailableResponse(c);
		expect(res?.status).toBe(503);
		const body = (await res?.json()) as { code?: string };
		expect(body.code).toBe("ota_unavailable");
	});
});
