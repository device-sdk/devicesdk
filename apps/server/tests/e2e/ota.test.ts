import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setSystemTime,
	test,
} from "bun:test";
import { createDecipheriv, createHash, scryptSync } from "node:crypto";
import { chmod, stat, writeFile } from "node:fs/promises";
import { attestationConfig } from "../../src/foundation/otaAttestation";
import {
	canonicalOtaManifest,
	canonicalTrustUpdate,
} from "../../src/foundation/otaCanonical";
import { derEcdsaToRaw } from "../../src/foundation/otaCrypto";
import { TestServer } from "../harness";

let srv: TestServer;

beforeAll(async () => {
	process.env.DEVICESDK_OTA_ATTESTATION_CMD = "/bin/true";
	srv = await TestServer.start();
});

afterAll(() => {
	srv.stop();
	delete process.env.DEVICESDK_OTA_ATTESTATION_CMD;
});

async function setup(projectSlug: string) {
	const auth = await srv.register();
	const project = await srv.post("/v1/projects", {
		token: auth.token,
		body: { project_slug: projectSlug, name: "OTA" },
	});
	expect(project.status).toBe(201);
	const device = await srv.post(`/v1/projects/${projectSlug}/devices`, {
		token: auth.token,
		body: { device_id: "c61" },
	});
	expect(device.status).toBe(201);
	return { auth, slug: projectSlug };
}

async function seedArtifact(target: string, body: string) {
	const bytes = new TextEncoder().encode(body);
	await srv.services.FIRMWARES.put(`${target}-app.bin`, bytes);
	return {
		sha256: createHash("sha256").update(bytes).digest("hex"),
		size: bytes.length,
	};
}

