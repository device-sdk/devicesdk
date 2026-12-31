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
	"esp32-4mb-app.bin",
	"esp32-4mb-app.bin.json",
	"esp32c3-4mb-client.bin",
	"esp32c3-4mb.json",
	"esp32c3-4mb-client.bin.json",
	"esp32c3-4mb-app.bin",
	"esp32c3-4mb-app.bin.json",
	"esp32c61-8mb-client.bin",
	"esp32c61-8mb.json",
	"esp32c61-8mb-client.bin.json",
	"esp32c61-8mb-app.bin",
	"esp32c61-8mb-app.bin.json",
	"esp32s3-4mb-client.bin",
	"esp32s3-4mb.json",
	"esp32s3-4mb-client.bin.json",
	"esp32s3-4mb-app.bin",
	"esp32s3-4mb-app.bin.json",
	"SHA256SUMS",
	"esp32-client.bin",
	"esp32c61-client.bin",
	"esp32c3-client.bin",
	"esp32s3-client.bin",
];
const PICO_ASSETS = [
	"devicesdk-pico-w-client.uf2",
	"pico-w-app.bin",
	"devicesdk-pico2-w-client.uf2",
	"pico2-w-app.bin",
	"SHA256SUMS",
];
const OK_BODY = new Uint8Array([1, 2, 3]);
// sha256([1,2,3]); the default mock serves a valid SHA256SUMS for matrix assets.
const OK_HASH =
	"039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81";
const OK_SUMS = [
	`${OK_HASH}  ./esp32-4mb-client.bin`,
	`${OK_HASH}  ./esp32c3-4mb-client.bin`,
	`${OK_HASH}  ./esp32c61-8mb-client.bin`,
	`${OK_HASH}  ./esp32s3-4mb-client.bin`,
	`${OK_HASH}  devicesdk-pico-w-client.uf2`,
	`${OK_HASH}  devicesdk-pico2-w-client.uf2`,
].join("\n");

describe("syncFirmware", () => {
	let dir: string;
	let store: FsBlobStore;
	const logs: string[] = [];
	const fetchMock = mock((url: string | URL | Request) =>
		String(url).endsWith("SHA256SUMS")
			? new Response(OK_SUMS)
			: new Response(OK_BODY),
	);
	/** syncFirmware with the injected mock: never replaces the global fetch. */
	const sync = (
		store: FsBlobStore,
		log: (m: string) => void = () => {},
		repo?: string,
	) => syncFirmware(store, log, repo, fetchMock as unknown as typeof fetch);

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "firmware-sync-"));
		store = new FsBlobStore(dir);
		logs.length = 0;
		fetchMock.mockClear();
		fetchMock.mockImplementation((url: string | URL | Request) =>
			String(url).endsWith("SHA256SUMS")
				? new Response(OK_SUMS)
				: new Response(OK_BODY),
		);
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	test("downloads the pinned release when the store is empty", async () => {
		await sync(store, (m) => logs.push(m));

		for (const asset of ESP32_ASSETS) {
			if (asset === "SHA256SUMS") continue;
			expect(fetchMock).toHaveBeenCalledWith(
				`https://github.com/device-sdk/devicesdk/releases/download/firmware-esp32@v${esp32Manifest.version}/${asset}`,
				expect.any(Object),
			);
			expect((await store.get(asset))?.size).toBe(OK_BODY.byteLength);
		}
		for (const asset of PICO_ASSETS) {
			if (asset === "SHA256SUMS") continue;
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
		await sync(store, (m) => logs.push(m));
		const callsAfterFirstSync = fetchMock.mock.calls.length;
		expect(callsAfterFirstSync).toBe(ESP32_ASSETS.length + PICO_ASSETS.length);

		await sync(store, (m) => logs.push(m));
		expect(fetchMock.mock.calls.length).toBe(callsAfterFirstSync);
		expect(logs.some((m) => m.includes("already synced"))).toBe(true);
	});

	test("re-downloads when the stored version differs", async () => {
		await store.put(".version-esp32", "0.0.0");
		await sync(store);

		expect(fetchMock.mock.calls.length).toBe(
			ESP32_ASSETS.length + PICO_ASSETS.length,
		);
		const marker = await store.get(".version-esp32");
		expect(await marker?.text()).toBe(esp32Manifest.version);
	});

	test("uses the configured repo for the download URLs", async () => {
		await sync(store, () => {}, "acme/devicesdk");

		expect(fetchMock).toHaveBeenCalledWith(
			`https://github.com/acme/devicesdk/releases/download/firmware-esp32@v${esp32Manifest.version}/esp32-client.bin`,
			expect.any(Object),
		);
	});

	test("a legacy-only release (no sized assets, no sums) still syncs", async () => {
		fetchMock.mockImplementation((url: string | URL | Request) => {
			const name = String(url).split("/").pop() ?? "";
			const legacy = new Set([
				"esp32-client.bin",
				"esp32c3-client.bin",
				"esp32c61-client.bin",
				"esp32s3-client.bin",
			]);
			return legacy.has(name)
				? new Response(OK_BODY)
				: new Response("missing", { status: 404 });
		});

		await sync(store, (m) => logs.push(m));
		expect(await store.get("esp32-client.bin")).not.toBeNull();
		expect(await store.get("esp32-4mb-client.bin")).toBeNull();
		expect(await (await store.get(".version-esp32"))?.text()).toBe(
			esp32Manifest.version,
		);

		// A 500 is a real failure: nothing is marked as synced.
		await store.delete(".version-esp32");
		fetchMock.mockImplementation((url: string | URL | Request) => {
			const name = String(url).split("/").pop() ?? "";
			if (name === "esp32c61-client.bin")
				return new Response("boom", { status: 500 });
			const legacy = new Set([
				"esp32-client.bin",
				"esp32c3-client.bin",
				"esp32s3-client.bin",
			]);
			return legacy.has(name)
				? new Response(OK_BODY)
				: new Response("missing", { status: 404 });
		});
		await expect(sync(store, (m) => logs.push(m))).resolves.toBeUndefined();
		expect(await store.get(".version-esp32")).toBeNull();
		expect(logs.some((m) => m.includes("sync failed"))).toBe(true);
	});

	test("a matrix release without SHA256SUMS is rejected", async () => {
		fetchMock.mockImplementation((url: string | URL | Request) =>
			String(url).endsWith("SHA256SUMS")
				? new Response("missing", { status: 404 })
				: new Response(OK_BODY),
		);
		await sync(store, (m) => logs.push(m));
		expect(await store.get(".version-esp32")).toBeNull();
		expect(logs.some((m) => m.includes("SHA256SUMS missing"))).toBe(true);
	});
});

