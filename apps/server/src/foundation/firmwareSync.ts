import esp32Manifest from "@devicesdk/firmware-esp32/package.json";
import picoManifest from "@devicesdk/firmware-pico/package.json";
import type { FsBlobStore } from "../storage/fsBlobStore";
import { ESP32_RELEASES, ESP32_TARGETS, PICO_BOARDS } from "./firmwareReleases";

const FIRMWARE_REPO_DEFAULT = "device-sdk/devicesdk";

export interface FirmwareFamily {
	family: "esp32" | "pico";
	version: string;
	assets: readonly string[];
}

/**
 * Firmware families this server build pins, with the image assets each
 * release publishes. Exported so the MCP `devicesdk://firmware/targets`
 * resource can derive its matrix from code instead of a hand-maintained copy.
 */
export const FIRMWARE_FAMILIES: readonly FirmwareFamily[] = [
	{
		family: "esp32",
		version: esp32Manifest.version,
		// Plans/017 matrix assets (target x flash size) plus the legacy merged
		// names from releases before the matrix. Missing assets are skipped so
		// a release that only has one of the two shapes still syncs.
		assets: [
			...ESP32_TARGETS.flatMap((target) => [
				`${target}-client.bin`,
				`${target}.json`,
				`${target}-client.bin.json`,
				`${target}-app.bin`,
				`${target}-app.bin.json`,
			]),
			"SHA256SUMS",
			...Object.keys(ESP32_RELEASES).map((type) => `${type}-client.bin`),
		],
	},
	{
		family: "pico",
		version: picoManifest.version,
		// The app images came after 1.0.0.
		assets: [
			...PICO_BOARDS.flatMap((board) => [
				`devicesdk-${board}-client.uf2`,
				`${board}-app.bin`,
			]),
			"SHA256SUMS",
		],
	},
];

function markerKey(family: string): string {
	return `.version-${family}`;
}

/**
 * Required client binaries per family, as alternatives: a legacy release ships
 * only the unsized names while matrix releases ship the sized ones, and either
 * keeps the server able to flash every supported target. Sidecars, the optional
 * app image and SHA256SUMS may be absent; one name per group may not.
 */
const REQUIRED_GROUPS: Record<string, readonly (readonly string[])[]> = {
	esp32: Object.entries(ESP32_RELEASES)
		// Release 1.0.0 is older than the support for the ESP32-S3.
		.filter(([type]) => type !== "esp32s3" || esp32Manifest.version !== "1.0.0")
		.map(([type, size]) => [
			`${type}-${size}-client.bin`,
			`${type}-client.bin`,
		]),
	pico: PICO_BOARDS.map((board) => [`devicesdk-${board}-client.uf2`]),
};

async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", buffer);
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

/** Verifies downloaded assets against SHA256SUMS when the release ships one. */
async function verifyChecksums(
	sums: ArrayBuffer,
	downloaded: ReadonlyArray<readonly [string, ArrayBuffer]>,
	requiredNames: readonly string[],
): Promise<void> {
	const expected = new Map<string, string>();
	for (const line of new TextDecoder().decode(sums).split("\n")) {
		const match = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
		if (!match) continue;
		const name = (match[2] ?? "").replace(/^\.\//, "");
		expected.set(name, (match[1] ?? "").toLowerCase());
	}
	if (expected.size === 0) throw new Error("SHA256SUMS is empty");
	for (const name of requiredNames) {
		if (!expected.has(name)) {
			throw new Error(`SHA256SUMS has no entry for required ${name}`);
		}
	}
	for (const [asset, buffer] of downloaded) {
		const want = expected.get(asset);
		if (!want) continue; // sidecars may predate the sums file
		const got = await sha256Hex(buffer);
		if (got !== want) {
			throw new Error(`SHA256 mismatch for ${asset}`);
		}
	}
}

/**
 * Fetch the exact firmware release version this server was built against (the
 * version pinned by the @devicesdk/firmware-* workspace dependencies) into the
 * firmware store. A freshly built image therefore serves the firmware release
 * it shipped with instead of whatever is newest when the container starts.
 * Best-effort: failures are logged and never crash boot, and a partial
 * download leaves the previous binaries untouched (all-or-nothing per family).
 */
export async function syncFirmware(
	store: FsBlobStore,
	log: (message: string) => void,
	repo = FIRMWARE_REPO_DEFAULT,
	/** Injectable for tests; defaults to the global fetch. */
	fetchImpl: typeof fetch = fetch,
): Promise<void> {
	await Promise.all(
		FIRMWARE_FAMILIES.map(async ({ family, version, assets }) => {
			const marker = markerKey(family);
			const existing = await store.get(marker);
			const current = existing ? await existing.text() : "";
			if (current === version) {
				log(`firmware ${family}@${version} already synced`);
				return;
			}
			try {
				const downloaded = await Promise.all(
					assets.map(async (asset) => {
						const res = await fetchImpl(
							`https://github.com/${repo}/releases/download/firmware-${family}@v${version}/${asset}`,
							{ signal: AbortSignal.timeout(30_000) },
						);
						if (res.status === 404) return null; // asset not in this release
						if (!res.ok) {
							throw new Error(`HTTP ${res.status} for ${asset}`);
						}
						return [asset, await res.arrayBuffer()] as const;
					}),
				);
				const present = downloaded.filter(
					(entry): entry is readonly [string, ArrayBuffer] => entry !== null,
				);
				const groups = REQUIRED_GROUPS[family] ?? [];
				const satisfied: string[] = [];
				const missing: string[] = [];
				for (const group of groups) {
					const found = group.find((name) =>
						present.some(([asset]) => asset === name),
					);
					if (found) satisfied.push(found);
					else missing.push(group.join(" or "));
				}
				if (missing.length > 0) {
					throw new Error(`missing required asset(s): ${missing.join("; ")}`);
				}
				// Matrix assets are checksummed: if the release ships any sized
				// client, SHA256SUMS must be there and cover it. Legacy-only
				// releases (pre-matrix) are tolerated without a sums file.
				const usesMatrixNames = satisfied.some((name) =>
					/-(?:4|8)mb-client\.bin$/.test(name),
				);
				const sums = present.find(([asset]) => asset === "SHA256SUMS");
				if (!sums && usesMatrixNames) {
					throw new Error("SHA256SUMS missing from a matrix release");
				}
				if (sums) await verifyChecksums(sums[1], present, satisfied);
				for (const [asset, buffer] of present) {
					// Only for the check above; both families use this name.
					if (asset === "SHA256SUMS") continue;
					await store.put(asset, buffer);
				}
				await store.put(marker, version);
				log(
					`firmware ${family}@${version} synced (${present.length}/${assets.length} assets)`,
				);
			} catch (err) {
				log(
					`firmware ${family}@${version} sync failed: ${(err as Error).message}`,
				);
			}
		}),
	);
}