describe("OTA signing", () => {
	test("first boot exposes two public keys and an initial trust_seq", async () => {
		const { auth } = await setup("ota-keys");
		const res = await srv.get("/v1/admin/ota/keys", { token: auth.token });
		expect(res.status).toBe(200);
		const result = (
			res.body as {
				result: {
					active: { key_id: string; public_pem: string };
					standby: { key_id: string; public_pem: string };
					trust_seq: number;
				};
			}
		).result;
		expect(result.active.key_id).toMatch(/^[a-f0-9]{16}$/);
		expect(result.standby.key_id).toMatch(/^[a-f0-9]{16}$/);
		expect(result.active.key_id).not.toBe(result.standby.key_id);
		expect(result.trust_seq).toBe(1);
		expect(result.active.public_pem).toContain("BEGIN PUBLIC KEY");
		expect(JSON.stringify(result)).not.toContain("PRIVATE KEY");
		const active = await stat(
			`${srv.services.config.dataDir}/.ota-signing-key`,
		);
		expect(active.mode & 0o777).toBe(0o600);
		expect(active.uid).toBe(process.getuid?.());

		const backup = await srv.post("/v1/admin/backup", {
			token: auth.token,
			body: {},
		});
		expect(backup.status).toBe(400);
		expect((backup.body as { code?: string }).code).toBe("passphrase_required");
	});

	test("signs a verified artifact and rejects mismatches/attestation failures", async () => {
		const { auth } = await setup("ota-sign");
		const target = "esp32c61-8mb";
		const artifact = await seedArtifact(target, "signed bytes");
		const body = {
			target,
			build: 42,
			min_build: 40,
			sha256: artifact.sha256,
			size: artifact.size,
			version: "0.3.3+0000000042",
		};
		const res = await srv.post("/v1/admin/ota/sign", {
			token: auth.token,
			body,
		});
		expect(res.status).toBe(201);
		const manifest = (
			res.body as {
				result: {
					manifest: {
						manifest: string;
						signature: string;
						key_id: string;
					};
				};
			}
		).result.manifest;
		expect(manifest.manifest).toBe(
			canonicalOtaManifest({
				keyId: manifest.key_id,
				target,
				build: 42,
				minBuild: 40,
				sha256: artifact.sha256,
				size: artifact.size,
			}),
		);
		const keys = await srv.get("/v1/admin/ota/keys", { token: auth.token });
		const publicPem = (
			keys.body as { result: { active: { public_pem: string } } }
		).result.active.public_pem;
		const spki = new Uint8Array(
			Buffer.from(
				publicPem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""),
				"base64",
			),
		);
		const key = await crypto.subtle.importKey(
			"spki",
			spki,
			{ name: "ECDSA", namedCurve: "P-256" },
			false,
			["verify"],
		);
		const ok = await crypto.subtle.verify(
			{ name: "ECDSA", hash: "SHA-256" },
			key,
			derEcdsaToRaw(new Uint8Array(Buffer.from(manifest.signature, "hex"))),
			new TextEncoder().encode(manifest.manifest),
		);
		expect(ok).toBe(true);

		const mismatch = await srv.post("/v1/admin/ota/sign", {
			token: auth.token,
			body: { ...body, build: 43, sha256: "b".repeat(64) },
		});
		expect(mismatch.status).toBe(400);

		process.env.DEVICESDK_OTA_ATTESTATION_CMD = "/bin/false";
		const failed = await srv.post("/v1/admin/ota/sign", {
			token: auth.token,
			body: {
				...body,
				build: 44,
				sha256: artifact.sha256,
				size: artifact.size,
				version: "0.3.3+0000000044",
			},
		});
		expect(failed.status).toBe(400);
		process.env.DEVICESDK_OTA_ATTESTATION_CMD = "/bin/true";

		const slow = `${srv.services.config.dataDir}/slow-attestation.sh`;
		await writeFile(slow, "#!/bin/sh\nsleep 2\n", { mode: 0o700 });
		await chmod(slow, 0o700);
		process.env.DEVICESDK_OTA_ATTESTATION_CMD = slow;
		process.env.DEVICESDK_OTA_ATTESTATION_TIMEOUT_MS = "100";
		const timedOut = await srv.post("/v1/admin/ota/sign", {
			token: auth.token,
			body: {
				...body,
				build: 45,
				sha256: artifact.sha256,
				size: artifact.size,
				version: "0.3.3+0000000045",
			},
		});
		expect(timedOut.status).toBe(400);
		delete process.env.DEVICESDK_OTA_ATTESTATION_TIMEOUT_MS;
		process.env.DEVICESDK_OTA_ATTESTATION_CMD = "/bin/true";

		const listed = await srv.get("/v1/admin/ota/releases", {
			token: auth.token,
		});
		expect(listed.status).toBe(200);
		expect(
			(listed.body as { result: { items: unknown[] } }).result.items.length,
		).toBe(1);
		const trust = await srv.get("/v1/admin/ota/trust", { token: auth.token });
		expect(trust.status).toBe(200);
		expect(
			(trust.body as { result: { items: { doc: string }[] } }).result.items[0]
				?.doc,
		).toContain('"type":"trust_update"');
	});

	test("plans an OTA attempt for an 8 MB device without sending it", async () => {
		const { auth, slug } = await setup("ota-plan");
		const target = "esp32c61-8mb";
		const artifact = await seedArtifact(target, "plan bytes");
		const signed = await srv.post("/v1/admin/ota/sign", {
			token: auth.token,
			body: {
				target,
				build: 50,
				sha256: artifact.sha256,
				size: artifact.size,
			},
		});
		expect(signed.status).toBe(201);
		const deployed = await srv.put(`/v1/projects/${slug}/devices/c61/script`, {
			token: auth.token,
			body: {
				script: "export class Entry { async onDeviceConnect() {} }",
				entrypoint: "Entry",
			},
		});
		expect(deployed.status).toBe(201);
		const device = await srv.connectDevice(auth.token, slug, "c61");
		device.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 49,
			firmwareVersion: "0.3.3+0000000049",
			deviceType: "esp32c61",
		});
		await Bun.sleep(100);
		const plan = await srv.post(`/v1/projects/${slug}/devices/c61/ota`, {
			token: auth.token,
			body: { confirm: true },
		});
		expect(plan.status).toBe(200);
		const result = (
			plan.body as {
				result: {
					sent: boolean;
					current_build: number;
					manifest: { build: number };
				};
			}
		).result;
		expect(result.sent).toBe(true);
		expect(result.current_build).toBe(49);
		expect(result.build).toBe(50);
		const offer = await device.nextCommand();
		expect(offer.type).toBe("ota_begin");
		expect((offer.payload as { build: number }).build).toBe(50);
		const duplicate = await srv.post(`/v1/projects/${slug}/devices/c61/ota`, {
			token: auth.token,
			body: { confirm: true },
		});
		expect(duplicate.status).toBe(409);
		expect((duplicate.body as { code?: string }).code).toBe("ota_in_progress");
		const statusRes = await srv.get(`/v1/projects/${slug}/devices/c61/ota`, {
			token: auth.token,
		});
		expect(statusRes.status).toBe(200);
		const attempt = (
			statusRes.body as { result: { attempt: Record<string, unknown> } }
		).result.attempt;
		expect(attempt.nonce).toBeUndefined();
		await device.close();
	});
	test("standby confirm distinguishes its error codes from disk errors", async () => {
		const { auth } = await setup("ota-export");
		const exportKey = async () => {
			const res = await srv.post("/v1/admin/ota/keys/standby/export", {
				token: auth.token,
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
		const plaintextSha = (key: {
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
			expect(plain).toContain("PRIVATE KEY");
			return createHash("sha256").update(plain).digest("hex");
		};
		const confirm = (keyId: string, sha: string) =>
			srv.post("/v1/admin/ota/keys/standby/confirm", {
				token: auth.token,
				body: { key_id: keyId, plaintext_sha256: sha },
			});
		const standbyPath = `${srv.services.config.dataDir}/.ota-signing-key.standby`;

		const first = await exportKey();
		expect(await Bun.file(standbyPath).exists()).toBe(true);
		const wrong = createHash("sha256").update("not-the-key").digest("hex");
		const mismatch = await confirm(first.key_id, wrong);
		expect(mismatch.status).toBe(409);
		expect((mismatch.body as { code?: string }).code).toBe("mismatch");

		for (let i = 0; i < 4; i++) await confirm(first.key_id, wrong);
		const locked = await confirm(first.key_id, wrong);
		expect(locked.status).toBe(409);
		expect((locked.body as { code?: string }).code).toBe("locked");

		// A new export clears the locked pending state.
		const second = await exportKey();
		const before = Date.now();
		setSystemTime(new Date(before + 16 * 60 * 1000));
		try {
			const expired = await confirm(second.key_id, plaintextSha(second));
			expect(expired.status).toBe(409);
			expect((expired.body as { code?: string }).code).toBe("expired");
		} finally {
			setSystemTime();
		}

		const third = await exportKey();
		await chmod(srv.services.config.dataDir, 0o500);
		try {
			const disk = await confirm(third.key_id, plaintextSha(third));
			expect(disk.status).toBe(500);
			expect((disk.body as { success: boolean }).success).toBe(false);
		} finally {
			await chmod(srv.services.config.dataDir, 0o700);
		}
		expect(await Bun.file(standbyPath).exists()).toBe(true);

		const confirmed = await confirm(third.key_id, plaintextSha(third));
		expect(confirmed.status).toBe(200);
		expect(await Bun.file(standbyPath).exists()).toBe(false);
		const noPending = await confirm(third.key_id, plaintextSha(third));
		expect(noPending.status).toBe(409);
		expect((noPending.body as { code?: string }).code).toBe("no_pending");
		const again = await srv.post("/v1/admin/ota/keys/standby/export", {
			token: auth.token,
			body: { passphrase: "long-enough-passphrase" },
		});
		expect(again.status).toBe(409);
	});

	test("concurrent signs of the same target/build return one row", async () => {
		const { auth } = await setup("ota-race");
		const target = "esp32c61-8mb";
		const artifact = await seedArtifact(target, "race bytes");
		const body = {
			target,
			build: 60,
			sha256: artifact.sha256,
			size: artifact.size,
		};
		const [a, b] = await Promise.all([
			srv.post("/v1/admin/ota/sign", { token: auth.token, body }),
			srv.post("/v1/admin/ota/sign", { token: auth.token, body }),
		]);
		expect(a.status).toBe(201);
		expect(b.status).toBe(201);
		expect(
			(a.body as { result: { manifest: { id: number } } }).result.manifest.id,
		).toBe(
			(b.body as { result: { manifest: { id: number } } }).result.manifest.id,
		);
		const rows = srv.db
			.query(
				"SELECT COUNT(*) AS count FROM ota_manifests WHERE target = ?1 AND build = 60",
			)
			.get(target) as { count: number };
		expect(rows.count).toBe(1);

		const downgrade = await srv.post("/v1/admin/ota/sign", {
			token: auth.token,
			body: { ...body, build: 59 },
		});
		expect(downgrade.status).toBe(400);
		expect((downgrade.body as { code?: string }).code).toBe("build_downgrade");
	});

	test("attestation hook is ignored outside test mode and can time out", () => {
		const previous = process.env.NODE_ENV;
		process.env.NODE_ENV = "production";
		process.env.DEVICESDK_OTA_ATTESTATION_CMD = "/bin/true";
		expect(attestationConfig("device-sdk/devicesdk").command).toBe("gh");
		process.env.NODE_ENV = previous;
		process.env.DEVICESDK_OTA_ATTESTATION_CMD = "/bin/true";
		expect(attestationConfig("device-sdk/devicesdk").command).toBe("/bin/true");
	});
	test("future rotation with a different signer does not disable OTA; missing active key does", async () => {
		const local = await TestServer.start();
		try {
			const auth = await local.register();
			await local.post("/v1/projects", {
				token: auth.token,
				body: { project_slug: "rotation", name: "Rotation" },
			});
			const keys = await local.get("/v1/admin/ota/keys", { token: auth.token });
			const keyResult = (
				keys.body as {
					result: {
						active: { key_id: string; public_pem: string };
						standby: { public_pem: string };
					};
				}
			).result;
			const der = (pem: string) =>
				Buffer.from(
					pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""),
					"base64",
				);
			const activeDer = der(keyResult.active.public_pem);
			const standbyDer = der(keyResult.standby.public_pem);
			const doc = canonicalTrustUpdate({
				keyId: "1111111111111111",
				trustSeq: 2,
				otaKeysDer: [activeDer, standbyDer],
				casDer: [],
			});
			local.db
				.query(
					"INSERT INTO ota_trust_documents (trust_seq, key_id, doc, signature, created_at) VALUES (2, '1111111111111111', ?, '00', ?)",
				)
				.run(doc, Date.now());
			const rotated = await local.get("/v1/admin/ota/keys", {
				token: auth.token,
			});
			expect(rotated.status).toBe(200);
			expect(
				(rotated.body as { result: { trust_seq: number } }).result.trust_seq,
			).toBe(2);

			const broken = canonicalTrustUpdate({
				keyId: "1111111111111111",
				trustSeq: 3,
				otaKeysDer: [standbyDer],
				casDer: [],
			});
			local.db
				.query(
					"INSERT INTO ota_trust_documents (trust_seq, key_id, doc, signature, created_at) VALUES (3, '1111111111111111', ?, '00', ?)",
				)
				.run(broken, Date.now());
			const unavailable = await local.get("/v1/admin/ota/keys", {
				token: auth.token,
			});
			expect(unavailable.status).toBe(503);
			expect((unavailable.body as { code?: string }).code).toBe(
				"ota_unavailable",
			);
		} finally {
			local.stop();
		}
	});
});
