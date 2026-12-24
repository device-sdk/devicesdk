import { createHash } from "node:crypto";

// No 0/o, 1/l/i: people read this on one screen and type it on another.
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const LENGTH = 10;
const MAX_SSID_BYTES = 32;

/**
 * Password of the network a device opens for Wi-Fi setup. The firmware derives
 * the same value from its token (`portal_password` in portal_form.c).
 */
export function wifiSetupPassword(deviceToken: string): string {
	const hash = createHash("sha256")
		.update(`devicesdk-wifi-setup:${deviceToken}`)
		.digest();
	return Array.from(
		hash.subarray(0, LENGTH),
		(byte) => ALPHABET[byte % ALPHABET.length],
	).join("");
}

/** Name of that network (`portal_ap_name` in portal_form.c). */
export function wifiSetupNetwork(deviceSlug: string): string {
	return `DeviceSDK-${deviceSlug}`.slice(0, MAX_SSID_BYTES);
}
