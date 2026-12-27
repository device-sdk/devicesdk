import { stat } from "node:fs/promises";
import { join } from "node:path";
import { parseFirmwareBuildSeq } from "@devicesdk/core";
import { OTA_TARGETS } from "./firmwareReleases";

// ESP32: esp_app_desc_t follows the image header (24 bytes) and the first segment
// header (8 bytes): magic word, secure version, 8 reserved bytes, version[32].
const APP_DESC_OFFSET = 32;
const APP_DESC_MAGIC = 0xabcd5432;
const VERSION_OFFSET = APP_DESC_OFFSET + 16;
const VERSION_LENGTH = 32;
// Pico: the header that firmware/scripts/pico_app_image.py writes.
const PICO_MAGIC = "DSDKPICO";
const PICO_VERSION_OFFSET = 24;

export interface CachedAppImage {
	target: string;
	version: string;
	build: number;
}

export function parseAppVersion(
	header: Uint8Array,
): { version: string; build: number } | null {
	if (header.length < VERSION_OFFSET + VERSION_LENGTH) return null;
	const view = new DataView(header.buffer, header.byteOffset);
	const isPico =
		new TextDecoder().decode(header.subarray(0, PICO_MAGIC.length)) ===
		PICO_MAGIC;
	if (!isPico && view.getUint32(APP_DESC_OFFSET, true) !== APP_DESC_MAGIC) {
		return null;
	}
	const offset = isPico ? PICO_VERSION_OFFSET : VERSION_OFFSET;
	const field = header.subarray(offset, offset + VERSION_LENGTH);
	const end = field.indexOf(0);
	const version = new TextDecoder().decode(
		end === -1 ? field : field.subarray(0, end),
	);
	const build = parseFirmwareBuildSeq(version);
	return build === undefined ? null : { version, build };
}

/** The OTA image cached for a target, or null when absent or unreadable. */
export async function readCachedAppImage(
	firmwaresDir: string,
	target: string,
): Promise<CachedAppImage | null> {
	const path = join(firmwaresDir, `${target}-app.bin`);
	try {
		await stat(path);
		const header = await Bun.file(path)
			.slice(0, VERSION_OFFSET + VERSION_LENGTH)
			.bytes();
		const parsed = parseAppVersion(header);
		return parsed && { target, ...parsed };
	} catch {
		return null;
	}
}

export async function listCachedAppImages(
	firmwaresDir: string,
): Promise<CachedAppImage[]> {
	const images = await Promise.all(
		OTA_TARGETS.map((target) => readCachedAppImage(firmwaresDir, target)),
	);
	return images.filter((image) => image !== null);
}
