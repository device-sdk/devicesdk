import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalTrustUpdate } from "../../src/foundation/otaCanonical";
import { getOtaKeys } from "../../src/foundation/otaKeys";
import { ensureTlsMaterial } from "../../src/foundation/tlsCerts";
import { trustCrc32 } from "../../src/foundation/trustBlock";
import { TestServer } from "../harness";

// Placeholder ASCII strings copied verbatim from
// src/endpoints/devices/downloadFirmware.ts - the blob must contain all six
// for the patch step to succeed.
const OLD_TOKEN = "e343ecb8036442e093a47718463c1716";
const OLD_SSID = "8d477eda147344f8b9b8d3e3bef7505b";
const OLD_PASS =
	"ebc8394548904aa583916609049d5ea527021de49780437a98915189223dcf8";
const OLD_HOST = "3ed66c2c3ed1474382278f70ba01dc4c";
const OLD_PROJECT_ID = "288f2d2493094af68ab37a96ef73a118";
const OLD_DEVICE_ID = "d09f91a7729141eb8911d7a0f1e1595f";
const OLD_TRANSPORT = "5b0c6f1e9a7d4c3286e1f0a9d8b7c6e5";
const PLACEHOLDERS =
	OLD_TOKEN +
	OLD_SSID +
	OLD_PASS +
	OLD_HOST +
	OLD_PROJECT_ID +
	OLD_DEVICE_ID +
	"DEVICESDK_UNPATCHED_IMG" +
	OLD_TRANSPORT;

const enc = new TextEncoder();
const APP_OFFSET = 0x10000;
const HEADER_SIZE = 24;
const ESP_IMAGE_MAGIC = 0xe9;
const TRUST_BLOCK_SIZE = 4830;
const TRUST_PREFIX = new Uint8Array([0x54, 0x52, 0x53, 0x54, 1, 0, 0, 0]);

/** Append the unpatched TRUST_BLOCK placeholder the real firmware image has. */
function withTrustBlock(bytes: Uint8Array): Uint8Array {
	const out = new Uint8Array(bytes.length + TRUST_BLOCK_SIZE);
	out.set(bytes);
	out.set(TRUST_PREFIX, bytes.length);
	return out;
}

/**
 * A synthetic ESP-IDF merged image whose single segment's data carries the six
 * credential placeholders, so the download endpoint can find + patch them and
 * recalculateEsp32Checksum can still walk the structure.
 */
function buildEsp32Blob(): Uint8Array {
	return buildEsp32BlobAt(APP_OFFSET);
}

function buildEsp32BlobAt(appOffset: number): Uint8Array {
	const payload = enc.encode(PLACEHOLDERS);
	const dataLen = payload.length;
	const imageSize = HEADER_SIZE + 8 + dataLen;
	const alignedSize = Math.ceil((imageSize + 1) / 16) * 16;
	const total = appOffset + alignedSize + 32;
	const bytes = new Uint8Array(total);
	// Partition table with only the app.
	const table = new DataView(bytes.buffer, 0x8000, 32);
	table.setUint16(0, 0x50aa, true);
	table.setUint32(4, appOffset, true);
	bytes[appOffset] = ESP_IMAGE_MAGIC;
	bytes[appOffset + 1] = 1;
	bytes[appOffset + 23] = 1;
	const segOff = appOffset + HEADER_SIZE;
	bytes[segOff + 3] = 0x40;
	bytes[segOff + 4] = dataLen & 0xff;
	bytes[segOff + 5] = (dataLen >> 8) & 0xff;
	bytes[segOff + 6] = (dataLen >> 16) & 0xff;
	bytes[segOff + 7] = (dataLen >> 24) & 0xff;
	bytes.set(payload, segOff + 8);
	return withTrustBlock(bytes);
}

const UF2_BLOCK_SIZE = 512;
const PICO_KEYS_OFFSET = 5000;

/** UF2 with two CA slots and credential placeholders in a later block. */
function buildUf2Blob(offset = 0, updateKeys = true): Uint8Array {
	const data = new Uint8Array(5376);
	data.set(new TextEncoder().encode("PICO-CA0\n"), 0);
	data.set(new TextEncoder().encode("PICO-CA1\n"), 2048);
	if (updateKeys) data.set(enc.encode("PICO-KEYS\n"), PICO_KEYS_OFFSET);
	data.set(enc.encode(PLACEHOLDERS), 4096 + offset);
	const blocks = Math.ceil(data.length / 256);
	const bytes = new Uint8Array(blocks * UF2_BLOCK_SIZE);
	const view = new DataView(bytes.buffer);
	for (let b = 0; b < blocks; b++) {
		const base = b * UF2_BLOCK_SIZE;
		view.setUint32(base, 0x0a324655, true);
		view.setUint32(base + 4, 0x9e5d5157, true);
		view.setUint32(base + 8, 0x00002000, true);
		view.setUint32(base + 12, b * 256, true);
		view.setUint32(base + 16, Math.min(256, data.length - b * 256), true);
		view.setUint32(base + 20, b, true);
		view.setUint32(base + 24, blocks, true);
		view.setUint32(base + 28, 0xe48bff56, true);
		view.setUint32(base + UF2_BLOCK_SIZE - 4, 0x0ab16f30, true);
		bytes.set(data.subarray(b * 256, b * 256 + 256), base + 32);
	}
	return bytes;
}

