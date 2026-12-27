import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setSystemTime,
	test,
} from "bun:test";
import { createDecipheriv, createHash, scryptSync } from "node:crypto";
import { chmod, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { otaUnavailableResponse } from "../../src/foundation/otaAvailability";
import { parseTrustDocument } from "../../src/foundation/otaCanonical";
import { getOtaKeys } from "../../src/foundation/otaKeys";
import {
	ensureTlsCasInTrust,
	latestTrustRow,
	safeEnsureTlsCasInTrust,
} from "../../src/foundation/otaTrust";
import { ensureTlsMaterial, serverCaDers } from "../../src/foundation/tlsCerts";
import type { AppContext } from "../../src/types";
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

	test("only the owner of the server can export the standby CA", async () => {
		const { token } = await srv.register();
		for (const step of ["export", "confirm"]) {
			const res = await srv.post(`/v1/admin/tls/standby/${step}`, {
				token,
				body: { passphrase: "long-enough-passphrase" },
			});
			expect(res.status).toBe(403);
			expect((res.body as { code?: string }).code).toBe("server_owner_only");
		}
		expect((await srv.get("/v1/admin/tls", { token })).status).toBe(200);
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

	describe("TLS trust bootstrap and operator CA replacement", () => {
		test("a corrupt trust document does not abort startup and OTA answers 503", async () => {
			const local = await TestServer.start();
			try {
				const auth = await local.register();
				const keys = await getOtaKeys(local.services.config.dataDir);
				const material = await ensureTlsMaterial(
					local.services.config.dataDir,
					{ hostname: "tls-startup", mdnsHostname: "devicesdk" },
				);
				const server = serverCaDers(material);
				local.db
					.query(
						"INSERT INTO ota_trust_documents (trust_seq, key_id, doc, signature, created_at) VALUES (999, ?1, 'not-json', '00', ?2)",
					)
					.run(keys.activeKeyId, Date.now());
				let captured: unknown;
				const row = await safeEnsureTlsCasInTrust(
					local.db,
					keys,
					server,
					server,
					(error) => {
						captured = error;
					},
				);
				expect(row).toBeNull();
				expect(captured).toBeInstanceOf(Error);

				const c = {
					json: (body: unknown, status: number) =>
						Response.json(body, { status }),
					env: {
						qb: { db: local.db },
						config: { dataDir: local.services.config.dataDir },
					},
				} as unknown as AppContext;
				const res = await otaUnavailableResponse(c);
				expect(res?.status).toBe(503);
				const body = (await res?.json()) as { code?: string };
				expect(body.code).toBe("ota_unavailable");
				expect(auth.token).toBeString();
			} finally {
				local.stop();
			}
		});

		test("a new operator CA replaces the previous operator slot", async () => {
			const local = await TestServer.start();
			try {
				const keys = await getOtaKeys(local.services.config.dataDir);
				const material = await ensureTlsMaterial(
					local.services.config.dataDir,
					{ hostname: "tls-operator", mdnsHostname: "devicesdk" },
				);
				const server = serverCaDers(material);
				const operator1 = new Uint8Array([1, 2, 3, 4]);
				const operator2 = new Uint8Array([9, 8, 7, 6]);
				const first = await ensureTlsCasInTrust(
					local.db,
					keys,
					[...server, operator1],
					server,
				);
				expect(first.trust_seq).toBe(1);
				const parsed1 = parseTrustDocument(first.doc);
				expect(parsed1.cas).toHaveLength(3);
				expect(parsed1.cas).toContain(
					Buffer.from(operator1).toString("base64"),
				);
				const second = await ensureTlsCasInTrust(
					local.db,
					keys,
					[...server, operator2],
					server,
				);
				expect(second.trust_seq).toBe(2);
				const parsed2 = parseTrustDocument(second.doc);
				expect(parsed2.cas).toHaveLength(3);
				expect(parsed2.cas).toContain(
					Buffer.from(operator2).toString("base64"),
				);
				expect(parsed2.cas).not.toContain(
					Buffer.from(operator1).toString("base64"),
				);
				expect(latestTrustRow(local.db)?.trust_seq).toBe(2);
			} finally {
				local.stop();
			}
		});
	});

	describe("TLS standby CA confirm error codes", () => {
		test("keeps mismatch/expired/locked/no_pending codes and maps disk errors to 500", async () => {
			const local = await TestServer.start();
			try {
				const email = `tls-confirm-${Date.now()}@example.com`;
				const registered = await local.post("/v1/auth/register", {
					body: { email, password: "password123", name: "TLS" },
				});
				expect(registered.status).toBe(200);
				const cookie = registered.headers.get("set-cookie") ?? "";
				const token = cookie.split(";")[0].split("=")[1];
				await ensureTlsMaterial(local.services.config.dataDir, {
					hostname: "tls-confirm",
					mdnsHostname: "devicesdk",
				});
				const exportKey = async () => {
					const res = await local.post("/v1/admin/tls/standby/export", {
						token,
						body: { passphrase: "long-enough-passphrase" },
					});
					expect(res.status).toBe(200);
					return (
						res.body as {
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
				};
				const shaOf = (key: {
					salt: string;
					iv: string;
					tag: string;
					ciphertext: string;
				}) => {
					const decipher = createDecipheriv(
						"aes-256-gcm",
						scryptSync(
							"long-enough-passphrase",
							Buffer.from(key.salt, "base64"),
							32,
						),
						Buffer.from(key.iv, "base64"),
					);
					decipher.setAuthTag(Buffer.from(key.tag, "base64"));
					const plain = Buffer.concat([
						decipher.update(Buffer.from(key.ciphertext, "base64")),
						decipher.final(),
					]).toString("utf-8");
					return createHash("sha256").update(plain).digest("hex");
				};
				const confirm = (keyId: string, sha: string) =>
					local.post("/v1/admin/tls/standby/confirm", {
						token,
						body: { key_id: keyId, plaintext_sha256: sha },
					});
				const first = await exportKey();
				const wrong = createHash("sha256").update("wrong").digest("hex");
				const mismatch = await confirm(first.key_id, wrong);
				expect(mismatch.status).toBe(409);
				expect((mismatch.body as { code?: string }).code).toBe("mismatch");
				for (let i = 0; i < 4; i++) await confirm(first.key_id, wrong);
				const locked = await confirm(first.key_id, wrong);
				expect(locked.status).toBe(409);
				expect((locked.body as { code?: string }).code).toBe("locked");

				const second = await exportKey();
				const before = Date.now();
				setSystemTime(new Date(before + 16 * 60 * 1000));
				try {
					const expired = await confirm(second.key_id, shaOf(second));
					expect(expired.status).toBe(409);
					expect((expired.body as { code?: string }).code).toBe("expired");
				} finally {
					setSystemTime();
				}

				const third = await exportKey();
				const tlsDir = join(local.services.config.dataDir, "tls");
				await chmod(tlsDir, 0o500);
				try {
					const disk = await confirm(third.key_id, shaOf(third));
					expect(disk.status).toBe(500);
				} finally {
					await chmod(tlsDir, 0o700);
				}
				const ok = await confirm(third.key_id, shaOf(third));
				expect(ok.status).toBe(200);
				const none = await confirm(third.key_id, shaOf(third));
				expect(none.status).toBe(409);
				expect((none.body as { code?: string }).code).toBe("no_pending");
			} finally {
				local.stop();
			}
		});
	});
});
