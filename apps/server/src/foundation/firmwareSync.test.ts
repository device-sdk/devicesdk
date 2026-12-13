import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import esp32Manifest from "@devicesdk/firmware-esp32/package.json";
import picoManifest from "@devicesdk/firmware-pico/package.json";
import { FsBlobStore } from "../storage/fsBlobStore";
import { syncFirmware } from "./firmwareSync";

const ESP32_ASSETS = [
	"esp32-4mb-client.bin",
	"esp32-4mb.json",
	"esp32-4mb-client.bin.json",
	"esp32c3-4mb-client.bin",
	"esp32c3-4mb.json",
	"esp32c3-4mb-client.bin.json",
	"esp32c61-8mb-client.bin",
	"esp32c61-8mb.json",
	"esp32c61-8mb-client.bin.json",
	"esp32c61-8mb-app.bin",
	"esp32c61-8mb-app.bin.json",
	"SHA256SUMS",
	"esp32-client.bin",
	"esp32c61-client.bin",
	"esp32c3-client.bin",
];
const PICO_ASSETS = [
	"devicesdk-pico-w-client.uf2",
	"devicesdk-pico2-w-client.uf2",
];
const OK_BODY = new Uint8Array([1, 2, 3]);

const originalFetch = globalThis.fetch;

describe("syncFirmware", () => {
	let dir: string;
	let store: FsBlobStore;
	const logs: string[] = [];
	const fetchMock = mock(() => new Response(OK_BODY));

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "firmware-sync-"));
		store = new FsBlobStore(dir);
		logs.length = 0;
		fetchMock.mockClear();
		globalThis.fetch = fetchMock as unknown as typeof fetch;
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
		rmSync(dir, { recursive: true, force: true });
	});

	test("downloads the pinned release when the store is empty", async () => {
		await syncFirmware(store, (m) => logs.push(m));

		for (const asset of ESP32_ASSETS) {
			expect(fetchMock).toHaveBeenCalledWith(
				`https://github.com/device-sdk/devicesdk/releases/download/firmware-esp32@v${esp32Manifest.version}/${asset}`,
				expect.any(Object),
			);
			expect((await store.get(asset))?.size).toBe(OK_BODY.byteLength);
		}
		for (const asset of PICO_ASSETS) {
			expect(fetchMock).toHaveBeenCalledWith(
				`https://github.com/device-sdk/devicesdk/releases/download/firmware-pico@v${picoManifest.version}/${asset}`,
				expect.any(Object),
			);
			expect((await store.get(asset))?.size).toBe(OK_BODY.byteLength);
		}
		const espMarker = await store.get(".version-esp32");
		const picoMarker = await store.get(".version-pico");
		expect(espMarker).not.toBeNull();
		expect(picoMarker).not.toBeNull();
		expect(await espMarker?.text()).toBe(esp32Manifest.version);
		expect(await picoMarker?.text()).toBe(picoManifest.version);
	});

	test("skips families already at the pinned version", async () => {
		await syncFirmware(store, (m) => logs.push(m));
		const callsAfterFirstSync = fetchMock.mock.calls.length;
		expect(callsAfterFirstSync).toBe(ESP32_ASSETS.length + PICO_ASSETS.length);

		await syncFirmware(store, (m) => logs.push(m));
		expect(fetchMock.mock.calls.length).toBe(callsAfterFirstSync);
		expect(logs.some((m) => m.includes("already synced"))).toBe(true);
	});

	test("re-downloads when the stored version differs", async () => {
		await store.put(".version-esp32", "0.0.0");
		await syncFirmware(store, () => {});

		expect(fetchMock.mock.calls.length).toBe(
			ESP32_ASSETS.length + PICO_ASSETS.length,
		);
		const marker = await store.get(".version-esp32");
		expect(await marker?.text()).toBe(esp32Manifest.version);
	});

	test("uses the configured repo for the download URLs", async () => {
		await syncFirmware(store, () => {}, "acme/devicesdk");

		expect(fetchMock).toHaveBeenCalledWith(
			`https://github.com/acme/devicesdk/releases/download/firmware-esp32@v${esp32Manifest.version}/esp32-client.bin`,
			expect.any(Object),
		);
	});

	test("skips assets a release does not publish (404) but fails on real errors", async () => {
		// 404 for the legacy names: the matrix release has no such assets, and a
		// sync must still succeed with the sized ones.
		globalThis.fetch = mock((url: string | URL | Request) =>
			/(esp32-client|esp32c3-client|esp32c61-client)\.bin$/.test(String(url))
				? new Response("missing", { status: 404 })
				: new Response(OK_BODY),
		) as unknown as typeof fetch;

		await syncFirmware(store, (m) => logs.push(m));
		expect(await store.get("esp32-4mb-client.bin")).not.toBeNull();
		expect(await store.get("esp32-client.bin")).toBeNull();
		expect(await (await store.get(".version-esp32"))?.text()).toBe(
			esp32Manifest.version,
		);

		// A 500 is a real failure: nothing is marked as synced.
		rmSync(".version-esp32", { force: true });
		await store.delete(".version-esp32");
		globalThis.fetch = mock((url: string | URL | Request) =>
			String(url).endsWith("esp32-4mb-client.bin")
				? new Response("boom", { status: 500 })
				: new Response(OK_BODY),
		) as unknown as typeof fetch;
		await expect(
			syncFirmware(store, (m) => logs.push(m)),
		).resolves.toBeUndefined();
		expect(await store.get(".version-esp32")).toBeNull();
		expect(logs.some((m) => m.includes("sync failed"))).toBe(true);
	});
});

describe("required assets and checksums", () => {
	function freshStore() {
		const dir = mkdtempSync(join(tmpdir(), "firmware-sync-req-"));
		return { dir, store: new FsBlobStore(dir), logs: [] as string[] };
	}

	afterEach(() => {
		globalThis.fetch = originalFetch;
	});

	test("a release missing a required client binary is not marked synced", async () => {
		const { dir, store, logs } = freshStore();
		try {
			globalThis.fetch = mock((url: string | URL | Request) =>
				String(url).endsWith("esp32c61-8mb-client.bin")
					? new Response("missing", { status: 404 })
					: new Response(OK_BODY),
			) as unknown as typeof fetch;

			await expect(
				syncFirmware(store, (m) => logs.push(m)),
			).resolves.toBeUndefined();
			expect(await store.get(".version-esp32")).toBeNull();
			expect(logs.some((m) => m.includes("missing required asset"))).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("verifies downloaded assets against SHA256SUMS when present", async () => {
		const { dir, store, logs } = freshStore();
		try {
			const hash =
				"8f15e2b1c0b1b9f9c8b6e3f0d4a2c1b0f9e8d7c6b5a4938271605f4e3d2c1b0a";
			const sums = `${hash}  ./esp32-4mb-client.bin\n`;
			globalThis.fetch = mock((url: string | URL | Request) =>
				String(url).endsWith("SHA256SUMS")
					? new Response(sums)
					: new Response(OK_BODY),
			) as unknown as typeof fetch;

			await expect(
				syncFirmware(store, (m) => logs.push(m)),
			).resolves.toBeUndefined();
			expect(await store.get(".version-esp32")).toBeNull();
			expect(logs.some((m) => m.includes("SHA256 mismatch"))).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
