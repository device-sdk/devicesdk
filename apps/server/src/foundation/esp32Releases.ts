/** Flash size of the published image of each ESP32 chip. */
export const ESP32_RELEASES: Readonly<Record<string, "4mb" | "8mb">> = {
	esp32: "4mb",
	esp32c3: "4mb",
	esp32c61: "8mb",
};

/** Name of a chip's release, e.g. "esp32-4mb", or null without one. */
export function otaTarget(deviceType: string): string | null {
	const size = ESP32_RELEASES[deviceType];
	return size ? `${deviceType}-${size}` : null;
}

/** Every release with an app image for updates over the network. */
export const OTA_TARGETS: readonly string[] = Object.entries(
	ESP32_RELEASES,
).map(([type, size]) => `${type}-${size}`);
