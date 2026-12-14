import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDecipheriv, createHash, scryptSync } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { ensureTlsMaterial } from "../../src/foundation/tlsCerts";
import { TestServer } from "../harness";

let srv: TestServer;
let authToken = "";

beforeAll(async () => {
	srv = await TestServer.start();
	const auth = await srv.register();
	authToken = auth.token;
	await ensureTlsMaterial(srv.services.config.dataDir, {
		hostname: "test-host",
		mdnsHostname: "devicesdk",
	});
});

afterAll(() => srv.stop());

describe("TLS admin surface", () => {
	test("reports fingerprints and SANs without private paths", async () => {
		const res = await srv.get("/v1/admin/tls", { token: authToken });
		expect(res.status).toBe(200);
		const result = (
			res.body as {
				result: {
					fingerprint: string;
					leaf_fingerprint: string;
					pinned_ca: boolean;
					pinned_ca_file?: unknown;
					sans: { dns: string[]; ips: string[] };
				};
			}
		).result;
		expect(result.fingerprint).toMatch(/^[a-f0-9]{64}$/);
		expect(result.leaf_fingerprint).toMatch(/^[a-f0-9]{64}$/);
		expect(result.pinned_ca).toBe(false);
		expect(result.pinned_ca_file).toBeUndefined();
		expect(result.sans.dns).toContain("test-host");
	});

	test("standby CA export is repeatable until a decrypted proof confirms", async () => {
		const export1 = await srv.post("/v1/admin/tls/standby/export", {
			token: authToken,
			body: { passphrase: "long-enough-passphrase" },
		});
		const export2 = await srv.post("/v1/admin/tls/standby/export", {
			token: authToken,
			body: { passphrase: "long-enough-passphrase" },
		});
		expect(export1.status).toBe(200);
		expect(export2.status).toBe(200);
		const blob = (
			export2.body as {
				result: {
					key: {
						key_id: string;
						salt: string;
						iv: string;
						tag: string;
						ciphertext: string;
					};
				};
			}
		).result.key;
		const keyPath = join(
			srv.services.config.dataDir,
			"tls",
			"ca-standby-key.pem",
		);
		expect((await stat(keyPath)).mode & 0o777).toBe(0o600);
		const bad = await srv.post("/v1/admin/tls/standby/confirm", {
			token: authToken,
			body: { key_id: blob.key_id, plaintext_sha256: "0".repeat(64) },
		});
		expect(bad.status).toBe(409);
		const decipher = createDecipheriv(
			"aes-256-gcm",
			scryptSync(
				"long-enough-passphrase",
				Buffer.from(blob.salt, "base64"),
				32,
			),
			Buffer.from(blob.iv, "base64"),
		);
		decipher.setAuthTag(Buffer.from(blob.tag, "base64"));
		const plain = Buffer.concat([
			decipher.update(Buffer.from(blob.ciphertext, "base64")),
			decipher.final(),
		]).toString("utf-8");
		expect(plain).toContain("PRIVATE KEY");
		const confirm = await srv.post("/v1/admin/tls/standby/confirm", {
			token: authToken,
			body: {
				key_id: blob.key_id,
				plaintext_sha256: createHash("sha256").update(plain).digest("hex"),
			},
		});
		expect(confirm.status).toBe(200);
		await expect(stat(keyPath)).rejects.toThrow();
		const again = await srv.post("/v1/admin/tls/standby/export", {
			token: authToken,
			body: { passphrase: "long-enough-passphrase" },
		});
		expect(again.status).toBe(409);
		await readFile(
			join(srv.services.config.dataDir, "tls", "ca-standby.pem"),
			"utf-8",
		);
	});
});
