import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { canonicalOtaManifest } from "../../src/foundation/otaCanonical";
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
		expect(result.sent).toBe(false);
		expect(result.current_build).toBe(49);
		expect(result.manifest.build).toBe(50);
		await device.close();
	});
});
