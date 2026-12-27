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
import { verifyFirmwareAttestation } from "../../src/foundation/otaAttestation";
import {
	canonicalOtaManifest,
	canonicalTrustUpdate,
} from "../../src/foundation/otaCanonical";
import { derEcdsaToRaw } from "../../src/foundation/otaCrypto";
import { TestServer, type TestUser } from "../harness";

let srv: TestServer;
/** The oldest account, so the owner of the server. */
let owner: TestUser;

beforeAll(async () => {
	process.env.DEVICESDK_OTA_ATTESTATION_CMD = "/bin/true";
	srv = await TestServer.start();
	owner = await srv.register();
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
			token: owner.token,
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
		const denied = await srv.post("/v1/admin/ota/keys/standby/export", {
			token: (await srv.register()).token,
			body: { passphrase: "long-enough-passphrase" },
		});
		expect(denied.status).toBe(403);
		expect((denied.body as { code?: string }).code).toBe("server_owner_only");
		const auth = owner;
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

	test("attestation hook is ignored outside test mode", async () => {
		const previous = process.env.NODE_ENV;
		process.env.NODE_ENV = "production";
		try {
			await expect(
				verifyFirmwareAttestation(
					{ repo: "o/r", sha256: "a".repeat(64), cacheDir: "/nonexistent" },
					{ fetch: async () => new Response("", { status: 404 }) },
				),
			).rejects.toThrow("no attestation was published");
		} finally {
			process.env.NODE_ENV = previous;
		}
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

describe("OTA attempts: download, results and recovery", () => {
	async function offerOta(slug: string, build: number, runningBuild: number) {
		const scaf = await setup(slug);
		const target = "esp32c61-8mb";
		const artifact = await seedArtifact(target, `bytes-${slug}`);
		const signed = await srv.post("/v1/admin/ota/sign", {
			token: scaf.auth.token,
			body: {
				target,
				build,
				sha256: artifact.sha256,
				size: artifact.size,
			},
		});
		expect(signed.status).toBe(201);
		const deployed = await srv.put(`/v1/projects/${slug}/devices/c61/script`, {
			token: scaf.auth.token,
			body: {
				script: "export class Entry { async onDeviceConnect() {} }",
				entrypoint: "Entry",
			},
		});
		expect(deployed.status).toBe(201);
		const device = await srv.connectDevice(scaf.auth.token, slug, "c61");
		device.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: runningBuild,
			firmwareVersion: `0.3.3+${String(runningBuild).padStart(10, "0")}`,
			deviceType: "esp32c61",
		});
		await Bun.sleep(100);
		const plan = await srv.post(`/v1/projects/${slug}/devices/c61/ota`, {
			token: scaf.auth.token,
			body: { confirm: true },
		});
		expect(plan.status).toBe(200);
		await device.nextCommand();
		const row = srv.db
			.query(
				"SELECT a.* FROM ota_attempts a JOIN devices d ON d.id = a.device_id JOIN projects p ON p.id = d.project_id WHERE p.project_slug = ?1 ORDER BY a.id DESC LIMIT 1",
			)
			.get(slug) as {
			id: number;
			build: number;
			nonce: string;
			status: string;
			requests: number;
		};
		return { setup: scaf, device, row, slug };
	}

	async function deviceToken(slug: string, token: string, device = "c61") {
		const res = await srv.post(`/v1/projects/${slug}/devices/${device}/token`, {
			token,
		});
		expect(res.status).toBe(200);
		return (res.body as { result: { token: string } }).result.token;
	}

	test("download needs the device token, a matching nonce and its retry cap", async () => {
		const { setup, row } = await offerOta("ota-dl", 70, 69);
		const token = await deviceToken("ota-dl", setup.auth.token);
		const path = "/v1/projects/ota-dl/devices/c61/ota/70";
		const missing = await srv.get(path, { token });
		expect(missing.status).toBe(400);
		expect((missing.body as { code?: string }).code).toBe("ota_nonce");
		const wrong = await srv.get(path, {
			token,
			headers: { "x-ota-nonce": "a".repeat(32) },
		});
		expect(wrong.status).toBe(404);
		const other = await srv.post("/v1/projects/ota-dl/devices", {
			token: setup.auth.token,
			body: { device_id: "c3" },
		});
		expect(other.status).toBe(201);
		const otherToken = await deviceToken("ota-dl", setup.auth.token, "c3");
		const mismatched = await srv.get(path, {
			token: otherToken,
			headers: { "x-ota-nonce": row.nonce },
		});
		expect(mismatched.status).toBe(403);
		expect((mismatched.body as { code?: string }).code).toBe(
			"device_token_scope",
		);

		for (let i = 0; i < 5; i++) {
			const res = await srv.get(path, {
				token,
				headers: { "x-ota-nonce": row.nonce },
			});
			expect(res.status).toBe(200);
			expect(res.headers.get("cache-control")).toBe("no-store");
		}
		const capped = await srv.get(path, {
			token,
			headers: { "x-ota-nonce": row.nonce },
		});
		expect(capped.status).toBe(409);
		expect((capped.body as { code?: string }).code).toBe("ota_download_limit");
		const status = srv.db
			.query("SELECT status, requests FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string; requests: number };
		expect(status).toEqual({ status: "downloading", requests: 5 });

		srv.db
			.query("UPDATE ota_attempts SET status = 'failed' WHERE id = ?1")
			.run(row.id);
		const closed = await srv.get(path, {
			token,
			headers: { "x-ota-nonce": row.nonce },
		});
		expect(closed.status).toBe(409);
		expect((closed.body as { code?: string }).code).toBe(
			"ota_not_downloadable",
		);
	});

	test("ota_result must match the nonce and failure codes are truncated", async () => {
		const { device, row } = await offerOta("ota-result", 80, 79);
		device.send({
			type: "ota_result",
			payload: { ok: false, code: "wrong", build: 79, nonce: "b".repeat(32) },
		});
		await Bun.sleep(80);
		const status = srv.db
			.query("SELECT status FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string };
		expect(status.status).toBe("offered");

		device.send({
			type: "ota_result",
			payload: {
				ok: false,
				code: "f".repeat(100),
				build: 80,
				nonce: row.nonce,
			},
		});
		await Bun.sleep(80);
		const failed = srv.db
			.query("SELECT status, result_code FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string; result_code: string };
		expect(failed.status).toBe("failed");
		expect(failed.result_code).toBe("f".repeat(64));
	});

	test("rollback is inferred only after the download started", async () => {
		const { setup, device, row, slug } = await offerOta("ota-rb", 90, 89);
		const token = await deviceToken(slug, setup.auth.token);
		const downloaded = await srv.get(
			`/v1/projects/${slug}/devices/c61/ota/90`,
			{ token, headers: { "x-ota-nonce": row.nonce } },
		);
		expect(downloaded.status).toBe(200);
		srv.db
			.query("UPDATE ota_attempts SET updated_at = ?1 WHERE id = ?2")
			.run(Date.now() - 120_000, row.id);
		await device.close();
		const reconnected = await srv.connectDevice(token, slug, "c61");
		reconnected.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 89,
			deviceType: "esp32c61",
		});
		await Bun.sleep(120);
		const status = srv.db
			.query("SELECT status, result_code FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string; result_code: string };
		expect(status.status).toBe("rolled_back");
		expect(status.result_code).toBe("rollback_detected");
		await reconnected.close();
	});

	test("a spurious old-build handshake during a fresh download does not infer a rollback", async () => {
		const { setup, row, slug } = await offerOta("ota-spurious", 91, 90);
		const token = await deviceToken(slug, setup.auth.token);
		const downloaded = await srv.get(
			`/v1/projects/${slug}/devices/c61/ota/91`,
			{ token, headers: { "x-ota-nonce": row.nonce } },
		);
		expect(downloaded.status).toBe(200);
		const reconnected = await srv.connectDevice(token, slug, "c61");
		reconnected.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 90,
			firmwareVersion: "0.3.3+0000000090",
			deviceType: "esp32c61",
		});
		await Bun.sleep(120);
		let state = srv.db
			.query("SELECT status, result_code FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string; result_code: string | null };
		expect(state).toEqual({ status: "downloading", result_code: null });
		// Same protection for verifying inside the quiet window.
		srv.db
			.query(
				"UPDATE ota_attempts SET status = 'verifying', updated_at = ?1 WHERE id = ?2",
			)
			.run(Date.now(), row.id);
		reconnected.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 90,
			firmwareVersion: "0.3.3+0000000090",
			deviceType: "esp32c61",
		});
		await Bun.sleep(120);
		state = srv.db
			.query("SELECT status, result_code FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string; result_code: string | null };
		expect(state).toEqual({ status: "verifying", result_code: null });
		await reconnected.close();
	});

	test("stale downloading and verifying attempts are cleaned up as rolled_back", async () => {
		const downloading = await offerOta("ota-rb-dl", 92, 91);
		const dlToken = await deviceToken(
			"ota-rb-dl",
			downloading.setup.auth.token,
		);
		const dl = await srv.get("/v1/projects/ota-rb-dl/devices/c61/ota/92", {
			token: dlToken,
			headers: { "x-ota-nonce": downloading.row.nonce },
		});
		expect(dl.status).toBe(200);
		srv.db
			.query("UPDATE ota_attempts SET updated_at = ?1 WHERE id = ?2")
			.run(Date.now() - 15_000, downloading.row.id);
		const dlDevice = await srv.connectDevice(dlToken, "ota-rb-dl", "c61");
		dlDevice.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 91,
			firmwareVersion: "0.3.3+0000000091",
			deviceType: "esp32c61",
		});
		await Bun.sleep(120);
		let state = srv.db
			.query("SELECT status, result_code FROM ota_attempts WHERE id = ?1")
			.get(downloading.row.id) as {
			status: string;
			result_code: string | null;
		};
		expect(state).toEqual({
			status: "rolled_back",
			result_code: "rollback_detected",
		});
		await dlDevice.close();

		const verifying = await offerOta("ota-rb-verify", 93, 92);
		const verifyToken = await deviceToken(
			"ota-rb-verify",
			verifying.setup.auth.token,
		);
		srv.db
			.query(
				"UPDATE ota_attempts SET status = 'verifying', updated_at = ?1 WHERE id = ?2",
			)
			.run(Date.now() - 15_000, verifying.row.id);
		const verifyDevice = await srv.connectDevice(
			verifyToken,
			"ota-rb-verify",
			"c61",
		);
		verifyDevice.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 92,
			firmwareVersion: "0.3.3+0000000092",
			deviceType: "esp32c61",
		});
		await Bun.sleep(120);
		state = srv.db
			.query("SELECT status, result_code FROM ota_attempts WHERE id = ?1")
			.get(verifying.row.id) as {
			status: string;
			result_code: string | null;
		};
		expect(state).toEqual({
			status: "rolled_back",
			result_code: "rollback_detected",
		});
		await verifyDevice.close();
	});

	test("a real ota_result overrides an inferred rollback", async () => {
		const { setup, row, slug } = await offerOta("ota-rb-result", 94, 93);
		const token = await deviceToken(slug, setup.auth.token);
		const downloaded = await srv.get(
			`/v1/projects/${slug}/devices/c61/ota/94`,
			{ token, headers: { "x-ota-nonce": row.nonce } },
		);
		expect(downloaded.status).toBe(200);
		srv.db
			.query("UPDATE ota_attempts SET updated_at = ?1 WHERE id = ?2")
			.run(Date.now() - 15_000, row.id);
		const device = await srv.connectDevice(token, slug, "c61");
		device.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 93,
			firmwareVersion: "0.3.3+0000000093",
			deviceType: "esp32c61",
		});
		await Bun.sleep(120);
		let state = srv.db
			.query("SELECT status, result_code FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string; result_code: string | null };
		expect(state).toEqual({
			status: "rolled_back",
			result_code: "rollback_detected",
		});
		device.send({
			type: "ota_result",
			payload: { ok: true, build: 94, nonce: row.nonce },
		});
		await Bun.sleep(120);
		state = srv.db
			.query("SELECT status, result_code FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string; result_code: string | null };
		expect(state).toEqual({ status: "committed", result_code: null });
		await device.close();
	});

	test("a rolled_back attempt revives on target-build reconnect within the TTL", async () => {
		const { setup, row, slug } = await offerOta("ota-revive", 96, 95);
		const token = await deviceToken(slug, setup.auth.token);
		const downloaded = await srv.get(
			`/v1/projects/${slug}/devices/c61/ota/96`,
			{ token, headers: { "x-ota-nonce": row.nonce } },
		);
		expect(downloaded.status).toBe(200);
		srv.db
			.query("UPDATE ota_attempts SET updated_at = ?1 WHERE id = ?2")
			.run(Date.now() - 15_000, row.id);
		const oldDevice = await srv.connectDevice(token, slug, "c61");
		oldDevice.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 95,
			firmwareVersion: "0.3.3+0000000095",
			deviceType: "esp32c61",
		});
		await Bun.sleep(120);
		await oldDevice.close();
		let state = srv.db
			.query("SELECT status, result_code FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string; result_code: string | null };
		expect(state).toEqual({
			status: "rolled_back",
			result_code: "rollback_detected",
		});
		const revived = await srv.connectDevice(token, slug, "c61");
		revived.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 96,
			firmwareVersion: "0.3.3+0000000096",
			deviceType: "esp32c61",
		});
		const commit = await revived.nextCommand();
		expect(commit.type).toBe("ota_commit");
		expect(commit.payload).toEqual({ build: 96, nonce: row.nonce });
		state = srv.db
			.query("SELECT status, result_code FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string; result_code: string | null };
		expect(state).toEqual({ status: "verifying", result_code: null });
		revived.send({
			type: "ota_result",
			payload: { ok: true, build: 96, nonce: row.nonce },
		});
		await Bun.sleep(120);
		state = srv.db
			.query("SELECT status, result_code FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string; result_code: string | null };
		expect(state).toEqual({ status: "committed", result_code: null });
		await revived.close();

		// Outside the TTL a rolled-back attempt is not revived.
		const expired = await offerOta("ota-revive-ttl", 98, 97);
		const expiredToken = await deviceToken(
			"ota-revive-ttl",
			expired.setup.auth.token,
		);
		srv.db
			.query(
				"UPDATE ota_attempts SET status = 'rolled_back', result_code = 'rollback_detected', created_at = ?1, updated_at = ?1 WHERE id = ?2",
			)
			.run(Date.now() - 16 * 60 * 1000, expired.row.id);
		const late = await srv.connectDevice(expiredToken, "ota-revive-ttl", "c61");
		late.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 98,
			firmwareVersion: "0.3.3+0000000098",
			deviceType: "esp32c61",
		});
		await Bun.sleep(120);
		const still = srv.db
			.query("SELECT status FROM ota_attempts WHERE id = ?1")
			.get(expired.row.id) as { status: string };
		expect(still.status).toBe("rolled_back");
		await late.close();
	});

	test("another device cannot revive a rolled_back attempt", async () => {
		const { setup, row, slug } = await offerOta("ota-revive-other", 99, 98);
		const token = await deviceToken(slug, setup.auth.token);
		const downloaded = await srv.get(
			`/v1/projects/${slug}/devices/c61/ota/99`,
			{ token, headers: { "x-ota-nonce": row.nonce } },
		);
		expect(downloaded.status).toBe(200);
		srv.db
			.query("UPDATE ota_attempts SET updated_at = ?1 WHERE id = ?2")
			.run(Date.now() - 15_000, row.id);
		const oldDevice = await srv.connectDevice(token, slug, "c61");
		oldDevice.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 98,
			firmwareVersion: "0.3.3+0000000098",
			deviceType: "esp32c61",
		});
		await Bun.sleep(120);
		await oldDevice.close();
		let state = srv.db
			.query("SELECT status FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string };
		expect(state.status).toBe("rolled_back");

		const other = await srv.post(`/v1/projects/${slug}/devices`, {
			token: setup.auth.token,
			body: { device_id: "c3" },
		});
		expect(other.status).toBe(201);
		const otherScript = await srv.put(
			`/v1/projects/${slug}/devices/c3/script`,
			{
				token: setup.auth.token,
				body: {
					script: "export class Entry { async onDeviceConnect() {} }",
					entrypoint: "Entry",
				},
			},
		);
		expect(otherScript.status).toBe(201);
		const otherTokenRes = await srv.post(
			`/v1/projects/${slug}/devices/c3/token`,
			{ token: setup.auth.token },
		);
		expect(otherTokenRes.status).toBe(200);
		const otherToken = (otherTokenRes.body as { result: { token: string } })
			.result.token;
		const otherDevice = await srv.connectDevice(otherToken, slug, "c3");
		otherDevice.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 99,
			firmwareVersion: "0.3.3+0000000099",
			deviceType: "esp32c61",
		});
		await Bun.sleep(120);
		state = srv.db
			.query("SELECT status FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string };
		expect(state.status).toBe("rolled_back");
		await otherDevice.close();
	});

	test("a fresh offer survives a handshake race and an old offered attempt is cleared", async () => {
		const { setup, device, row, slug } = await offerOta("ota-grace", 105, 104);
		// A device_connected frame a few ms after the offer (same connection)
		// must not discard the fresh attempt.
		device.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 104,
			deviceType: "esp32c61",
		});
		await Bun.sleep(80);
		const fresh = srv.db
			.query("SELECT status FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string };
		expect(fresh.status).toBe("offered");
		// An old offered attempt on an older build is cleared so it cannot
		// block a new offer for the 15-minute TTL.
		srv.db
			.query("UPDATE ota_attempts SET updated_at = ?1 WHERE id = ?2")
			.run(Date.now() - 5_000, row.id);
		device.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 104,
			deviceType: "esp32c61",
		});
		await Bun.sleep(120);
		const stale = srv.db
			.query("SELECT status, result_code FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string; result_code: string };
		expect(stale.status).toBe("failed");
		expect(stale.result_code).toBe("offer_lost");
		await device.close();
	});

	test("a manual flash to the offered build commits instead of sticking", async () => {
		const { setup, device, row, slug } = await offerOta("ota-manual", 150, 149);
		const token = await deviceToken(slug, setup.auth.token);
		await device.close();
		const flashed = await srv.connectDevice(token, slug, "c61");
		flashed.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 150,
			firmwareVersion: "0.3.3+0000000150",
			deviceType: "esp32c61",
		});
		await Bun.sleep(120);
		const state = srv.db
			.query("SELECT status FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string };
		expect(state.status).toBe("committed");
		await flashed.close();

		const stuck = await offerOta("ota-stuck", 160, 159);
		const stuckToken = await deviceToken("ota-stuck", stuck.setup.auth.token);
		await stuck.device.close();
		srv.db
			.query("UPDATE ota_attempts SET status = 'downloading' WHERE id = ?1")
			.run(stuck.row.id);
		const first = await srv.connectDevice(stuckToken, "ota-stuck", "c61");
		first.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 160,
			firmwareVersion: "0.3.3+0000000160",
			deviceType: "esp32c61",
		});
		const commit = await first.nextCommand();
		expect(commit.type).toBe("ota_commit");
		let state2 = srv.db
			.query("SELECT status FROM ota_attempts WHERE id = ?1")
			.get(stuck.row.id) as { status: string };
		expect(state2.status).toBe("verifying");
		await first.close();
		const second = await srv.connectDevice(stuckToken, "ota-stuck", "c61");
		second.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 160,
			firmwareVersion: "0.3.3+0000000160",
			deviceType: "esp32c61",
		});
		await Bun.sleep(120);
		state2 = srv.db
			.query("SELECT status FROM ota_attempts WHERE id = ?1")
			.get(stuck.row.id) as { status: string };
		expect(state2.status).toBe("committed");
		await second.close();
	});

	test("an equal-build refusal overrides the manual-flash superseded commit", async () => {
		const { setup, device, row, slug } = await offerOta("ota-equal", 165, 164);
		const token = await deviceToken(slug, setup.auth.token);
		await device.close();
		const flashed = await srv.connectDevice(token, slug, "c61");
		flashed.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 165,
			firmwareVersion: "0.3.3+0000000165",
			deviceType: "esp32c61",
		});
		flashed.send({
			type: "ota_result",
			payload: {
				ok: false,
				code: "manifest_invalid",
				build: 165,
				nonce: row.nonce,
			},
		});
		await Bun.sleep(150);
		const state = srv.db
			.query("SELECT status, result_code FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string; result_code: string };
		expect(state).toEqual({
			status: "failed",
			result_code: "manifest_invalid",
		});
		await flashed.close();
	});

	test("the 15-minute TTL is enforced by the download route", async () => {
		const { setup, row, slug } = await offerOta("ota-dl-ttl", 166, 165);
		const token = await deviceToken(slug, setup.auth.token);
		srv.db
			.query("UPDATE ota_attempts SET created_at = ?1 WHERE id = ?2")
			.run(Date.now() - 16 * 60 * 1000, row.id);
		const res = await srv.get(`/v1/projects/${slug}/devices/c61/ota/166`, {
			token,
			headers: { "x-ota-nonce": row.nonce },
		});
		expect(res.status).toBe(409);
		expect((res.body as { code?: string }).code).toBe("ota_expired");
		const state = srv.db
			.query("SELECT status, result_code FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string; result_code: string };
		expect(state).toEqual({ status: "failed", result_code: "timeout" });
	});

	test("two concurrent offers return one 200 and one 409 ota_in_progress", async () => {
		const { setup, slug } = await offerOta("ota-race-offer", 168, 167);
		srv.db
			.query(
				"UPDATE ota_attempts SET status = 'failed', result_code = 'race_setup' WHERE STATUS IN ('offered','downloading','verifying')",
			)
			.run();
		const [a, b] = await Promise.all([
			srv.post(`/v1/projects/${slug}/devices/c61/ota`, {
				token: setup.auth.token,
				body: { confirm: true },
			}),
			srv.post(`/v1/projects/${slug}/devices/c61/ota`, {
				token: setup.auth.token,
				body: { confirm: true },
			}),
		]);
		const statuses = [a.status, b.status].sort((x, y) => x - y);
		expect(statuses).toEqual([200, 409]);
		const conflict = a.status === 409 ? a : b;
		expect((conflict.body as { code?: string }).code).toBe("ota_in_progress");
		const count = srv.db
			.query(
				"SELECT COUNT(*) AS n FROM ota_attempts a JOIN devices d ON d.id = a.device_id JOIN projects p ON p.id = d.project_id WHERE p.project_slug = ?1 AND a.status IN ('offered','downloading','verifying')",
			)
			.get(slug) as { n: number };
		expect(count.n).toBe(1);
	});

	test("expired attempts are failed by the TTL and the partial index is unique", async () => {
		const { setup, row, slug } = await offerOta("ota-ttl", 170, 169);
		srv.db
			.query("UPDATE ota_attempts SET created_at = ?1 WHERE id = ?2")
			.run(Date.now() - 16 * 60 * 1000, row.id);
		const again = await srv.post(`/v1/projects/${slug}/devices/c61/ota`, {
			token: setup.auth.token,
			body: { confirm: true },
		});
		expect(again.status).toBe(200);
		const expired = srv.db
			.query("SELECT status, result_code FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string; result_code: string };
		expect(expired).toEqual({ status: "failed", result_code: "timeout" });

		const active = srv.db
			.query(
				"SELECT id, device_id, target, build, nonce, manifest, signature FROM ota_attempts WHERE id != ?1 AND status IN ('offered','downloading','verifying') ORDER BY id DESC LIMIT 1",
			)
			.get(row.id) as Record<string, string | number>;
		expect(() =>
			srv.db
				.query(
					"INSERT INTO ota_attempts (device_id, target, build, nonce, manifest, signature, status, bytes_served, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'offered', 0, ?7, ?7)",
				)
				.run(
					active.device_id,
					active.target,
					active.build,
					"c".repeat(32),
					active.manifest,
					active.signature,
					Date.now(),
				),
		).toThrow();
	});

	test("OTA routes are rate limited per client and path", async () => {
		const { setup } = await offerOta("ota-rate", 180, 179);
		const token = await deviceToken("ota-rate", setup.auth.token);
		const path = "/v1/projects/ota-rate/devices/c61/ota/180";
		const ip = "203.0.113.77";
		let last = 0;
		for (let i = 0; i < 21; i++) {
			const res = await srv.get(path, {
				token,
				headers: { "x-ota-nonce": "d".repeat(32), "X-Forwarded-For": ip },
			});
			last = res.status;
		}
		expect(last).toBe(429);
	});
});