/** Reconstruct the addressed flash image from UF2 blocks. */
function uf2Data(uf2: Uint8Array): Uint8Array {
	const view = new DataView(uf2.buffer, uf2.byteOffset);
	let high = 0;
	for (let base = 0; base + 512 <= uf2.length; base += 512) {
		const target = view.getUint32(base + 12, true);
		const size = view.getUint32(base + 16, true);
		high = Math.max(high, target + size);
	}
	const data = new Uint8Array(high);
	for (let base = 0; base + 512 <= uf2.length; base += 512) {
		const target = view.getUint32(base + 12, true);
		const size = view.getUint32(base + 16, true);
		data.set(uf2.subarray(base + 32, base + 32 + size), target);
	}
	return data;
}

let srv: TestServer;

beforeAll(async () => {
	srv = await TestServer.start();
});

afterAll(() => srv.stop());

/** Raw fetch so we can read the binary octet-stream body the endpoint returns. */
async function downloadRaw(
	projectSlug: string,
	deviceSlug: string,
	token: string,
	body: Record<string, unknown>,
) {
	const res = await fetch(
		`${srv.baseUrl}/v1/projects/${projectSlug}/devices/${deviceSlug}/firmware`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				"X-Forwarded-For": `10.${rand()}.${rand()}.${rand()}`,
			},
			body: JSON.stringify(body),
		},
	);
	return res;
}

function rand(): number {
	return 1 + Math.floor(Math.random() * 254);
}

