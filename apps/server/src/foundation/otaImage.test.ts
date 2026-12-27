import { describe, expect, test } from "bun:test";
import { otaTarget } from "./firmwareReleases";
import { parseAppVersion } from "./otaImage";

const VERSION = "1.1.0+0000000007";

function image(magicAt: number, magic: number[], versionAt: number) {
	const bytes = new Uint8Array(128);
	bytes.set(magic, magicAt);
	bytes.set(new TextEncoder().encode(VERSION), versionAt);
	return bytes;
}

describe("app images", () => {
	test("reads the version of an ESP32 and of a Pico image", () => {
		const esp32 = image(32, [0x32, 0x54, 0xcd, 0xab], 48);
		const pico = image(0, [...new TextEncoder().encode("DSDKPICO")], 24);
		for (const bytes of [esp32, pico]) {
			expect(parseAppVersion(bytes)).toEqual({ version: VERSION, build: 7 });
		}
		pico[0] = 0;
		expect(parseAppVersion(pico)).toBeNull();
		expect(parseAppVersion(esp32.subarray(0, 40))).toBeNull();
	});

	test("names the release of each board", () => {
		expect(otaTarget("esp32c61")).toBe("esp32c61-8mb");
		expect(otaTarget("pico-w")).toBe("pico-w");
		expect(otaTarget("pico2-w")).toBe("pico2-w");
		expect(otaTarget("esp8266")).toBeNull();
	});
});