describe("OTA integrity and result ordering", () => {
	test("a post-integrity corruption is test-only and caught by the device SHA", async () => {
		const scaf = await setup("ota-corrupt");
		const target = "esp32c61-8mb";
		const artifact = await seedArtifact(target, "corrupt bytes");
		expect(
			(
				await srv.post("/v1/admin/ota/sign", {
					token: scaf.auth.token,
					body: {
						target,
						build: 190,
						sha256: artifact.sha256,
						size: artifact.size,
					},
				})
			).status,
		).toBe(201);
		const deployed = await srv.put(
			"/v1/projects/ota-corrupt/devices/c61/script",
			{
				token: scaf.auth.token,
				body: {
					script: "export class Entry { async onDeviceConnect() {} }",
					entrypoint: "Entry",
				},
			},
		);
		expect(deployed.status).toBe(201);
		const device = await srv.connectDevice(
			scaf.auth.token,
			"ota-corrupt",
			"c61",
		);
		device.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 189,
			deviceType: "esp32c61",
		});
		await Bun.sleep(100);
		const plan = await srv.post("/v1/projects/ota-corrupt/devices/c61/ota", {
			token: scaf.auth.token,
			body: { confirm: true },
		});
		expect(plan.status).toBe(200);
		await device.nextCommand();
		const row = srv.db
			.query(
				"SELECT a.* FROM ota_attempts a JOIN devices d ON d.id = a.device_id JOIN projects p ON p.id = d.project_id WHERE p.project_slug = 'ota-corrupt' ORDER BY a.id DESC LIMIT 1",
			)
			.get() as { nonce: string };
		const token = (
			await srv.post("/v1/projects/ota-corrupt/devices/c61/token", {
				token: scaf.auth.token,
			})
		).body as { result: { token: string } };
		const flag = `${srv.services.config.dataDir}/corrupt.flag`;
		await writeFile(flag, "1");
		const previous = process.env.NODE_ENV;
		process.env.DEVICESDK_OTA_CORRUPT_DOWNLOAD_FILE = flag;
		process.env.NODE_ENV = "test";
		const path = `${srv.baseUrl}/v1/projects/ota-corrupt/devices/c61/ota/190`;
		const res = await srv.server.fetch(
			new Request(path, {
				headers: {
					Authorization: `Bearer ${token.result.token}`,
					"x-ota-nonce": row.nonce,
				},
			}),
		);
		expect(res.status).toBe(200);
		const served = new Uint8Array(await res.arrayBuffer());
		const original = new TextEncoder().encode("corrupt bytes");
		expect(served.length).toBe(original.length);
		expect(served[served.length - 1]).not.toBe(original[original.length - 1]);
		process.env.NODE_ENV = "production";
		const clean = await srv.server.fetch(
			new Request(path, {
				headers: {
					Authorization: `Bearer ${token.result.token}`,
					"x-ota-nonce": row.nonce,
				},
			}),
		);
		const intact = new Uint8Array(await clean.arrayBuffer());
		expect(intact).toEqual(original);
		process.env.NODE_ENV = previous;
		delete process.env.DEVICESDK_OTA_CORRUPT_DOWNLOAD_FILE;
		await device.close();
	});

	test("a stale failure does not downgrade a committed attempt", async () => {
		const scaf = await setup("ota-stale");
		const target = "esp32c61-8mb";
		const artifact = await seedArtifact(target, "stale bytes");
		await srv.post("/v1/admin/ota/sign", {
			token: scaf.auth.token,
			body: {
				target,
				build: 200,
				sha256: artifact.sha256,
				size: artifact.size,
			},
		});
		await srv.put("/v1/projects/ota-stale/devices/c61/script", {
			token: scaf.auth.token,
			body: {
				script: "export class Entry { async onDeviceConnect() {} }",
				entrypoint: "Entry",
			},
		});
		const device = await srv.connectDevice(scaf.auth.token, "ota-stale", "c61");
		device.sendConnected({
			capabilities: ["ota"],
			flashSize: 8_388_608,
			buildSeq: 199,
			deviceType: "esp32c61",
		});
		await Bun.sleep(100);
		await srv.post("/v1/projects/ota-stale/devices/c61/ota", {
			token: scaf.auth.token,
			body: { confirm: true },
		});
		await device.nextCommand();
		const row = srv.db
			.query(
				"SELECT a.* FROM ota_attempts a JOIN devices d ON d.id = a.device_id JOIN projects p ON p.id = d.project_id WHERE p.project_slug = 'ota-stale' ORDER BY a.id DESC LIMIT 1",
			)
			.get() as { id: number; nonce: string };
		srv.db
			.query("UPDATE ota_attempts SET status = 'committed' WHERE id = ?1")
			.run(row.id);
		device.send({
			type: "ota_result",
			payload: { ok: false, code: "late", build: 199, nonce: row.nonce },
		});
		await Bun.sleep(100);
		const state = srv.db
			.query("SELECT status FROM ota_attempts WHERE id = ?1")
			.get(row.id) as { status: string };
		expect(state.status).toBe("committed");
		await device.close();
	});
});