describe("required assets and checksums", () => {
	function freshStore() {
		const dir = mkdtempSync(join(tmpdir(), "firmware-sync-req-"));
		return { dir, store: new FsBlobStore(dir), logs: [] as string[] };
	}

	test("a release missing a required client binary is not marked synced", async () => {
		const { dir, store, logs } = freshStore();
		try {
			// Both alternatives of one required group are absent.
			const mockFetch = mock((url: string | URL | Request) =>
				/esp32c61-(8mb-)?client\.bin$/.test(String(url)) ||
				String(url).endsWith("SHA256SUMS")
					? new Response("missing", { status: 404 })
					: new Response(OK_BODY),
			);

			await expect(
				syncFirmware(
					store,
					(m) => logs.push(m),
					undefined,
					mockFetch as unknown as typeof fetch,
				),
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
			// sha256([1,2,3]) is the body the mock serves; the c61 line is wrong.
			const ok =
				"039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81";
			const bad =
				"8f15e2b1c0b1b9f9c8b6e3f0d4a2c1b0f9e8d7c6b5a4938271605f4e3d2c1b0a";
			const sums = [
				`${ok}  ./esp32-4mb-client.bin`,
				`${ok}  ./esp32c3-4mb-client.bin`,
				`${bad}  ./esp32c61-8mb-client.bin`,
				`${ok}  ./esp32s3-4mb-client.bin`,
			].join("\n");
			const mockFetch = mock((url: string | URL | Request) =>
				String(url).endsWith("SHA256SUMS")
					? new Response(sums)
					: new Response(OK_BODY),
			);

			await expect(
				syncFirmware(
					store,
					(m) => logs.push(m),
					undefined,
					mockFetch as unknown as typeof fetch,
				),
			).resolves.toBeUndefined();
			expect(await store.get(".version-esp32")).toBeNull();
			expect(logs.some((m) => m.includes("SHA256 mismatch"))).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("legacy releases and checksum requirements", () => {
	function freshStore() {
		const dir = mkdtempSync(join(tmpdir(), "firmware-sync-legacy-"));
		return { dir, store: new FsBlobStore(dir), logs: [] as string[] };
	}

	test("a legacy release (unsized names only) still syncs every ESP32 target", async () => {
		const { dir, store, logs } = freshStore();
		try {
			const legacy = new Set([
				"esp32-client.bin",
				"esp32c3-client.bin",
				"esp32c61-client.bin",
				"esp32s3-client.bin",
			]);
			const mockFetch = mock((url: string | URL | Request) => {
				const name = String(url).split("/").pop() ?? "";
				return legacy.has(name)
					? new Response(OK_BODY)
					: new Response("missing", { status: 404 });
			});

			await syncFirmware(
				store,
				(m) => logs.push(m),
				undefined,
				mockFetch as unknown as typeof fetch,
			);
			expect(await (await store.get(".version-esp32"))?.text()).toBe(
				esp32Manifest.version,
			);
			expect(await store.get("esp32c61-client.bin")).not.toBeNull();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("SHA256SUMS must cover the required client binaries", async () => {
		const { dir, store, logs } = freshStore();
		try {
			// Valid file but missing the esp32c61 line.
			const hash =
				"8f15e2b1c0b1b9f9c8b6e3f0d4a2c1b0f9e8d7c6b5a4938271605f4e3d2c1b0a";
			const sums = [
				`${hash}  ./esp32-4mb-client.bin`,
				`${hash}  ./esp32c3-4mb-client.bin`,
			].join("\n");
			const mockFetch = mock((url: string | URL | Request) =>
				String(url).endsWith("SHA256SUMS")
					? new Response(sums)
					: new Response(OK_BODY),
			);

			await expect(
				syncFirmware(
					store,
					(m) => logs.push(m),
					undefined,
					mockFetch as unknown as typeof fetch,
				),
			).resolves.toBeUndefined();
			expect(await store.get(".version-esp32")).toBeNull();
			expect(logs.some((m) => m.includes("no entry for required"))).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