describe("firmware download endpoint", () => {
	test("404 when the project does not exist", async () => {
		const auth = await srv.register({
			email: `fw-noproj-${crypto.randomUUID()}@example.com`,
		});
		const res = await srv.post("/v1/projects/nope/devices/whatever/firmware", {
			token: auth.token,
			body: { device_type: "esp32" },
		});
		expect(res.status).toBe(404);
		expect((res.body as { error: string }).error).toMatch(/project not found/i);
	});

	test("404 when the device does not exist under an existing project", async () => {
		const s = await srv.scaffold({ projectSlug: "fw-p1", deviceSlug: "d1" });
		const res = await srv.post("/v1/projects/fw-p1/devices/ghost/firmware", {
			token: s.auth.token,
			body: { device_type: "esp32" },
		});
		expect(res.status).toBe(404);
		expect((res.body as { error: string }).error).toMatch(/device not found/i);
	});

	test("FIRMWARE_NOT_PUBLISHED when the device_type blob is not seeded", async () => {
		const s = await srv.scaffold({ projectSlug: "fw-p2", deviceSlug: "d2" });
		// esp32c3 is never seeded in this suite.
		const res = await srv.post("/v1/projects/fw-p2/devices/d2/firmware", {
			token: s.auth.token,
			body: { device_type: "esp32c3" },
		});
		expect(res.status).toBe(404);
		expect((res.body as { code: string }).code).toBe("FIRMWARE_NOT_PUBLISHED");
		expect((res.body as { device_type: string }).device_type).toBe("esp32c3");
	});

	test("esp32 success: patches placeholders, recomputes checksum, rotates token", async () => {
		const s = await srv.scaffold({ projectSlug: "fw-esp", deviceSlug: "de" });
		const seed = buildEsp32Blob();
		await srv.services.FIRMWARES.put("esp32-client.bin", seed);

		const res = await downloadRaw("fw-esp", "de", s.auth.token, {
			device_type: "esp32",
		});
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("application/octet-stream");
		// Only a legacy cache entry exists, so the legacy (4 MB factory) name is
		// served; the sized name is used when the sized asset exists.
		expect(res.headers.get("content-disposition")).toBe(
			'attachment; filename="esp32-client.bin"',
		);

		const out = new Uint8Array(await res.arrayBuffer());
		expect(out.length).toBe(seed.length);
		// Patched: at minimum the rotated token bytes differ from the seed.
		expect([...out]).not.toEqual([...seed]);

		// The old placeholder token strings must be gone (patched out).
		const text = new TextDecoder("latin1").decode(out);
		expect(text).not.toContain(OLD_TOKEN);
		expect(text).not.toContain(OLD_PROJECT_ID);

		// TRUST_BLOCK was neutralised and its CRC fixed; no stale state remains.
		const blockAt = out.length - TRUST_BLOCK_SIZE;
		expect([...out.subarray(blockAt, blockAt + 8)]).toEqual([
			0x54, 0x52, 0x53, 0x54, 1, 0, 0, 0,
		]);
		expect(out[blockAt + 12]).toBe(2); // active + standby key slots
		expect(out[blockAt + 13]).toBe(2); // active + standby CA slots (P4)
		const crcView = new DataView(out.buffer, out.byteOffset);
		expect(crcView.getUint32(blockAt + 8, true)).toBeGreaterThanOrEqual(1);
		let cursor = blockAt + 16;
		const nKeys = out[blockAt + 12];
		const nCas = out[blockAt + 13];
		for (let i = 0; i < nKeys + nCas; i++) {
			const len = out[cursor] | (out[cursor + 1] << 8);
			cursor += 2 + len;
		}
		expect(crcView.getUint32(cursor, true)).toBe(
			trustCrc32(out.subarray(blockAt, cursor)),
		);

		// Token rotation: exactly one managed token row for this device.
		// Description is keyed by project+device UUIDs, not the device slug.
		const desc = `${s.projectId}:${s.deviceId} authentication token`;
		const rows = srv.db
			.query(
				"SELECT id, managed FROM tokens WHERE user_id = ? AND description = ? AND managed = 1",
			)
			.all(s.auth.user.id, desc) as Array<{
			id: string;
		}>;
		expect(rows.length).toBe(1);
	});

	test("second esp32 download rotates the managed token (old row replaced)", async () => {
		const s = await srv.scaffold({ projectSlug: "fw-rot", deviceSlug: "dr" });
		await srv.services.FIRMWARES.put("esp32-client.bin", buildEsp32Blob());

		const desc = `${s.projectId}:${s.deviceId} authentication token`;
		const first = await downloadRaw("fw-rot", "dr", s.auth.token, {
			device_type: "esp32",
		});
		expect(first.status).toBe(200);
		const row1 = srv.db
			.query(
				"SELECT id FROM tokens WHERE user_id = ? AND description = ? AND managed = 1",
			)
			.get(s.auth.user.id, desc) as { id: string };
		expect(row1).toBeTruthy();

		const second = await downloadRaw("fw-rot", "dr", s.auth.token, {
			device_type: "esp32",
		});
		expect(second.status).toBe(200);
		const rows = srv.db
			.query(
				"SELECT id FROM tokens WHERE user_id = ? AND description = ? AND managed = 1",
			)
			.all(s.auth.user.id, desc) as Array<{ id: string }>;
		// Still exactly one managed row, and it's a different id (old deleted).
		expect(rows.length).toBe(1);
		expect(rows[0].id).not.toBe(row1.id);
	});

	test("same device slug in two projects keeps distinct tokens; downloading one does not invalidate the other", async () => {
		const auth = await srv.register({
			email: `fw-two-${crypto.randomUUID()}@example.com`,
		});
		const p1 = await srv.post("/v1/projects", {
			token: auth.token,
			body: { project_slug: "fw-iso1", name: "P1" },
		});
		const p2 = await srv.post("/v1/projects", {
			token: auth.token,
			body: { project_slug: "fw-iso2", name: "P2" },
		});
		expect(p1.status).toBe(201);
		expect(p2.status).toBe(201);
		const projectId1 = (p1.body as { result: { id: string } }).result.id;
		const projectId2 = (p2.body as { result: { id: string } }).result.id;
		const d1 = await srv.post("/v1/projects/fw-iso1/devices", {
			token: auth.token,
			body: { device_id: "shared" },
		});
		const d2 = await srv.post("/v1/projects/fw-iso2/devices", {
			token: auth.token,
			body: { device_id: "shared" },
		});
		expect(d1.status).toBe(201);
		expect(d2.status).toBe(201);
		const deviceId1 = (d1.body as { result: { id: string } }).result.id;
		const deviceId2 = (d2.body as { result: { id: string } }).result.id;

		await srv.services.FIRMWARES.put("esp32-client.bin", buildEsp32Blob());
		const first = await downloadRaw("fw-iso1", "shared", auth.token, {
			device_type: "esp32",
		});
		const second = await downloadRaw("fw-iso2", "shared", auth.token, {
			device_type: "esp32",
		});
		expect(first.status).toBe(200);
		expect(second.status).toBe(200);

		// Both managed rows survive - each keyed by its project+device UUIDs.
		const desc1 = `${projectId1}:${deviceId1} authentication token`;
		const desc2 = `${projectId2}:${deviceId2} authentication token`;
		const rows = srv.db
			.query(
				"SELECT id FROM tokens WHERE user_id = ? AND managed = 1 ORDER BY description",
			)
			.all(auth.user.id) as Array<{ id: string }>;
		expect(rows.length).toBe(2);
		const row1 = srv.db
			.query(
				"SELECT id FROM tokens WHERE user_id = ? AND description = ? AND managed = 1",
			)
			.get(auth.user.id, desc1) as { id: string };
		const row2 = srv.db
			.query(
				"SELECT id FROM tokens WHERE user_id = ? AND description = ? AND managed = 1",
			)
			.get(auth.user.id, desc2) as { id: string };
		expect(row1).toBeTruthy();
		expect(row2).toBeTruthy();
		expect(row1.id).not.toBe(row2.id);

		// Re-downloading project 1's firmware must not delete project 2's token.
		const again = await downloadRaw("fw-iso1", "shared", auth.token, {
			device_type: "esp32",
		});
		expect(again.status).toBe(200);
		const after = srv.db
			.query(
				"SELECT id FROM tokens WHERE user_id = ? AND managed = 1 ORDER BY description",
			)
			.all(auth.user.id) as Array<{ id: string }>;
		expect(after.length).toBe(2);
		const row2After = srv.db
			.query(
				"SELECT id FROM tokens WHERE user_id = ? AND description = ? AND managed = 1",
			)
			.get(auth.user.id, desc2) as { id: string };
		expect(row2After.id).toBe(row2.id);
	});

	test("a broken trust document blocks only ESP32 downloads, not Pico", async () => {
		const local = await TestServer.start();
		try {
			const s = await local.scaffold({
				projectSlug: "trust-guard",
				deviceSlug: "d1",
			});
			const keys = await local.get("/v1/admin/ota/keys", {
				token: s.auth.token,
			});
			const result = (
				keys.body as {
					result: {
						active: { public_pem: string };
						standby: { key_id: string; public_pem: string };
					};
				}
			).result;
			const der = (pem: string) =>
				Buffer.from(
					pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""),
					"base64",
				);
			const standbyDer = der(result.standby.public_pem);
			local.db
				.query(
					"INSERT INTO ota_trust_documents (trust_seq, key_id, doc, signature, created_at) VALUES (2, ?1, ?2, '00', ?3)",
				)
				.run(
					result.standby.key_id,
					canonicalTrustUpdate({
						keyId: result.standby.key_id,
						trustSeq: 2,
						otaKeysDer: [standbyDer],
						casDer: [],
					}),
					Date.now(),
				);
			await local.services.FIRMWARES.put(
				"devicesdk-pico-w-client.uf2",
				buildUf2Blob(),
			);
			await local.services.FIRMWARES.put(
				"esp32c61-8mb-client.bin",
				buildEsp32BlobAt(0x20000),
			);
			const download = (body: Record<string, unknown>) =>
				fetch(`${local.baseUrl}/v1/projects/trust-guard/devices/d1/firmware`, {
					method: "POST",
					headers: {
						Authorization: `Bearer ${s.auth.token}`,
						"Content-Type": "application/json",
						"X-Forwarded-For": "10.77.77.77",
					},
					body: JSON.stringify(body),
				});

			const pico = await download({ device_type: "pico-w" });
			expect(pico.status).toBe(200);
			const uf2 = new Uint8Array(await pico.arrayBuffer());
			expect(new DataView(uf2.buffer).getUint32(0, true)).toBe(0x0a324655);
			// Without keys: this board updates over USB only.
			expect(uf2Data(uf2)[PICO_KEYS_OFFSET]).toBe(0);

			const esp = await download({
				device_type: "esp32c61",
				flash_size: 8_388_608,
			});
			expect(esp.status).toBe(503);
			const body = (await esp.json()) as { code?: string };
			expect(body.code).toBe("ota_unavailable");
		} finally {
			local.stop();
		}
	});

	test("ESP32 image without the config marker is refused (no legacy path)", async () => {
		const local = await TestServer.start();
		try {
			const s = await local.scaffold({
				projectSlug: "fw-no-marker",
				deviceSlug: "d1",
			});
			const blob = buildEsp32Blob();
			const markerBytes = enc.encode("DEVICESDK_UNPATCHED_IMG");
			const index = Buffer.from(blob).indexOf(Buffer.from(markerBytes));
			expect(index).toBeGreaterThan(-1);
			blob.fill(0, index, index + markerBytes.length);
			await local.services.FIRMWARES.put("esp32-4mb-client.bin", blob);
			const res = await fetch(
				`${local.baseUrl}/v1/projects/fw-no-marker/devices/d1/firmware`,
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${s.auth.token}`,
						"Content-Type": "application/json",
						"X-Forwarded-For": "10.78.78.78",
					},
					body: JSON.stringify({ device_type: "esp32" }),
				},
			);
			expect(res.status).toBe(400);
			const body = (await res.json()) as { code?: string; error?: string };
			expect(body.code).toBe("firmware_predates_config_marker");
			expect(body.error).toMatch(/predates/);
		} finally {
			local.stop();
		}
	});

	test("legacy Pico UF2 without CA slots is refused with an actionable error", async () => {
		const s = await srv.scaffold({
			projectSlug: "fw-pico-legacy",
			deviceSlug: "dp",
		});
		const bytes = new Uint8Array(512);
		const view = new DataView(bytes.buffer);
		view.setUint32(0, 0x0a324655, true);
		view.setUint32(4, 0x9e5d5157, true);
		view.setUint32(8, 0x00002000, true);
		view.setUint32(12, 0x10000000, true);
		view.setUint32(16, 256, true);
		view.setUint32(28, 0xe48bff56, true);
		view.setUint32(508, 0x0ab16f30, true);
		bytes.set(new TextEncoder().encode(PLACEHOLDERS), 32);
		await srv.services.FIRMWARES.put("devicesdk-pico-w-client.uf2", bytes);
		const res = await downloadRaw("fw-pico-legacy", "dp", s.auth.token, {
			device_type: "pico-w",
		});
		expect(res.status).toBe(400);
		const body = (await res.json()) as { code?: string; error?: string };
		expect(body.code).toBe("uf2_ca_slots");
		expect(body.error).toMatch(/predates pinned-CA slots/);
		expect(body.error).toMatch(/Rebuild/);
	});

	test("pico-w success: validates UF2 structure and returns the patched blob", async () => {
		const s = await srv.scaffold({ projectSlug: "fw-pico", deviceSlug: "dp" });
		const seed = buildUf2Blob();
		await srv.services.FIRMWARES.put("devicesdk-pico-w-client.uf2", seed);

		const res = await downloadRaw("fw-pico", "dp", s.auth.token, {
			device_type: "pico-w",
		});
		expect(res.status).toBe(200);
		expect(res.headers.get("content-disposition")).toBe(
			'attachment; filename="devicesdk-client.uf2"',
		);
		const out = new Uint8Array(await res.arrayBuffer());
		expect(out.length).toBe(seed.length);
		expect([...out]).not.toEqual([...seed]);
		// UF2 magics must be intact (patch only touched the payload region).
		const view = new DataView(out.buffer);
		expect(view.getUint32(0, true)).toBe(0x0a324655);
		expect(view.getUint32(seed.length - 4, true)).toBe(0x0ab16f30);
		const material = await ensureTlsMaterial(srv.services.config.dataDir, {
			hostname: hostname(),
			mdnsHostname: "devicesdk",
		});
		const patchedText = new TextDecoder("latin1").decode(uf2Data(out));
		expect(patchedText).toContain(material.caPem.trim());
		expect(patchedText).toContain(material.standbyCaPem.trim());
		expect(patchedText).not.toContain("DEVICESDK_UNPATCHED_IMG");
		// The board accepts updates with either of the signing keys.
		const keys = await getOtaKeys(srv.services.config.dataDir);
		const slot = uf2Data(out).subarray(PICO_KEYS_OFFSET);
		expect(slot[0]).toBe(2);
		expect(slot[1]).toBe(keys.activeSpkiDer.length);
		expect(slot[2]).toBe(0);
		expect([...slot.subarray(3, 3 + keys.activeSpkiDer.length)]).toEqual([
			...keys.activeSpkiDer,
		]);
		expect(new TextDecoder("latin1").decode(out)).toContain(
			"BEGIN CERTIFICATE",
		);
	});

	test("pico-w: still flashes a release from before updates over the network", async () => {
		const s = await srv.scaffold({ projectSlug: "fw-old", deviceSlug: "dp" });
		await srv.services.FIRMWARES.put(
			"devicesdk-pico-w-client.uf2",
			buildUf2Blob(0, false),
		);
		const res = await downloadRaw("fw-old", "dp", s.auth.token, {
			device_type: "pico-w",
		});
		expect(res.status).toBe(200);
		const data = uf2Data(new Uint8Array(await res.arrayBuffer()));
		expect(data.subarray(PICO_KEYS_OFFSET).every((b) => b === 0)).toBe(true);
	});

	test("pico2-w: accepts the extra first block of an RP2350 image", async () => {
		const s = await srv.scaffold({ projectSlug: "fw-pico2", deviceSlug: "dp" });
		const image = buildUf2Blob();
		// What picotool writes for the RP2350-E10 bug: block 0 of 2, at the end
		// of the flash, with the "absolute" family.
		const extra = image.slice(0, UF2_BLOCK_SIZE);
		const view = new DataView(extra.buffer);
		view.setUint32(8, 0x0000a000, true);
		view.setUint32(12, 0x10ffff00, true);
		view.setUint32(24, 2, true);
		view.setUint32(28, 0xe48bff57, true);
		extra.fill(0xef, 32, 32 + 256);
		await srv.services.FIRMWARES.put(
			"devicesdk-pico2-w-client.uf2",
			Buffer.concat([extra, image]),
		);
		const res = await downloadRaw("fw-pico2", "dp", s.auth.token, {
			device_type: "pico2-w",
		});
		expect(res.status).toBe(200);
		const out = new Uint8Array(await res.arrayBuffer());
		expect([...out.subarray(0, UF2_BLOCK_SIZE)]).toEqual([...extra]);
		expect(
			new TextDecoder("latin1").decode(uf2Data(out.subarray(UF2_BLOCK_SIZE))),
		).toContain("BEGIN CERTIFICATE");
	});

	test("400 (Zod) when the ssid override exceeds the schema's 32-byte cap", async () => {
		const s = await srv.scaffold({ projectSlug: "fw-ssid", deviceSlug: "ds" });
		await srv.services.FIRMWARES.put("esp32-client.bin", buildEsp32Blob());
		// The body schema declares ssid as .max(32), so a 33-char value is
		// rejected at validation (400) before the patch step runs.
		const res = await downloadRaw("fw-ssid", "ds", s.auth.token, {
			device_type: "esp32",
			ssid: "x".repeat(33),
		});
		expect(res.status).toBe(400);
	});

	test("writes how the board connects: WebSocket or MQTT", async () => {
		const s = await srv.scaffold({ projectSlug: "fw-mqtt", deviceSlug: "dm" });
		const download = (body: Record<string, unknown>) =>
			downloadRaw("fw-mqtt", "dm", s.auth.token, body);
		const patched = async (res: Response) => {
			expect(res.status).toBe(200);
			const bytes = new Uint8Array(await res.arrayBuffer());
			const isUf2 = bytes[0] === 0x55;
			return Buffer.from(isUf2 ? uf2Data(bytes) : bytes).toString("latin1");
		};
		const { config, FIRMWARES } = srv.services;
		await FIRMWARES.put("esp32-client.bin", buildEsp32Blob());
		await FIRMWARES.put("devicesdk-pico-w-client.uf2", buildUf2Blob());

		expect(await patched(await download({ device_type: "esp32" }))).toContain(
			"websocket\0",
		);
		const off = await download({ device_type: "esp32", transport: "mqtt" });
		expect(off.status).toBe(400);
		expect(((await off.json()) as { code: string }).code).toBe("mqtt_disabled");

		config.mqttEnabled = true;
		config.mqttPort = 8883;
		try {
			for (const device_type of ["esp32", "pico-w"]) {
				const text = await patched(
					await download({ device_type, transport: "mqtt" }),
				);
				expect(text).toContain("mqtt:8883\0");
				expect(text).not.toContain(OLD_TRANSPORT);
			}
			// A release from before MQTT still works with the WebSocket.
			const old = buildEsp32Blob();
			const at = Buffer.from(old).indexOf(OLD_TRANSPORT);
			old.fill(0, at, at + OLD_TRANSPORT.length);
			await FIRMWARES.put("esp32-client.bin", old);
			expect((await download({ device_type: "esp32" })).status).toBe(200);
			const res = await download({ device_type: "esp32", transport: "mqtt" });
			expect(((await res.json()) as { code: string }).code).toBe(
				"firmware_without_mqtt",
			);
		} finally {
			config.mqttEnabled = false;
			await FIRMWARES.put("esp32-client.bin", buildEsp32Blob());
		}
	});

	test("patches a placeholder at every position across two UF2 blocks", async () => {
		const s = await srv.scaffold({ projectSlug: "fw-split", deviceSlug: "dx" });
		for (let split = 0; split <= OLD_HOST.length; split++) {
			const seed = buildUf2Blob(256 - (PLACEHOLDERS.indexOf(OLD_HOST) + split));
			await srv.services.FIRMWARES.put("devicesdk-pico-w-client.uf2", seed);
			const res = await downloadRaw("fw-split", "dx", s.auth.token, {
				device_type: "pico-w",
				host: "devicesdk.local:8080",
				ssid: "network",
			});
			expect(res.status).toBe(200);
			const text = Buffer.from(
				uf2Data(new Uint8Array(await res.arrayBuffer())),
			).toString("latin1");
			expect(text).toContain(`devicesdk.local:8080${"\0".repeat(12)}fw-split`);
		}
	});

	test("accepts the server URL as host and stores only host:port", async () => {
		const s = await srv.scaffold({ projectSlug: "fw-url", deviceSlug: "du" });
		await srv.services.FIRMWARES.put("esp32-client.bin", buildEsp32Blob());
		const download = (host: string) =>
			downloadRaw("fw-url", "du", s.auth.token, { device_type: "esp32", host });
		for (const host of ["https://box.lan:8080/", "box.lan:8080"]) {
			const res = await download(host);
			expect(res.status).toBe(200);
			const text = Buffer.from(await res.arrayBuffer()).toString("latin1");
			expect(text).toContain("box.lan:8080\0");
			expect(text).not.toContain("https://box");
		}
		expect((await download("box.lan/path")).status).toBe(400);
	});

	test("downloading gives the device a Wi-Fi setup network", async () => {
		const s = await srv.scaffold({ projectSlug: "fw-wifi", deviceSlug: "dw" });
		const path = "/v1/projects/fw-wifi/devices/dw";
		const before = await srv.get(`${path}/wifi-setup`, {
			token: s.auth.token,
		});
		expect(before.status).toBe(404);
		expect((before.body as { code: string }).code).toBe("no_wifi_setup");
		await srv.services.FIRMWARES.put("esp32-client.bin", buildEsp32Blob());
		const download = await downloadRaw("fw-wifi", "dw", s.auth.token, {
			device_type: "esp32",
		});
		expect(download.status).toBe(200);
		const after = await srv.get(`${path}/wifi-setup`, { token: s.auth.token });
		expect(after.status).toBe(200);
		const { result } = after.body as {
			result: { network: string; password: string };
		};
		expect(result.network).toBe("DeviceSDK-dw");
		expect(result.password).toMatch(/^[a-km-z2-9]{10}$/);
		// Not part of the ordinary device document.
		const device = await srv.get(path, { token: s.auth.token });
		expect(JSON.stringify(device.body)).not.toContain(result.password);
	});

	test("400 (padAsciiToLength) when the host override exceeds 32 bytes", async () => {
		const s = await srv.scaffold({ projectSlug: "fw-host", deviceSlug: "dh" });
		await srv.services.FIRMWARES.put("esp32-client.bin", buildEsp32Blob());
		// `host` has no Zod max, but HOST_LENGTH is 32 - so a 40-char host reaches
		// padAsciiToLength, which throws "Hostname too long" -> caught -> 400.
		const res = await srv.post("/v1/projects/fw-host/devices/dh/firmware", {
			token: s.auth.token,
			body: { device_type: "esp32", host: "h".repeat(40) },
		});
		expect(res.status).toBe(400);
		expect((res.body as { error: string }).error).toMatch(/hostname too long/i);
	});

	test("exactly-32-byte ssid is accepted and patched into the blob", async () => {
		const s = await srv.scaffold({
			projectSlug: "fw-ssid2",
			deviceSlug: "ds2",
		});
		await srv.services.FIRMWARES.put("esp32-client.bin", buildEsp32Blob());
		const ssid = "y".repeat(32);
		const res = await downloadRaw("fw-ssid2", "ds2", s.auth.token, {
			device_type: "esp32",
			ssid,
		});
		expect(res.status, await res.clone().text()).toBe(200);
		const out = new Uint8Array(await res.arrayBuffer());
		const text = new TextDecoder("latin1").decode(out);
		expect(text).toContain(ssid);
	});
});

describe("firmware download: flash-size variants", () => {
	test("a C61 with 8 MB gets the OTA layout image and its app offset", async () => {
		const s = await srv.scaffold({ projectSlug: "fw-8mb", deviceSlug: "de8" });
		// An 8 MB merged image carries the app at 0x20000.
		const seed = buildEsp32BlobAt(0x20000);
		await srv.services.FIRMWARES.put("esp32c61-8mb-client.bin", seed);

		const res = await downloadRaw("fw-8mb", "de8", s.auth.token, {
			device_type: "esp32c61",
			flash_size: 8_388_608,
		});
		expect(res.status).toBe(200);
		expect(res.headers.get("content-disposition")).toBe(
			'attachment; filename="esp32c61-8mb-client.bin"',
		);
		const out = new Uint8Array(await res.arrayBuffer());
		const text = new TextDecoder("latin1").decode(out);
		expect(text).not.toContain(OLD_TOKEN);
		expect(out[0x20000]).toBe(ESP_IMAGE_MAGIC);
	});

	test("rejects a flash size that is neither 4 nor 8 MB", async () => {
		const s = await srv.scaffold({ projectSlug: "fw-bad", deviceSlug: "db" });
		const res = await downloadRaw("fw-bad", "db", s.auth.token, {
			device_type: "esp32",
			flash_size: 16_777_216,
		});
		expect(res.status).toBe(400);
	});
});

describe("firmware download: published variants only", () => {
	test("a sized 4 MB asset wins over the legacy name", async () => {
		const s = await srv.scaffold({ projectSlug: "fw-4s", deviceSlug: "ds" });
		await srv.services.FIRMWARES.put("esp32-4mb-client.bin", buildEsp32Blob());
		const res = await downloadRaw("fw-4s", "ds", s.auth.token, {
			device_type: "esp32",
			flash_size: 4_194_304,
		});
		expect(res.status).toBe(200);
		expect(res.headers.get("content-disposition")).toBe(
			'attachment; filename="esp32-4mb-client.bin"',
		);
	});

	test("an unpublished flash size is a clear 400", async () => {
		const s = await srv.scaffold({ projectSlug: "fw-ns", deviceSlug: "dn" });
		for (const [deviceType, flash] of [
			["esp32", 8_388_608],
			["esp32c3", 8_388_608],
			["esp32s3", 8_388_608],
			["esp32c61", 4_194_304],
		] as const) {
			const res = await downloadRaw("fw-ns", "dn", s.auth.token, {
				device_type: deviceType,
				flash_size: flash,
			});
			expect(res.status).toBe(400);
			const body = (await res.json()) as { code?: string };
			expect(body.code).toBe("FLASH_SIZE_NOT_SUPPORTED");
		}
	});

	test("a missing variant is a 404 that names the size", async () => {
		const s = await srv.scaffold({ projectSlug: "fw-mv", deviceSlug: "dm" });
		await srv.services.FIRMWARES.delete("esp32c61-8mb-client.bin");
		const res = await downloadRaw("fw-mv", "dm", s.auth.token, {
			device_type: "esp32c61",
			flash_size: 8_388_608,
		});
		expect(res.status).toBe(404);
		const body = (await res.json()) as { code?: string; flash_size?: string };
		expect(body.code).toBe("FIRMWARE_NOT_PUBLISHED");
		expect(body.flash_size).toBe("8mb");
	});
});

describe("Pico CA slot selection with an operator pin", () => {
	test("pins operator + active server CA with TLS_PINNED_CA_FILE", async () => {
		const operatorDir = await mkdtemp(join(tmpdir(), "dsdk-pico-op-"));
		const operator = await ensureTlsMaterial(operatorDir, {
			hostname: "operator",
			mdnsHostname: "operator",
		});
		const operatorPath = join(operatorDir, "operator-ca.pem");
		await writeFile(operatorPath, operator.caPem, { mode: 0o644 });
		const local = await TestServer.start({
			TLS_PINNED_CA_FILE: operatorPath,
		});
		try {
			const s = await local.scaffold({
				projectSlug: "fw-pico-pin",
				deviceSlug: "dp",
			});
			await local.services.FIRMWARES.put(
				"devicesdk-pico-w-client.uf2",
				buildUf2Blob(),
			);
			const res = await fetch(
				`${local.baseUrl}/v1/projects/fw-pico-pin/devices/dp/firmware`,
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${s.auth.token}`,
						"Content-Type": "application/json",
						"X-Forwarded-For": "10.88.88.88",
					},
					body: JSON.stringify({ device_type: "pico-w" }),
				},
			);
			expect(res.status).toBe(200);
			const out = new Uint8Array(await res.arrayBuffer());
			const material = await ensureTlsMaterial(local.services.config.dataDir, {
				hostname: hostname(),
				mdnsHostname: "devicesdk",
			});
			const text = new TextDecoder("latin1").decode(uf2Data(out));
			expect(text).toContain(operator.caPem.trim());
			expect(text).toContain(material.caPem.trim());
			expect(text).not.toContain(material.standbyCaPem.trim());
		} finally {
			local.stop();
		}
	});

	test("maps an oversized pinned CA to an actionable 400", async () => {
		const dir = await mkdtemp(join(tmpdir(), "dsdk-pico-big-"));
		const keyPath = join(dir, "key.pem");
		const pemPath = join(dir, "big-ca.pem");
		const san = Array.from(
			{ length: 200 },
			(_, i) => `DNS:host-${i}.example.test`,
		).join(",");
		const gen = spawnSync(
			"openssl",
			[
				"req",
				"-x509",
				"-newkey",
				"ec",
				"-pkeyopt",
				"ec_paramgen_curve:P-256",
				"-nodes",
				"-keyout",
				keyPath,
				"-out",
				pemPath,
				"-days",
				"1",
				"-subj",
				"/CN=Big Operator CA",
				"-addext",
				"basicConstraints=critical,CA:TRUE",
				"-addext",
				`subjectAltName=${san}`,
			],
			{ encoding: "utf-8" },
		);
		expect(gen.status).toBe(0);
		const local = await TestServer.start({ TLS_PINNED_CA_FILE: pemPath });
		try {
			const s = await local.scaffold({
				projectSlug: "fw-pico-big",
				deviceSlug: "dp",
			});
			await local.services.FIRMWARES.put(
				"devicesdk-pico-w-client.uf2",
				buildUf2Blob(),
			);
			const res = await fetch(
				`${local.baseUrl}/v1/projects/fw-pico-big/devices/dp/firmware`,
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${s.auth.token}`,
						"Content-Type": "application/json",
						"X-Forwarded-For": "10.89.89.89",
					},
					body: JSON.stringify({ device_type: "pico-w" }),
				},
			);
			expect(res.status).toBe(400);
			const body = (await res.json()) as { code?: string; error?: string };
			expect(body.code).toBe("uf2_ca_slots");
			expect(body.error).toMatch(/exceeds 1536|does not fit/);
		} finally {
			local.stop();
		}
	});
});