describe("project firmware overview and fleet update", () => {
	/** Bytes that start like a real ESP32 app image. */
	function appImage(version: string): Uint8Array {
		const bytes = new Uint8Array(400);
		new DataView(bytes.buffer).setUint32(32, 0xabcd5432, true);
		bytes.set(new TextEncoder().encode(version), 48);
		return bytes;
	}

	type Overview = {
		releases: { target: string; version: string; build: number }[];
		devices: {
			device_id: string;
			state: string;
			firmware_version: string | null;
			update: {
				target: string;
				build: number;
				version: string;
				approved: boolean;
			} | null;
			last_attempt: { status: string; build: number } | null;
		}[];
	};

	test("shows, approves and updates every device that can take the build", async () => {
		const { auth, slug } = await setup("ota-fleet");
		const token = auth.token;
		await srv.services.FIRMWARES.put(
			"esp32c61-8mb-app.bin",
			appImage("1.2.0+0000000300"),
		);
		await srv.services.FIRMWARES.put(
			"esp32c3-4mb-app.bin",
			appImage("1.2.0+0000000300"),
		);
		const sockets = [];
		for (const [id, buildSeq, capabilities] of [
			["c61", 299, ["ota"]],
			["current", 300, ["ota"]],
			["small", 299, ["ota"]],
			["usb-only", 299, ["set_gpio_state"]],
		] as const) {
			if (id !== "c61") {
				await srv.post(`/v1/projects/${slug}/devices`, {
					token,
					body: { device_id: id },
				});
			}
			await srv.put(`/v1/projects/${slug}/devices/${id}/script`, {
				token,
				body: { script: "export class E {}", entrypoint: "E" },
			});
			const socket = await srv.connectDevice(token, slug, id);
			socket.sendConnected({
				capabilities: [...capabilities],
				flashSize: 8_388_608,
				buildSeq,
				firmwareVersion: `1.1.0+0000000${buildSeq}`,
				// The release of the chip counts, not the size of the flash.
				deviceType: id === "small" ? "esp32c3" : "esp32c61",
			});
			sockets.push(socket);
		}
		await srv.post(`/v1/projects/${slug}/devices`, {
			token,
			body: { device_id: "never-seen" },
		});
		await Bun.sleep(100);

		const overview = async () =>
			(
				(await srv.get(`/v1/projects/${slug}/ota`, { token })).body as {
					result: Overview;
				}
			).result;
		const before = await overview();
		expect(before.releases).toEqual([
			{ target: "esp32c3-4mb", version: "1.2.0+0000000300", build: 300 },
			{ target: "esp32c61-8mb", version: "1.2.0+0000000300", build: 300 },
		]);
		expect(before.devices.map((d) => [d.device_id, d.state])).toEqual([
			["c61", "update_available"],
			["current", "up_to_date"],
			["never-seen", "offline"],
			["small", "update_available"],
			["usb-only", "unsupported"],
		]);
		expect(before.devices[3]?.update).toMatchObject({ target: "esp32c3-4mb" });
		expect(before.devices[0]?.update).toEqual({
			target: "esp32c61-8mb",
			build: 300,
			version: "1.2.0+0000000300",
			approved: false,
		});

		// Nothing is signed yet, so nothing is sent.
		const update = (body: unknown) =>
			srv.post(`/v1/projects/${slug}/ota`, { token, body });
		const early = await update({ confirm: true, device_ids: ["c61"] });
		expect(early.body).toMatchObject({
			result: { sent: 0, devices: [{ code: "no_release" }] },
		});

		const signed = await srv.post("/v1/admin/ota/sign", {
			token,
			body: { target: "esp32c61-8mb" },
		});
		expect(signed.status).toBe(201);
		expect(signed.body).toMatchObject({
			result: { manifest: { build: 300, size: 400 } },
		});
		expect((await overview()).devices[0]?.update?.approved).toBe(true);

		expect((await update({})).status).toBe(400);
		expect(
			(await update({ confirm: true, device_ids: ["c61", "nope"] })).status,
		).toBe(404);

		const sent = await update({ confirm: true });
		expect(sent.body).toMatchObject({
			result: {
				sent: 1,
				devices: [
					{ device_id: "c61", sent: true, build: 300 },
					{ device_id: "current", sent: false, code: "no_release" },
					{ device_id: "never-seen", sent: false, code: "device_offline" },
					{ device_id: "small", sent: false, code: "no_release" },
					{ device_id: "usb-only", sent: false, code: "ota_not_supported" },
				],
			},
		});
		expect((await sockets[0]?.nextCommand())?.type).toBe("ota_begin");
		const during = (await overview()).devices[0];
		expect(during?.state).toBe("updating");
		expect(during?.last_attempt).toMatchObject({
			build: 300,
			status: "offered",
		});
		for (const socket of sockets) await socket.close();
	});

	test("signing refuses a build that is not the one inside the image", async () => {
		const { auth } = await setup("ota-mismatch");
		await srv.services.FIRMWARES.put(
			"esp32c61-8mb-app.bin",
			appImage("1.3.0+0000000310"),
		);
		const res = await srv.post("/v1/admin/ota/sign", {
			token: auth.token,
			body: { target: "esp32c61-8mb", build: 311 },
		});
		expect(res.status).toBe(400);
		expect((res.body as { code?: string }).code).toBe("version_build_mismatch");
		const missing = await srv.post("/v1/admin/ota/sign", {
			token: auth.token,
			body: { target: "esp32s2-4mb" },
		});
		expect((missing.body as { code?: string }).code).toBe("artifact_missing");
	});

	test("projects of other users are not visible", async () => {
		const { slug } = await setup("ota-private");
		const other = await srv.register();
		const res = await srv.get(`/v1/projects/${slug}/ota`, {
			token: other.token,
		});
		expect(res.status).toBe(404);
	});
});
